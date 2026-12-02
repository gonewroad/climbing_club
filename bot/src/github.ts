// 사이트 저장소에 변경 제안(PR)을 올리고, 배포(병합)·취소한다.
// 저장소에 쓸 수 있는 건 이 봇뿐이다. 에이전트는 패치 파일만 만든다.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config.ts";

const API = "https://api.github.com";
const REPO = `/repos/${config.repoOwner}/${config.repoName}`;

// 봇으로 고치지 않는 경로. 배포 설정이나 봇 자신은 GitHub 에서 사람이 직접 고친다.
const BLOCKED_PATHS = [".github/", "bot/", "scripts/", "CLAUDE.md"];

export class ProposalError extends Error {}

export interface PullRequest {
  number: number;
  html_url: string;
  state: "open" | "closed";
  merged: boolean;
  title: string;
  body: string | null;
  head: { ref: string; sha: string };
}

async function gh<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.githubToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "kraken-site-bot",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? text;
    } catch {}
    throw new Error(`GitHub ${response.status}: ${message.slice(0, 300)}`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

// git 명령. 토큰은 명령줄이 아니라 환경 변수 설정으로 넘겨 로그에 남지 않게 한다.
function git(args: string[], cwd = config.workDir): Promise<string> {
  const auth = Buffer.from(`x-access-token:${config.githubToken}`).toString("base64");
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`git ${args[0]} 실패: ${(stderr || stdout || error.message).trim().slice(0, 800)}`));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

// 작업 폴더는 하나뿐이라 git 작업은 한 번에 하나씩 한다.
let gitLock: Promise<unknown> = Promise.resolve();
function withGitLock<T>(job: () => Promise<T>): Promise<T> {
  const run = gitLock.then(job, job);
  gitLock = run.catch(() => {});
  return run;
}

let identity: { name: string; email: string } | undefined;
async function commitIdentity(): Promise<{ name: string; email: string }> {
  if (!identity) {
    // 토큰 주인의 GitHub 계정으로 커밋한다.
    const user = await gh<{ login: string; id: number; name: string | null }>("GET", "/user");
    identity = { name: user.name || user.login, email: `${user.id}+${user.login}@users.noreply.github.com` };
  }
  return identity;
}

async function ensureClone(): Promise<void> {
  if (existsSync(path.join(config.workDir, ".git"))) return;
  mkdirSync(path.dirname(config.workDir), { recursive: true });
  await git(
    ["clone", "--quiet", `https://github.com/${config.repoOwner}/${config.repoName}.git`, config.workDir],
    path.dirname(config.workDir),
  );
}

export interface PushedChange {
  headSha: string;
  files: string[];
  stat: string;
  diff: string;
}

// 최신 main 에 패치를 얹어 branch 로 올린다. 같은 branch 가 있으면 덮어쓴다.
export function pushProposal(input: {
  branch: string;
  title: string;
  summary: string;
  patch: Buffer;
}): Promise<PushedChange> {
  return withGitLock(async () => {
    const base = config.baseBranch;
    await ensureClone();
    await git(["fetch", "--quiet", "--prune", "origin", base]);
    await git(["checkout", "--quiet", "-f", "-B", input.branch, `origin/${base}`]);
    await git(["clean", "-fdxq"]);

    const patchPath = path.join(os.tmpdir(), `kraken-site-${process.pid}-${Date.now()}.patch`);
    writeFileSync(patchPath, input.patch);
    try {
      await git(["apply", "--3way", "--whitespace=nowarn", patchPath]);
    } catch (err) {
      await git(["reset", "--quiet", "--hard"]).catch(() => {});
      throw new ProposalError(
        `패치를 최신 ${base} 에 적용하지 못했습니다. 그사이 누군가 같은 곳을 고쳤을 수 있습니다. ` +
          `git fetch origin ${base} 로 바뀐 내용을 확인하고, 최신 origin/${base} 에서 수정을 다시 한 뒤 새 이름의 패치로 다시 호출하세요.\n` +
          (err instanceof Error ? err.message : String(err)),
      );
    } finally {
      rmSync(patchPath, { force: true });
    }

    const files = (await git(["diff", "--cached", "--name-only"])).split("\n").filter(Boolean);
    if (files.length === 0) {
      throw new ProposalError("패치를 적용해도 바뀌는 내용이 없습니다. 이미 반영된 수정인지 확인하세요.");
    }
    const blocked = files.filter((file) => BLOCKED_PATHS.some((p) => file === p || file.startsWith(p)));
    if (blocked.length > 0) {
      await git(["reset", "--quiet", "--hard"]);
      throw new ProposalError(
        `이 파일은 봇으로 고칠 수 없습니다: ${blocked.join(", ")}. 이 파일들은 빼고 다시 만들거나, 사용자에게 GitHub 에서 직접 고치도록 안내하세요.`,
      );
    }

    const who = await commitIdentity();
    await git([
      "-c",
      `user.name=${who.name}`,
      "-c",
      `user.email=${who.email}`,
      "commit",
      "--quiet",
      "-m",
      input.title,
      "-m",
      input.summary,
    ]);
    await git(["push", "--quiet", "--force", "origin", `HEAD:refs/heads/${input.branch}`]);

    return {
      headSha: (await git(["rev-parse", "HEAD"])).trim(),
      files,
      stat: (await git(["diff", "--stat=60", `origin/${base}`, "HEAD"])).trim(),
      diff: await git(["diff", `origin/${base}`, "HEAD"]),
    };
  });
}

// PR 본문은 "요약 \n\n---\n 부가 정보" 로 쓴다. 병합 커밋 메시지에는 요약만 들어간다.
const BODY_SEPARATOR = "\n\n---\n";

export async function upsertPullRequest(input: {
  branch: string;
  title: string;
  summary: string;
  footer: string;
}): Promise<PullRequest> {
  const body = `${input.summary}${BODY_SEPARATOR}${input.footer}`;
  const head = encodeURIComponent(`${config.repoOwner}:${input.branch}`);
  const open = await gh<PullRequest[]>("GET", `${REPO}/pulls?state=open&head=${head}`);
  if (open[0]) {
    return gh<PullRequest>("PATCH", `${REPO}/pulls/${open[0].number}`, { title: input.title, body });
  }
  return gh<PullRequest>("POST", `${REPO}/pulls`, {
    title: input.title,
    head: input.branch,
    base: config.baseBranch,
    body,
  });
}

export function getPullRequest(number: number): Promise<PullRequest> {
  return gh<PullRequest>("GET", `${REPO}/pulls/${number}`);
}

// 버튼이 올라간 뒤 제안이 바뀌었으면(sha 다름) GitHub 가 병합을 거절한다.
export async function mergePullRequest(pr: PullRequest, expectedSha: string): Promise<string> {
  const summary = (pr.body ?? "").split(BODY_SEPARATOR)[0]?.trim() ?? "";
  const result = await gh<{ sha: string; merged: boolean; message: string }>(
    "PUT",
    `${REPO}/pulls/${pr.number}/merge`,
    {
      merge_method: "squash",
      sha: expectedSha,
      commit_title: pr.title,
      commit_message: summary,
    },
  );
  await deleteBranch(pr.head.ref);
  return result.sha;
}

export async function closePullRequest(pr: PullRequest): Promise<void> {
  await gh("PATCH", `${REPO}/pulls/${pr.number}`, { state: "closed" });
  await deleteBranch(pr.head.ref);
}

async function deleteBranch(branch: string): Promise<void> {
  await gh("DELETE", `${REPO}/git/refs/heads/${branch}`).catch((err) => {
    console.warn(`브랜치 ${branch} 를 지우지 못했습니다:`, err);
  });
}

interface WorkflowRun {
  path: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

// 병합 커밋의 배포 워크플로가 끝날 때까지 기다린다. 못 찾거나 시간이 지나면 null.
export async function waitForDeploy(sha: string, timeoutMs = 10 * 60_000): Promise<WorkflowRun | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    const { workflow_runs } = await gh<{ workflow_runs: WorkflowRun[] }>(
      "GET",
      `${REPO}/actions/runs?head_sha=${sha}&event=push&per_page=10`,
    );
    const run = workflow_runs.find((r) => r.path.endsWith("deploy-pages.yml"));
    if (run?.status === "completed") return run;
  }
  return null;
}
