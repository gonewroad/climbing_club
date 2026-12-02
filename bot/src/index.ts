// 디스코드 봇. 지정한 채널에 글을 쓰면 스레드를 열고, Claude 에이전트와 이어 준다.
import Anthropic from "@anthropic-ai/sdk";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  ComponentType,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  ThreadAutoArchiveDuration,
  type AnyThreadChannel,
  type APIInteractionGuildMember,
  type ButtonInteraction,
  type Message,
} from "discord.js";
import {
  consoleUrl,
  createSession,
  downloadSessionOutput,
  errorText,
  interrupt,
  runTurn,
  type CustomToolEvent,
  type ToolAskEvent,
  type TurnEnd,
  type TurnHandlers,
  type UserContent,
} from "./agent.ts";
import { config } from "./config.ts";
import {
  closePullRequest,
  getPullRequest,
  mergePullRequest,
  ProposalError,
  pushProposal,
  upsertPullRequest,
  waitForDeploy,
  type PullRequest,
  type PushedChange,
} from "./github.ts";
import { forgetThread, getThread, setThread, updateThread } from "./state.ts";

const STOP_WORDS = new Set(["중지", "멈춰", "그만", "stop", "!stop"]);
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const discord = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

// ───────────────────────── 권한 ─────────────────────────

function isAllowed(member: GuildMember | APIInteractionGuildMember | null | undefined): boolean {
  if (!config.roleId) return true;
  if (!member) return false;
  return Array.isArray(member.roles) ? member.roles.includes(config.roleId) : member.roles.cache.has(config.roleId);
}

function nameOf(interaction: ButtonInteraction): string {
  return interaction.member instanceof GuildMember ? interaction.member.displayName : interaction.user.displayName;
}

// ───────────────────────── 메시지 받기 ─────────────────────────

// 스레드마다 요청을 하나씩 순서대로 처리한다. 값이 있으면 지금 처리 중이라는 뜻.
const queues = new Map<string, Promise<void>>();

function enqueue(threadId: string, job: () => Promise<void>): void {
  const next = (queues.get(threadId) ?? Promise.resolve()).then(job).catch((err) => {
    console.error(`스레드 ${threadId} 작업 실패:`, err);
  });
  queues.set(threadId, next);
  void next.finally(() => {
    if (queues.get(threadId) === next) queues.delete(threadId);
  });
}

discord.on(Events.MessageCreate, (message) => {
  onMessage(message).catch((err) => console.error("메시지 처리 실패:", err));
});

async function onMessage(message: Message): Promise<void> {
  if (message.author.bot || !message.inGuild()) return;

  const channel = message.channel;
  const inChannel = message.channelId === config.channelId;
  const inThread = channel.isThread() && channel.parentId === config.channelId;
  if (!inChannel && !inThread) return;

  if (!isAllowed(message.member)) {
    await message.reply("이 봇은 사이트 관리 역할이 있는 사람만 쓸 수 있어요.");
    return;
  }

  const text = message.content.trim();
  if (!text && message.attachments.size === 0) return;

  if (inThread && STOP_WORDS.has(text.toLowerCase())) {
    const state = getThread(channel.id);
    if (state && queues.has(channel.id)) {
      await interrupt(state.sessionId);
      await message.react("⏹️");
    }
    return;
  }

  // 채널에 바로 쓴 글이면 그 글에서 스레드를 연다. (포럼 채널이면 글 자체가 이미 스레드다.)
  const thread: AnyThreadChannel = channel.isThread()
    ? channel
    : await message.startThread({ name: threadName(text), autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek });

  enqueue(thread.id, () => handleRequest(thread, message));
}

function threadName(text: string): string {
  const firstLine = text.split("\n")[0]?.replace(/\s+/g, " ").trim() ?? "";
  return (firstLine || "사이트 수정").slice(0, 80);
}

// 마지막으로 말한 사람. 변경 제안을 만든 사람을 표시할 때 쓴다.
const lastRequester = new Map<string, string>();

async function handleRequest(thread: AnyThreadChannel, message: Message): Promise<void> {
  const requester = message.member?.displayName ?? message.author.displayName;
  lastRequester.set(thread.id, requester);
  const stopTyping = keepTyping(thread);
  try {
    let state = getThread(thread.id);
    const notice = state?.notice;
    const content = await buildContent(message, requester, notice);

    if (!state) {
      state = { sessionId: await createSession(thread.id, thread.name) };
      setThread(thread.id, state);
    }

    let end: TurnEnd;
    try {
      end = await runTurn(state.sessionId, content, handlersFor(thread));
    } catch (err) {
      // 세션이 끝났거나 더는 이어 갈 수 없는 상태면 새 세션으로 한 번만 다시 한다.
      if (!(err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError)) throw err;
      console.warn(`세션 ${state.sessionId} 를 이어 가지 못해 새로 엽니다: ${errorText(err)}`);
      state = { sessionId: await createSession(thread.id, thread.name) };
      setThread(thread.id, state);
      await thread.send("이전 대화를 이어 갈 수 없어서 새로 시작할게요.");
      end = await runTurn(state.sessionId, content, handlersFor(thread));
    }

    // 전달한 알림은 지운다. 그사이 새 알림이 생겼으면 남겨 둔다.
    if (notice && getThread(thread.id)?.notice === notice) {
      updateThread(thread.id, { notice: undefined });
    }
    await reportEnd(thread, end);
  } catch (err) {
    console.error(`스레드 ${thread.id} 처리 실패:`, err);
    await thread.send(`⚠️ 문제가 생겨 멈췄어요: ${errorText(err).slice(0, 300)}`).catch(() => {});
  } finally {
    stopTyping();
  }
}

async function buildContent(message: Message, requester: string, notice: string | undefined): Promise<UserContent> {
  const today = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date());

  const lines = [`[디스코드 · ${requester} · 오늘 ${today}]`];
  if (notice) lines.push(`(봇 알림: ${notice})`);

  const images: UserContent = [];
  const skipped: string[] = [];
  for (const attachment of message.attachments.values()) {
    const type = attachment.contentType?.split(";")[0]?.trim() ?? "";
    if (!IMAGE_TYPES.has(type) || attachment.size > MAX_IMAGE_BYTES) {
      skipped.push(attachment.name);
      continue;
    }
    const response = await fetch(attachment.url);
    if (!response.ok) {
      skipped.push(attachment.name);
      continue;
    }
    const data = Buffer.from(await response.arrayBuffer()).toString("base64");
    images.push({ type: "image", source: { type: "base64", media_type: type, data } });
  }
  if (skipped.length > 0) {
    lines.push(`(전달하지 못한 첨부: ${skipped.join(", ")} — 5MB 이하 사진만 볼 수 있음)`);
  }
  lines.push(message.content.trim() || "(사진만 보냄)");
  return [{ type: "text", text: lines.join("\n") }, ...images];
}

function keepTyping(thread: AnyThreadChannel): () => void {
  const ping = () => void thread.sendTyping().catch(() => {});
  ping();
  const timer = setInterval(ping, 8_000);
  return () => clearInterval(timer);
}

async function reportEnd(thread: AnyThreadChannel, end: TurnEnd): Promise<void> {
  switch (end) {
    case "end_turn":
      return;
    case "budget_reached":
      forgetThread(thread.id);
      await thread.send(
        `이 대화가 사용 한도($${(Number(config.sessionBudgetCents) / 100).toFixed(2)})에 닿아 멈췄어요. 다음 메시지부터는 새 대화로 시작해요.`,
      );
      return;
    case "refusal":
      await thread.send("이 요청은 처리할 수 없어요. 표현을 바꿔서 다시 부탁해 주세요.");
      return;
    case "retries_exhausted":
      await thread.send("Claude 쪽 오류가 이어져서 멈췄어요. 잠시 뒤 다시 말해 주세요.");
      return;
    case "terminated":
      forgetThread(thread.id);
      await thread.send("대화가 끝났어요. 다음 메시지부터는 새 대화로 시작해요.");
      return;
  }
}

// ───────────────────────── 에이전트 이벤트 → 디스코드 ─────────────────────────

function handlersFor(thread: AnyThreadChannel): TurnHandlers {
  return {
    onMessage: (text) => sendLong(thread, text),
    onToolAsk: (event) => askPermission(thread, event),
    onCustomTool: (event) =>
      event.name === "propose_changes"
        ? proposeChanges(thread, event)
        : Promise.resolve({ text: `알 수 없는 도구입니다: ${event.name}`, isError: true }),
    onError: async (message) => {
      await thread.send(`⚠️ Claude 쪽 오류: ${message.slice(0, 300)}`);
    },
  };
}

async function sendLong(thread: AnyThreadChannel, text: string): Promise<void> {
  for (const chunk of splitMessage(text, 1900)) {
    // 에이전트 글로 @everyone 같은 알림이 가지 않게 한다.
    await thread.send({ content: chunk, allowedMentions: { parse: [] } });
  }
}

function splitMessage(text: string, max: number): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current && current.length + line.length + 1 > max) {
      chunks.push(current);
      current = "";
    }
    if (line.length > max) {
      for (let i = 0; i < line.length; i += max) chunks.push(line.slice(i, i + max));
      continue;
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) chunks.push(current);
  return chunks;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// 코드 블록 안에 ``` 가 있으면 블록이 깨지므로 살짝 바꾼다.
function fence(text: string, lang = ""): string {
  return `\`\`\`${lang}\n${text.replace(/```/g, "`​``")}\n\`\`\``;
}

async function askPermission(thread: AnyThreadChannel, event: ToolAskEvent): Promise<{ allow: boolean; reason?: string }> {
  const input = event.input as { command?: unknown };
  const preview = typeof input.command === "string" ? input.command : JSON.stringify(event.input, null, 2);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`ask:${event.id}:allow`).setLabel("허용").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`ask:${event.id}:deny`).setLabel("거절").setStyle(ButtonStyle.Secondary),
  );
  const text = `🔐 Claude 가 이 작업을 해도 될지 확인이 필요해요. (\`${event.name}\`)\n${fence(truncate(preview, 900))}`;
  const message = await thread.send({ content: text, components: [row], allowedMentions: { parse: [] } });

  try {
    const click = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: 15 * 60_000,
      filter: async (interaction) => {
        if (isAllowed(interaction.member)) return true;
        await interaction.reply({ content: "권한이 없어요.", flags: MessageFlags.Ephemeral });
        return false;
      },
    });
    const allow = click.customId.endsWith(":allow");
    await click.update({ content: `${text}\n→ ${allow ? "✅ 허용" : "❌ 거절"} · ${nameOf(click)}`, components: [] });
    return { allow };
  } catch {
    await message.edit({ components: [] }).catch(() => {});
    return { allow: false, reason: "15분 동안 아무도 허용하지 않아 거절했습니다." };
  }
}

// 이미 받아 쓴 패치 파일 ID (세션별)
const usedOutputs = new Map<string, Set<string>>();

async function proposeChanges(thread: AnyThreadChannel, event: CustomToolEvent): Promise<{ text: string; isError?: boolean }> {
  const { title, summary, patch_file: patchFile } = event.input;
  if (typeof title !== "string" || !title.trim() || typeof summary !== "string" || typeof patchFile !== "string") {
    return { text: "title, summary, patch_file 을 모두 문자열로 넣어 다시 호출하세요.", isError: true };
  }
  const state = getThread(thread.id);
  if (!state) throw new Error("이 스레드의 세션 정보를 찾지 못했습니다.");

  let used = usedOutputs.get(state.sessionId);
  if (!used) usedOutputs.set(state.sessionId, (used = new Set()));
  const patch = await downloadSessionOutput(state.sessionId, patchFile, used);
  if (patch.length === 0) {
    return {
      text: "패치 파일이 비어 있습니다. `git add -A` 뒤 `git diff --cached --binary HEAD` 로 만들었는지 확인하세요.",
      isError: true,
    };
  }

  const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 120);
  const cleanSummary = summary.trim().slice(0, 2000);
  const branch = `bot/discord-${thread.id}`;

  let change: PushedChange;
  try {
    change = await pushProposal({ branch, title: cleanTitle, summary: cleanSummary, patch });
  } catch (err) {
    if (err instanceof ProposalError) return { text: err.message, isError: true };
    throw err;
  }

  const pr = await upsertPullRequest({
    branch,
    title: cleanTitle,
    summary: cleanSummary,
    footer: "디스코드 사이트 봇으로 만든 변경 제안입니다. 디스코드의 [사이트에 배포] 버튼이나 이 PR 의 Merge 로 반영됩니다.",
  });

  // 같은 스레드의 예전 제안 메시지는 버튼을 내린다.
  if (state.proposalMessageId) {
    const old = await thread.messages.fetch(state.proposalMessageId).catch(() => null);
    await old?.edit({ components: [] }).catch(() => {});
  }
  const posted = await thread.send({
    embeds: [proposalEmbed(pr, change, cleanSummary)],
    components: [proposalButtons(pr.number, change.headSha)],
  });
  updateThread(thread.id, { proposalMessageId: posted.id });
  console.log(`변경 제안 #${pr.number} (${lastRequester.get(thread.id) ?? "?"}) ${consoleUrl(state.sessionId)}`);

  return {
    text:
      `변경 제안을 올렸습니다 (PR #${pr.number}). 디스코드에 변경 내용과 [사이트에 배포] / [취소] 버튼이 떴고, ` +
      `사용자가 배포 버튼을 눌러야 사이트에 반영됩니다. 한두 문장으로만 마무리하세요.`,
  };
}

function proposalEmbed(pr: PullRequest, change: PushedChange, summary: string): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(truncate(`변경 제안 #${pr.number} · ${pr.title}`, 256))
    .setURL(pr.html_url)
    .setColor(0x2f6feb)
    .setDescription(`${truncate(summary, 900)}\n${fence(truncate(change.diff, 2400), "diff")}`)
    .addFields({
      name: `바뀐 파일 ${change.files.length}개`,
      value: truncate(change.files.map((file) => `• ${file}`).join("\n"), 1000),
    })
    .setFooter({ text: "배포를 누르면 1~2분 뒤 사이트에 반영됩니다" });
}

function proposalButtons(prNumber: number, sha: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`deploy:${prNumber}:${sha}`).setLabel("사이트에 배포").setEmoji("🚀").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`cancel:${prNumber}`).setLabel("취소").setStyle(ButtonStyle.Secondary),
  );
}

function doneRow(label: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`done:${Date.now()}`).setLabel(truncate(label, 80)).setStyle(ButtonStyle.Secondary).setDisabled(true),
  );
}

// ───────────────────────── 배포 · 취소 버튼 ─────────────────────────

// 버튼은 봇이 다시 켜진 뒤에도 동작해야 하므로, 정보는 버튼 ID 에 담는다.
discord.on(Events.InteractionCreate, (interaction) => {
  if (!interaction.isButton()) return;
  const [kind, prText, sha] = interaction.customId.split(":");
  if (kind !== "deploy" && kind !== "cancel") return;
  onProposalButton(interaction, kind, Number(prText), sha ?? "").catch(async (err) => {
    console.error("버튼 처리 실패:", err);
    await interaction.followUp({ content: `⚠️ 처리하지 못했어요: ${errorText(err).slice(0, 300)}` }).catch(() => {});
  });
});

const busyPrs = new Set<number>();

async function onProposalButton(
  interaction: ButtonInteraction,
  kind: "deploy" | "cancel",
  prNumber: number,
  sha: string,
): Promise<void> {
  if (!isAllowed(interaction.member)) {
    await interaction.reply({ content: "권한이 없어요.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (busyPrs.has(prNumber)) {
    await interaction.reply({ content: "이미 처리하고 있어요.", flags: MessageFlags.Ephemeral });
    return;
  }
  busyPrs.add(prNumber);
  try {
    await interaction.deferUpdate();
    const pr = await getPullRequest(prNumber);
    const who = nameOf(interaction);
    const threadId = interaction.channelId;

    if (pr.state !== "open") {
      await interaction.editReply({ components: [] });
      await interaction.followUp(pr.merged ? "이 제안은 이미 배포됐어요." : "이 제안은 이미 닫혔어요.");
      return;
    }

    if (kind === "cancel") {
      await closePullRequest(pr);
      await interaction.editReply({ components: [doneRow(`취소됨 · ${who}`)] });
      await interaction.followUp(`🗑️ ${who} 님이 변경 제안 #${pr.number} 을 취소했어요. 사이트는 그대로예요.`);
      updateThread(threadId, {
        proposalMessageId: undefined,
        notice: `직전 변경 제안(#${pr.number})은 취소되어 버려졌습니다. 그 수정은 버리고, 다음 작업은 최신 origin/${config.baseBranch} 에서 새로 시작하세요.`,
      });
      return;
    }

    if (pr.head.sha !== sha) {
      await interaction.followUp({
        content: "그 뒤로 제안이 바뀌었어요. 가장 최근 제안 메시지의 버튼을 눌러 주세요.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const mergeSha = await mergePullRequest(pr, sha);
    await interaction.editReply({ components: [doneRow(`배포함 · ${who}`)] });
    await interaction.followUp(`🚀 ${who} 님이 배포했어요. 1~2분 뒤 ${config.siteUrl} 에 반영됩니다.`);
    updateThread(threadId, {
      proposalMessageId: undefined,
      notice: `직전 변경 제안(#${pr.number})은 사이트에 배포되었습니다. 다음 작업은 최신 origin/${config.baseBranch} 에서 새로 시작하세요.`,
    });
    void reportDeploy(interaction, mergeSha);
  } finally {
    busyPrs.delete(prNumber);
  }
}

async function reportDeploy(interaction: ButtonInteraction, sha: string): Promise<void> {
  try {
    const run = await waitForDeploy(sha);
    const channel = interaction.channel;
    if (!channel?.isSendable()) return;
    if (!run) {
      await channel.send("배포 결과를 확인하지 못했어요. GitHub 저장소의 Actions 탭에서 확인해 주세요.");
    } else if (run.conclusion === "success") {
      await channel.send(`✅ 사이트에 반영됐어요: ${config.siteUrl}`);
    } else {
      await channel.send(`❌ 배포가 실패했어요 (${run.conclusion}). 기록: ${run.html_url}`);
    }
  } catch (err) {
    console.warn("배포 결과 확인 실패:", err);
  }
}

// ───────────────────────── 시작 · 종료 ─────────────────────────

discord.once(Events.ClientReady, (client) => {
  console.log(`디스코드 봇 ${client.user.tag} 준비됨. 채널 ${config.channelId} 를 듣고 있습니다.`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`${signal} 받음, 종료합니다.`);
    void discord.destroy().finally(() => process.exit(0));
  });
}

await discord.login(config.discordToken);
