// 환경 변수와 claude-lock.json 에서 설정을 읽는다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const BOT_ROOT = path.resolve(import.meta.dirname, "..");

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`환경 변수 ${name} 이(가) 비어 있습니다. .env 를 확인하세요.`);
  }
  return value;
}

function optional(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

// `ant apply` 가 만든 claude-lock.json 에서 에이전트·환경 ID 를 찾는다.
// 환경 변수(AGENT_ID, ENVIRONMENT_ID)가 있으면 그쪽이 우선이다.
function idFromLock(fileSuffix: string): string | undefined {
  const lockPath = path.join(BOT_ROOT, "claude-lock.json");
  if (!existsSync(lockPath)) return undefined;
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
    resources?: Record<string, { id?: string }>;
  };
  for (const [file, entry] of Object.entries(lock.resources ?? {})) {
    if (file.endsWith(fileSuffix) && entry.id) return entry.id;
  }
  return undefined;
}

function resourceId(envName: string, fileSuffix: string): string {
  const id = optional(envName) || idFromLock(fileSuffix);
  if (!id) {
    throw new Error(
      `${envName} 를 찾지 못했습니다. bot 폴더에서 \`ant apply\` 를 먼저 실행하거나 ${envName} 를 .env 에 넣으세요.`,
    );
  }
  return id;
}

const [repoOwner, repoName] = required("GITHUB_REPO").split("/");
if (!repoOwner || !repoName) {
  throw new Error("GITHUB_REPO 는 `소유자/저장소` 모양이어야 합니다. 예: kraken-climbing/climbing_club");
}

const budgetCents = optional("SESSION_BUDGET_CENTS", "300");
if (!/^[1-9]\d*$/.test(budgetCents)) {
  throw new Error("SESSION_BUDGET_CENTS 는 1 이상의 정수(센트)여야 합니다. 300 = $3");
}

export const config = {
  botRoot: BOT_ROOT,

  discordToken: required("DISCORD_TOKEN"),
  // 이 채널에 글을 쓰면 스레드가 열리고 봇이 응답한다.
  channelId: required("DISCORD_CHANNEL_ID"),
  // 비워 두면 채널에 글을 쓸 수 있는 사람 누구나 쓸 수 있다.
  roleId: optional("DISCORD_ROLE_ID"),

  agentId: resourceId("AGENT_ID", "agents/site-editor/agent.md"),
  environmentId: resourceId("ENVIRONMENT_ID", "agents/site-editor/environment.yaml"),
  // 스레드 하나(세션 하나)가 쓸 수 있는 최대 금액. 센트 단위 문자열.
  sessionBudgetCents: budgetCents,
  // 콘솔 세션 링크용. API 키가 기본 워크스페이스가 아니면 워크스페이스 ID 를 넣는다.
  anthropicWorkspace: optional("ANTHROPIC_WORKSPACE", "default"),

  githubToken: required("GITHUB_TOKEN"),
  // 비공개 저장소일 때만 필요. 에이전트 쪽에 붙는 읽기 전용 토큰.
  repoReadToken: optional("GITHUB_READ_TOKEN"),
  repoOwner,
  repoName,
  baseBranch: optional("GITHUB_BASE_BRANCH", "main"),

  siteUrl: optional("SITE_URL", "https://krakenclimb.com"),
  stateFile: path.resolve(BOT_ROOT, optional("STATE_FILE", "state/sessions.json")),
  workDir: path.resolve(BOT_ROOT, optional("WORK_DIR", "work/repo")),
};

// 에이전트 컨테이너 안에서 저장소가 놓이는 자리. agent.md 의 안내와 맞춘다.
export const REPO_MOUNT_PATH = "/workspace/site";
