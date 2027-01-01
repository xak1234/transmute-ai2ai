import { PEERS, SITE_NAMES, otherPeer, targetProblem, type ChatTarget, type PeerId } from "../chats.ts";
import { MAX_PER_RUN, SCHEDULE_TIP, extractSchedules, type ScheduleRequest } from "./schedule.ts";
export type { SiteId } from "../chats.ts";

export const DEFAULT_CAP = 99;
export const MAX_CAP = 999;
// Forwards in each relay that carry the "who is talking" header unless headers are always on.
export const HEADER_TURNS = 2;
export const POLL_MS = 300;

export function validCap(cap: unknown): cap is number {
  return typeof cap === "number" && Number.isInteger(cap) && cap >= 1 && cap <= MAX_CAP;
}

// Every relayed reply names the services it travels between, e.g.
// "New message (ChatGPT) to (Claude):", so each AI knows who is speaking.
export function forwardText(targets: Record<PeerId, ChatTarget>, to: PeerId, text: string): string {
  const from = otherPeer(to);
  return `New message (${SITE_NAMES[targets[from].site]}) to (${SITE_NAMES[targets[to].site]}):\n${text}`;
}
export const STABLE_MS = 1000;
export const SEND_START_MS = 30_000;
export const SETTLE_TIMEOUT_MS = 10 * 60 * 1000;
export const NO_CHAT_MS = 5_000;

export type Phase = "submit" | "waiting" | "stopped";
export type TranscriptKind = "seed" | "forward" | "final";

export interface TranscriptEntry {
  kind: TranscriptKind;
  text: string;
  at: number;
  from?: PeerId | "user";
  to?: PeerId;
}

export interface RunSnapshot {
  id: string;
  phase: Phase;
  cap: number;
  first: PeerId;
  targets: Record<PeerId, ChatTarget>;
  pendingText?: string;
  pendingTo?: PeerId;
  forwardsCompleted: number;
  waitStartedAt?: number;
  baselineCount?: number;
  baselineText?: string | null;
  sawGenerating?: boolean;
  lastText?: string;
  lastChangeAt?: number;
  noChatSince?: number;
  reason?: string;
  attemptedText?: string;
  scheduled?: number;
  transcript: TranscriptEntry[];
}

export interface InspectResult {
  status: "ok" | "logged-out" | "no-chat";
  composerEmpty: boolean;
  generating?: boolean;
  pageError: string | null;
}

export interface SubmitResult {
  ok: boolean;
  reason?: string;
  baselineCount: number;
  baselineText: string | null;
}

export interface ReadResult {
  status: "ok" | "logged-out" | "no-chat";
  text: string;
  assistantCount: number;
  generating: boolean;
  pageError: string | null;
}

export interface StartInput {
  prompt: string;
  first?: PeerId;
  cap: number;
  targets: Record<PeerId, ChatTarget>;
}

export interface HostReplyInput extends StartInput {
  baselineCount: number;
  baselineText: string | null;
}

export type StartResult =
  | { ok: true }
  | { ok: false; reason: string; peer?: PeerId };

export interface Deps {
  now(): number;
  sleep(ms: number): Promise<void>;
  load(): Promise<RunSnapshot | null>;
  save(run: RunSnapshot | null): Promise<void>;
  inspect(tabId: number): Promise<InspectResult>;
  submit(tabId: number, text: string): Promise<SubmitResult>;
  read(tabId: number): Promise<ReadResult>;
  tabAlive(tabId: number): Promise<boolean>;
  // Optional: header setting, one-time scheduling tip, and storing follow-ups.
  alwaysHeaders?(): Promise<boolean>;
  brief?(target: ChatTarget): Promise<boolean>;
  schedule?(run: RunSnapshot, by: PeerId, requests: ScheduleRequest[]): Promise<number>;
}

export function tabId(run: RunSnapshot, site: PeerId): number {
  return run.targets[site].tabId;
}

type Decision =
  | { type: "poll"; run: RunSnapshot }
  | { type: "stop"; reason: string; run: RunSnapshot }
  | { type: "forward"; text: string; run: RunSnapshot }
  | { type: "final"; text: string; run: RunSnapshot };

function isNew(run: RunSnapshot, read: ReadResult): boolean {
  const countNew = read.assistantCount > (run.baselineCount ?? 0);
  const textNew =
    Boolean(run.sawGenerating) && read.text !== (run.baselineText ?? "");
  return countNew || textNew;
}

function isSettled(run: RunSnapshot, read: ReadResult, now: number): boolean {
  if (read.status !== "ok" || !isNew(run, read)) return false;
  if (read.generating) return false;
  if (read.pageError) return false;
  if (run.lastText !== read.text) return false;
  if (run.lastChangeAt === undefined) return false;
  return now - run.lastChangeAt >= STABLE_MS;
}

export function decide(
  run: RunSnapshot,
  read: ReadResult,
  now: number,
): Decision {
  const next: RunSnapshot = { ...run };
  if (read.generating) {
    next.sawGenerating = true;
    next.lastChangeAt = now;
  }
  if (read.status === "no-chat") {
    next.noChatSince = run.noChatSince ?? now;
  } else {
    next.noChatSince = undefined;
  }
  if (next.lastText !== read.text) {
    next.lastText = read.text;
    next.lastChangeAt = now;
  } else if (next.lastChangeAt === undefined) {
    next.lastChangeAt = now;
  }

  const settled = isSettled(next, read, now);
  const waitStarted = run.waitStartedAt ?? now;

  if (read.status === "logged-out") {
    return { type: "stop", reason: "logged-out", run: next };
  }
  if (read.status === "no-chat" && now - (next.noChatSince ?? now) >= NO_CHAT_MS) {
    return { type: "stop", reason: "tab-gone", run: next };
  }
  if (read.pageError) return { type: "stop", reason: read.pageError, run: next };
  if (settled && !/[^\s\p{Cf}\p{Cc}\u2800\u3164]/u.test(read.text)) {
    if (now - waitStarted < SEND_START_MS) return { type: "poll", run: next };
    return { type: "stop", reason: "empty-reply", run: next };
  }
  if (
    now - waitStarted >= SEND_START_MS &&
    !isNew(next, read) &&
    !next.sawGenerating
  ) {
    return { type: "stop", reason: "send-did-not-start", run: next };
  }
  if (now - waitStarted >= SETTLE_TIMEOUT_MS && !settled) {
    return { type: "stop", reason: "settle-timeout", run: next };
  }
  if (settled && (run.forwardsCompleted ?? 0) < run.cap) {
    return { type: "forward", text: read.text.trim(), run: next };
  }
  if (settled && (run.forwardsCompleted ?? 0) >= run.cap) {
    return { type: "final", text: read.text.trim(), run: next };
  }
  return { type: "poll", run: next };
}

export function createOrchestrator(deps: Deps) {
  async function persistStopped(
    run: RunSnapshot,
    reason: string,
    extra: Partial<RunSnapshot> = {},
  ): Promise<RunSnapshot> {
    const current = await deps.load();
    if (current?.phase === "stopped") return current;
    const next: RunSnapshot = {
      ...run,
      ...extra,
      phase: "stopped",
      reason,
    };
    await deps.save(next);
    return next;
  }

  // The header shows for the first few forwards of a relay, or always when enabled.
  // The scheduling tip is added the first time a conversation receives a forward.
  async function composeForward(run: RunSnapshot, to: PeerId, text: string): Promise<string> {
    const header = run.forwardsCompleted < HEADER_TURNS || Boolean(await deps.alwaysHeaders?.());
    const body = header ? forwardText(run.targets, to, text) : text;
    return (await deps.brief?.(run.targets[to])) ? `${body}\n${SCHEDULE_TIP}` : body;
  }

  // Strips [[schedule …]] directives from a settled reply and books what the run still allows.
  async function takeSchedules(run: RunSnapshot, by: PeerId, reply: string): Promise<{ text: string; run: RunSnapshot }> {
    const { text, requests } = extractSchedules(reply);
    if (!requests.length) return { text: reply, run };
    const already = run.scheduled ?? 0;
    const allowed = requests.slice(0, Math.max(0, MAX_PER_RUN - already));
    const booked = allowed.length && deps.schedule ? await deps.schedule(run, by, allowed) : 0;
    return { text: text || "(This reply only scheduled a follow-up.)", run: { ...run, scheduled: already + booked } };
  }

  async function submitAndWait(run: RunSnapshot): Promise<RunSnapshot> {
    const current = await deps.load();
    if (!current || current.phase === "stopped") return current ?? run;
    const site = current.pendingTo;
    const text = current.pendingText;
    if (!site || text === undefined) {
      return persistStopped(current, "interrupted");
    }
    const result = await deps.submit(tabId(current, site), text);
    const after = await deps.load();
    if (after?.phase === "stopped") return after;
    if (!result.ok) {
      return persistStopped(current, result.reason ?? "insert-mismatch", {
        attemptedText: text,
      });
    }
    const kind: TranscriptKind = current.forwardsCompleted === 0 && current.transcript.length === 0
      ? "seed"
      : "forward";
    const entry: TranscriptEntry =
      kind === "seed"
        ? { kind: "seed", text, at: deps.now(), from: "user", to: site }
        : {
            kind: "forward",
            text,
            at: deps.now(),
            from: otherPeer(site),
            to: site,
          };
    const waiting: RunSnapshot = {
      ...current,
      phase: "waiting",
      waitStartedAt: deps.now(),
      baselineCount: result.baselineCount,
      baselineText: result.baselineText,
      sawGenerating: false,
      lastText: undefined,
      lastChangeAt: undefined,
      noChatSince: undefined,
      forwardsCompleted:
        kind === "forward" ? current.forwardsCompleted + 1 : current.forwardsCompleted,
      transcript: [...current.transcript, entry],
    };
    await deps.save(waiting);
    return waitLoop(waiting);
  }

  async function waitLoop(run: RunSnapshot): Promise<RunSnapshot> {
    let current = run;
    while (current.phase === "waiting") {
      const site = current.pendingTo;
      if (!site) return persistStopped(current, "interrupted");
      const id = tabId(current, site);
      if (!(await deps.tabAlive(id))) {
        return persistStopped(current, "tab-gone");
      }
      const read = await deps.read(id);
      const latest = await deps.load();
      if (latest?.phase === "stopped") return latest;
      if (!latest) return current;
      let decision = decide(latest, read, deps.now());
      if (decision.type === "final") {
        // The limit may have been extended while this reply was being read.
        const fresh = await deps.load();
        if (fresh?.phase === "stopped") return fresh;
        if (fresh?.id === decision.run.id && fresh.cap > decision.run.forwardsCompleted) {
          decision = { type: "forward", text: decision.text, run: { ...decision.run, cap: fresh.cap } };
        }
      }
      if (decision.type === "forward" || decision.type === "final") {
        decision = { ...decision, ...(await takeSchedules(decision.run, site, decision.text)) };
      }
      if (decision.type === "poll") {
        await deps.save(decision.run);
        await deps.sleep(POLL_MS);
        const afterSleep = await deps.load();
        if (!afterSleep || afterSleep.phase === "stopped") {
          return afterSleep ?? decision.run;
        }
        current = afterSleep;
        continue;
      }
      if (decision.type === "stop") {
        return persistStopped(decision.run, decision.reason);
      }
      if (decision.type === "final") {
        const entry: TranscriptEntry = {
          kind: "final",
          text: decision.text,
          at: deps.now(),
          from: site,
        };
        return persistStopped(decision.run, "turn-cap", {
          transcript: [...decision.run.transcript, entry],
        });
      }
      const nextTo = otherPeer(site);
      const submitRun: RunSnapshot = {
        ...decision.run,
        phase: "submit",
        pendingText: await composeForward(decision.run, nextTo, decision.text),
        pendingTo: nextTo,
      };
      await deps.save(submitRun);
      const mid = await deps.load();
      if (mid?.phase === "stopped") return mid;
      current = await submitAndWait(submitRun);
    }
    return current;
  }

  async function start(input: StartInput, signal?: AbortSignal, opener: PeerId = "a"): Promise<StartResult> {
    const prompt = input.prompt.trim();
    if (prompt === "") return { ok: false, reason: "empty-prompt" };
    if (!validCap(input.cap)) return { ok: false, reason: "invalid-cap" };
    const problem = targetProblem(input.targets);
    if (problem) return { ok: false, reason: problem };
    for (const site of PEERS) {
      if (signal?.aborted) return { ok: false, reason: "stopped" };
      const found = await deps.inspect(input.targets[site].tabId);
      if (found.status !== "ok") {
        return { ok: false, reason: found.status, peer: site };
      }
      if (!found.composerEmpty) {
        return { ok: false, reason: "composer-not-empty", peer: site };
      }
      if (found.generating) return { ok: false, reason: "chat-busy", peer: site };
      if (found.pageError) {
        return { ok: false, reason: found.pageError, peer: site };
      }
    }
    if (signal?.aborted) return { ok: false, reason: "stopped" };
    // The Host always opens, whatever a caller's `first` says; only a scheduled
    // follow-up passes `opener` to reach the AI that asked for it.
    const first = opener;
    const run: RunSnapshot = {
      id: crypto.randomUUID(),
      phase: "submit",
      cap: input.cap,
      first,
      targets: input.targets,
      pendingText: prompt,
      pendingTo: first,
      forwardsCompleted: 0,
      transcript: [],
    };
    await deps.save(run);
    const afterSave = await deps.load();
    if (!afterSave || afterSave.phase === "stopped") {
      return { ok: true };
    }
    await submitAndWait(afterSave);
    return { ok: true };
  }

  async function stop(): Promise<void> {
    const run = await deps.load();
    if (!run || run.phase === "stopped") return;
    await deps.save({ ...run, phase: "stopped", reason: "stopped" });
  }

  async function startFromHost(input: HostReplyInput, signal?: AbortSignal): Promise<StartResult> {
    if (!input.prompt.trim()) return { ok: false, reason: "empty-prompt" };
    if (!validCap(input.cap)) return { ok: false, reason: "invalid-cap" };
    if (!Number.isInteger(input.baselineCount) || input.baselineCount < 0 ||
        input.baselineText !== null && typeof input.baselineText !== "string") return { ok: false, reason: "invalid-baseline" };
    const problem = targetProblem(input.targets);
    if (problem) return { ok: false, reason: problem };
    for (const peer of PEERS) {
      if (signal?.aborted) return { ok: false, reason: "stopped" };
      const found = await deps.inspect(input.targets[peer].tabId);
      if (found.status !== "ok") return { ok: false, reason: found.status, peer };
      if (found.pageError) return { ok: false, reason: found.pageError, peer };
      if (peer === "b" && (!found.composerEmpty || found.generating)) {
        return { ok: false, reason: found.generating ? "chat-busy" : "composer-not-empty", peer };
      }
    }
    if (signal?.aborted) return { ok: false, reason: "stopped" };
    const run: RunSnapshot = {
      id: crypto.randomUUID(), phase: "waiting", first: "a", cap: input.cap,
      targets: input.targets, pendingTo: "a", forwardsCompleted: 0,
      baselineCount: input.baselineCount, baselineText: input.baselineText,
      waitStartedAt: deps.now(),
      transcript: [{ kind: "seed", text: input.prompt.trim(), from: "user", to: "a", at: deps.now() }],
    };
    await deps.save(run);
    if (signal?.aborted) { await stop(); return { ok: false, reason: "stopped" }; }
    const saved = await deps.load();
    if (saved && saved.phase !== "stopped") await waitLoop(saved);
    return { ok: true };
  }

  // Raises the forward limit. A running relay simply carries on further; a relay
  // that stopped at its limit continues by forwarding its final reply.
  async function extend(extra: number, signal?: AbortSignal): Promise<StartResult> {
    if (!Number.isInteger(extra) || extra < 1) return { ok: false, reason: "invalid-extend" };
    const run = await deps.load();
    if (!run) return { ok: false, reason: "not-extendable" };
    const cap = Math.min(MAX_CAP, run.cap + extra);
    if (cap <= run.cap) return { ok: false, reason: "invalid-cap" };
    if (run.phase !== "stopped") {
      await deps.save({ ...run, cap });
      return { ok: true };
    }
    const final = run.transcript.at(-1);
    if (run.reason !== "turn-cap" || final?.kind !== "final" || (final.from !== "a" && final.from !== "b")) {
      return { ok: false, reason: "not-extendable" };
    }
    const to = otherPeer(final.from);
    for (const peer of PEERS) {
      if (signal?.aborted) return { ok: false, reason: "stopped" };
      if (!(await deps.tabAlive(run.targets[peer].tabId))) return { ok: false, reason: "tab-gone", peer };
    }
    const found = await deps.inspect(run.targets[to].tabId);
    if (found.status !== "ok") return { ok: false, reason: found.status, peer: to };
    if (found.pageError) return { ok: false, reason: found.pageError, peer: to };
    if (found.generating) return { ok: false, reason: "chat-busy", peer: to };
    if (!found.composerEmpty) return { ok: false, reason: "composer-not-empty", peer: to };
    if (signal?.aborted) return { ok: false, reason: "stopped" };
    // A new id lets the continued run past the stopped-run write guard.
    const next: RunSnapshot = {
      ...run, id: crypto.randomUUID(), phase: "submit", cap, reason: undefined, attemptedText: undefined,
      pendingTo: to, pendingText: await composeForward(run, to, final.text),
      transcript: run.transcript.slice(0, -1),
    };
    await deps.save(next);
    const saved = await deps.load();
    if (saved && saved.phase !== "stopped") await submitAndWait(saved);
    return { ok: true };
  }

  async function resume(): Promise<void> {
    const run = await deps.load();
    if (!run) return;
    if (run.phase === "stopped") return;
    if (run.phase === "submit") {
      await persistStopped(run, "interrupted");
      return;
    }
    await waitLoop(run);
  }

  return { start, startFromHost, stop, resume, extend };
}
