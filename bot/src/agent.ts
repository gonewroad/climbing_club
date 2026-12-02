// Claude Managed Agents 세션을 열고, 한 번의 대화(턴)를 끝까지 진행한다.
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaManagedAgentsAgentCustomToolUseEvent,
  BetaManagedAgentsAgentMCPToolUseEvent,
  BetaManagedAgentsAgentToolUseEvent,
  BetaManagedAgentsSessionEvent,
  BetaManagedAgentsStreamSessionEvents,
  BetaManagedAgentsUserMessageEventParams,
} from "@anthropic-ai/sdk/resources/beta/sessions/events";
import { config, REPO_MOUNT_PATH } from "./config.ts";

// ANTHROPIC_API_KEY 를 환경 변수에서 읽는다.
export const anthropic = new Anthropic();

export type UserContent = BetaManagedAgentsUserMessageEventParams["content"];
export type ToolAskEvent = BetaManagedAgentsAgentToolUseEvent | BetaManagedAgentsAgentMCPToolUseEvent;
export type CustomToolEvent = BetaManagedAgentsAgentCustomToolUseEvent;

// 턴이 어떻게 끝났는지. end_turn 이 정상 종료다.
export type TurnEnd = "end_turn" | "budget_reached" | "refusal" | "retries_exhausted" | "terminated";

export interface TurnHandlers {
  onMessage(text: string): Promise<void>;
  // 서버가 판단을 못 해 사람 확인이 필요한 도구 호출
  onToolAsk(event: ToolAskEvent): Promise<{ allow: boolean; reason?: string }>;
  // 에이전트가 우리 쪽 도구(propose_changes)를 불렀을 때
  onCustomTool(event: CustomToolEvent): Promise<{ text: string; isError?: boolean }>;
  onError(message: string): Promise<void>;
}

export function consoleUrl(sessionId: string): string {
  return `https://platform.claude.com/workspaces/${config.anthropicWorkspace}/sessions/${sessionId}`;
}

export async function createSession(threadId: string, title: string): Promise<string> {
  const session = await anthropic.beta.sessions.create({
    agent: config.agentId,
    environment_id: config.environmentId,
    title: `디스코드 · ${title}`.slice(0, 100),
    metadata: { discord_thread_id: threadId },
    resources: [
      {
        type: "github_repository",
        url: `https://github.com/${config.repoOwner}/${config.repoName}`,
        mount_path: REPO_MOUNT_PATH,
        checkout: { type: "branch", name: config.baseBranch },
        // 공개 저장소는 토큰 없이도 받을 수 있다. 에이전트에게는 쓰기 권한을 주지 않는다.
        ...(config.repoReadToken ? { authorization_token: config.repoReadToken } : {}),
      },
    ],
    budget: {
      type: "limit",
      max_list_cost: { amount: config.sessionBudgetCents, currency: "USD" },
    },
  });
  console.log(`새 세션 ${session.id} (스레드 ${threadId}) ${consoleUrl(session.id)}`);
  return session.id;
}

export async function interrupt(sessionId: string): Promise<void> {
  await anthropic.beta.sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] });
}

// 세션마다 이미 처리한 이벤트 ID. 스트림이 끊겨 기록을 다시 읽을 때 중복을 거른다.
const seenBySession = new Map<string, Set<string>>();

async function seenFor(sessionId: string): Promise<Set<string>> {
  let seen = seenBySession.get(sessionId);
  if (!seen) {
    // 봇이 재시작된 뒤라면 이전 기록은 이미 처리된 것으로 본다.
    seen = new Set();
    for await (const event of anthropic.beta.sessions.events.list(sessionId)) {
      seen.add(event.id);
    }
    seenBySession.set(sessionId, seen);
  }
  return seen;
}

function isRetryableStreamError(err: unknown): boolean {
  if (err instanceof Anthropic.APIConnectionError) return true;
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 0;
    return status === 408 || status === 429 || status >= 500;
  }
  // SDK 밖에서 난 네트워크 오류 (소켓 끊김 등)
  return err instanceof TypeError || (err instanceof Error && /terminated|socket|ECONNRESET/i.test(err.message));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 사용자 메시지 하나를 보내고, 에이전트가 일을 마칠 때까지 이벤트를 처리한다.
export async function runTurn(sessionId: string, content: UserContent, handlers: TurnHandlers): Promise<TurnEnd> {
  const seen = await seenFor(sessionId);
  let sent = false;

  for (let attempt = 0; attempt < 6; attempt++) {
    // 보내기 전에 스트림부터 연다. 그래야 처음 이벤트를 놓치지 않는다.
    const stream = await anthropic.beta.sessions.events.stream(sessionId);
    try {
      if (!sent) {
        sent = true;
        await anthropic.beta.sessions.events.send(sessionId, {
          events: [{ type: "user.message", content }],
        });
      } else {
        // 다시 연결한 경우: 끊긴 동안 생긴 이벤트를 기록에서 채운다.
        for await (const event of anthropic.beta.sessions.events.list(sessionId)) {
          if (seen.has(event.id)) continue;
          seen.add(event.id);
          const end = await handleEvent(sessionId, event, handlers);
          if (end) {
            stream.controller.abort();
            return end;
          }
        }
      }

      for await (const event of stream) {
        // 미리보기 이벤트(event_start 등)는 ID 가 없다. 요청하지 않으므로 오지 않지만 거른다.
        if (!("id" in event) || seen.has(event.id)) continue;
        seen.add(event.id);
        const end = await handleEvent(sessionId, event, handlers);
        if (end) {
          stream.controller.abort();
          return end;
        }
      }
      // 끝 신호 없이 스트림이 닫혔다 → 다시 연결
    } catch (err) {
      stream.controller.abort();
      // 메시지 전송 자체가 거절된 경우(400 등)는 다시 시도해도 같으므로 그대로 올린다.
      if (!isRetryableStreamError(err)) throw err;
      console.warn(`세션 ${sessionId} 스트림이 끊겨 다시 연결합니다: ${errorText(err)}`);
    }
    await sleep(1000 * (attempt + 1));
  }
  throw new Error("Claude 와의 연결이 계속 끊깁니다. 잠시 후 다시 시도해 주세요.");
}

async function handleEvent(
  sessionId: string,
  event: BetaManagedAgentsSessionEvent | BetaManagedAgentsStreamSessionEvents,
  handlers: TurnHandlers,
): Promise<TurnEnd | undefined> {
  switch (event.type) {
    case "agent.message": {
      const text = event.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("")
        .trim();
      if (text) await handlers.onMessage(text);
      return undefined;
    }

    case "agent.tool_use":
    case "agent.mcp_tool_use": {
      if (event.evaluated_permission !== "ask") return undefined;
      const decision = await handlers.onToolAsk(event);
      await anthropic.beta.sessions.events.send(sessionId, {
        events: [
          decision.allow
            ? { type: "user.tool_confirmation", tool_use_id: event.id, result: "allow" }
            : {
                type: "user.tool_confirmation",
                tool_use_id: event.id,
                result: "deny",
                deny_message: decision.reason ?? "사용자가 허용하지 않았습니다.",
              },
        ],
      });
      return undefined;
    }

    case "agent.custom_tool_use": {
      let result: { text: string; isError?: boolean };
      try {
        result = await handlers.onCustomTool(event);
      } catch (err) {
        console.error(`도구 ${event.name} 처리 중 오류:`, err);
        result = { text: `도구 실행 중 오류가 났습니다: ${errorText(err)}`, isError: true };
      }
      await anthropic.beta.sessions.events.send(sessionId, {
        events: [
          {
            type: "user.custom_tool_result",
            custom_tool_use_id: event.id,
            content: [{ type: "text", text: result.text }],
            is_error: result.isError ?? false,
          },
        ],
      });
      return undefined;
    }

    case "session.error": {
      // 서버가 알아서 다시 시도하는 오류는 알리지 않는다.
      if (event.error.retry_status.type !== "retrying") {
        await handlers.onError(event.error.message);
      }
      return undefined;
    }

    case "session.status_idle": {
      // requires_action: 우리 응답(도구 결과·확인)을 기다리는 중이라 턴이 끝난 게 아니다.
      if (event.stop_reason.type === "requires_action") return undefined;
      return event.stop_reason.type;
    }

    case "session.status_terminated":
      return "terminated";

    default:
      return undefined;
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

// 에이전트가 /mnt/session/outputs/ 에 쓴 파일을 받아 온다.
// 같은 파일을 두 번 쓰지 않도록, 이미 쓴 파일 ID 는 used 에 넣어 둔다.
export async function downloadSessionOutput(
  sessionId: string,
  filename: string,
  used: Set<string>,
): Promise<Buffer> {
  const base = filename.split("/").pop() ?? filename;
  // 파일이 목록에 잡히기까지 몇 초 걸릴 수 있다.
  for (let i = 0; i < 10; i++) {
    let latest: { id: string; created_at: string } | undefined;
    for await (const file of anthropic.beta.files.list({
      scope_id: sessionId,
      betas: ["managed-agents-2026-04-01"],
    })) {
      if (used.has(file.id)) continue;
      if (file.filename !== base && !file.filename.endsWith(`/${base}`)) continue;
      if (!latest || file.created_at > latest.created_at) latest = file;
    }
    if (latest) {
      used.add(latest.id);
      const response = await anthropic.beta.files.download(latest.id);
      return Buffer.from(await response.arrayBuffer());
    }
    await sleep(1500);
  }
  throw new Error(
    `/mnt/session/outputs/${base} 파일을 찾지 못했습니다. 이전에 쓴 적 없는 새 이름으로 패치를 다시 저장한 뒤 다시 호출하세요.`,
  );
}
