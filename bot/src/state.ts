// 디스코드 스레드 ↔ 에이전트 세션 연결을 파일에 저장한다.
// 파일이 사라져도 다음 메시지에서 새 세션을 열 뿐이라 큰 문제는 없다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config.ts";

export interface ThreadState {
  sessionId: string;
  // 다음 사용자 메시지 앞에 붙여 에이전트에게 알려 줄 내용 (배포됨, 취소됨 등)
  notice?: string;
  // 버튼이 달린 마지막 변경 제안 메시지. 새 제안을 올리면 이 메시지의 버튼을 내린다.
  proposalMessageId?: string;
}

let threads: Record<string, ThreadState> = {};

if (existsSync(config.stateFile)) {
  try {
    threads = JSON.parse(readFileSync(config.stateFile, "utf8"));
  } catch (err) {
    console.warn(`상태 파일을 읽지 못해 새로 시작합니다: ${err}`);
  }
}

function save(): void {
  mkdirSync(path.dirname(config.stateFile), { recursive: true });
  const tmp = `${config.stateFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(threads, null, 2));
  renameSync(tmp, config.stateFile);
}

export function getThread(threadId: string): ThreadState | undefined {
  return threads[threadId];
}

export function setThread(threadId: string, state: ThreadState): void {
  threads[threadId] = state;
  save();
}

export function updateThread(threadId: string, patch: Partial<ThreadState>): void {
  const current = threads[threadId];
  if (!current) return;
  threads[threadId] = { ...current, ...patch };
  save();
}

export function forgetThread(threadId: string): void {
  delete threads[threadId];
  save();
}
