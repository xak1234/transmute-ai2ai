import { PEERS, PEER_NAMES, SITE_NAMES, cleanChatTitle, conversationKey, isChatUrl, siteForUrl, targetProblem,
  otherPeer, type ChatReadiness, type ChatSelection, type ChatTab, type ChatTarget, type PeerId, type ReadinessReport, type RelayStatus } from "../chats.ts";
import { DEFAULT_CAP, createOrchestrator, validCap, type InspectResult, type ReadResult, type RunSnapshot,
  type StartInput, type StartResult, type SubmitResult } from "../machine/run.ts";
import { restoreRun } from "../machine/storage.ts";
import { MAX_PENDING, followUpText, restoreFollowUps, type FollowUp, type FollowUpChat } from "../machine/schedule.ts";
import { mergeSelection } from "../machine/selection.ts";

const ALARM = "transmute-keepalive";
// Prefix for each follow-up's alarm and notification id.
const FOLLOW_UP = "transmute-followup:";
const ports = new Set<chrome.runtime.Port>();
const submissions = new Map<number, string>();
let loopActive = false;
let queue: Promise<void> = Promise.resolve();
let writes: Promise<void> = Promise.resolve();
let activeStart: AbortController | null = null;
let stopEpoch = 0;
let labelsPending: Promise<void> | null = null;
let labelsAgain = false;
let selectionQueue: Promise<ChatSelection> = Promise.resolve({ a: null, b: null });
let readinessPending: Promise<ReadinessReport> | null = null;
let lastReadinessAt = 0;

function broadcast(message: object): void {
  for (const port of ports) {
    try { port.postMessage(message); } catch { ports.delete(port); }
  }
}

/**
 * Answers a runtime message from `work`. A failure answers `fallback`, so the
 * sender is never left waiting and no rejection goes unhandled.
 */
function answer(work: Promise<unknown>, sendResponse: (value: unknown) => void, fallback: unknown): true {
  work.then(sendResponse, () => sendResponse(fallback)).catch(() => { /* The sender has gone. */ });
  return true;
}

function enqueue(fn: () => Promise<void>): Promise<void> {
  queue = queue.catch(() => {}).then(async () => {
    loopActive = true;
    try {
      await fn();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "relay-error";
      const run = await load();
      if (run && run.phase !== "stopped") await save({ ...run, phase: "stopped", reason });
      broadcast({ type: "start-result", result: { ok: false, reason } });
    } finally {
      loopActive = false;
    }
  });
  return queue;
}

async function load(): Promise<RunSnapshot | null> {
  const data = await chrome.storage.session.get("run");
  return restoreRun(data.run);
}

function save(run: RunSnapshot | null): Promise<void> {
  const write = writes.catch(() => {}).then(async () => {
    const current = await load();
    // A delayed poll or submit acknowledgement must not resurrect a stopped run.
    if (run && current?.id === run.id && current.phase === "stopped") return;
    // An extension can land between a poll's read and its save; never lower the limit.
    if (run && current?.id === run.id && current.cap > run.cap) run = { ...run, cap: current.cap };
    if (run) await chrome.storage.session.set({ run });
    else await chrome.storage.session.remove("run");
    const active = Boolean(run && run.phase !== "stopped");
    await chrome.action.setBadgeText({ text: active ? String(run!.forwardsCompleted) : "" });
    if (active) {
      await chrome.action.setBadgeBackgroundColor({ color: "#5b4dff" });
      if (!current || current.phase === "stopped") {
        await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
      }
    } else {
      await chrome.alarms.clear(ALARM);
    }
    broadcast({ type: "state", run });
    if (Date.now() - lastReadinessAt >= 1500) void refreshReadiness().catch(() => {});
  });
  writes = write;
  return write;
}

// These two functions are copied into MAIN, so they must be self-contained.
function invokePageFillAndSend(text: string, submissionId: string) {
  const claude = ["claude.ai", "www.claude.ai", "claude.com", "www.claude.com"].includes(location.hostname);
  const grok = ["grok.com", "www.grok.com"].includes(location.hostname);
  const key = location.hostname === "gemini.google.com" ? "__transmuteGeminiFillAndSend"
    : claude ? "__transmuteClaudeFillAndSend" : grok ? "__transmuteGrokFillAndSend" : "__transmuteChatgptFillAndSend";
  const fn = (globalThis as Record<string, unknown>)[key];
  if (typeof fn !== "function") {
    return { ok: false, reason: "no-chat", baselineCount: 0, baselineText: null };
  }
  return (fn as (text: string, id: string) => unknown)(text, submissionId);
}

function cancelPageSubmission(submissionId: string): void {
  const state = globalThis as typeof globalThis & { __transmuteCancelledSubmissions?: Set<string> };
  const cancelled = state.__transmuteCancelledSubmissions ??= new Set();
  cancelled.add(submissionId);
  if (cancelled.size > 100) cancelled.delete(cancelled.values().next().value!);
}

async function focusTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  const window = await chrome.windows.get(tab.windowId);
  if (window.state === "minimized") await chrome.windows.update(tab.windowId, { state: "normal" });
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tabId, { active: true });
  await new Promise((resolve) => setTimeout(resolve, 250));
}

// Limit read-only probes and badge updates. Never retry a timed-out Send.
class ProbeTimeout extends Error {}

async function probe(tabId: number, message: object) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProbeTimeout("tab-not-ready")), 4000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

async function ping(tabId: number): Promise<boolean> {
  try {
    const result = await probe(tabId, { type: "ping" });
    return result?.type === "pong" && result.version === chrome.runtime.getManifest().version;
  } catch (error) {
    if (error instanceof ProbeTimeout) throw error;
    return false;
  }
}

async function ensureScript(tabId: number): Promise<boolean> {
  try {
    let tab = await chrome.tabs.get(tabId);
    if (!isChatUrl(tab.url ?? "")) return false;
    if (tab.discarded || tab.status === "unloaded") await chrome.tabs.update(tabId, { active: true });
    if (await ping(tabId)) return true;
    for (let i = 0; i < 50; i++) {
      tab = await chrome.tabs.get(tabId);
      if (tab.status !== "loading") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!isChatUrl(tab.url ?? "")) return false;
    if (await ping(tabId)) return true;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["dist/content.js"] });
    return await ping(tabId);
  } catch { return false; }
}

async function sendTab(tabId: number, message: object): Promise<unknown> {
  try { return await probe(tabId, message); }
  catch (error) {
    if (error instanceof ProbeTimeout || !(await ensureScript(tabId))) throw error;
    return probe(tabId, message);
  }
}

async function submissionAllowed(tabId: number, id: string): Promise<boolean> {
  const run = await load();
  return submissions.get(tabId) === id && run?.phase === "submit" &&
    Boolean(run.pendingTo && run.targets[run.pendingTo].tabId === tabId);
}

async function submit(tabId: number, text: string): Promise<SubmitResult> {
  const id = crypto.randomUUID();
  submissions.set(tabId, id);
  const failed = (reason: string): SubmitResult => ({
    ok: false, reason, baselineCount: 0, baselineText: null,
  });
  try {
    if (!(await submissionAllowed(tabId, id))) return failed("stopped");
    await focusTab(tabId);
    let mainReady = false;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", files: ["dist/chatgpt-page.js"] });
      mainReady = true;
    } catch { /* The isolated-world path is safe while no send was attempted. */ }
    if (!(await submissionAllowed(tabId, id))) return failed("stopped");
    if (mainReady) {
      try {
        const [injected] = await chrome.scripting.executeScript({
          target: { tabId }, world: "MAIN", func: invokePageFillAndSend, args: [text, id],
        });
        const result = injected?.result as SubmitResult | undefined;
        return result && typeof result.ok === "boolean" ? result : failed("submit-uncertain");
      } catch {
        // The page may have accepted the click before navigation disconnected us.
        return failed("submit-uncertain");
      }
    }
    if (!(await ensureScript(tabId))) return failed("tab-not-ready");
    if (!(await submissionAllowed(tabId, id))) return failed("stopped");
    try {
      // Submit is never retried after a disconnected response.
      return await chrome.tabs.sendMessage(tabId, { type: "submit", text, submissionId: id }) as SubmitResult;
    } catch { return failed("submit-uncertain"); }
  } catch { return failed("tab-not-ready"); }
  finally { if (submissions.get(tabId) === id) submissions.delete(tabId); }
}

async function inspectTab(tabId: number): Promise<InspectResult> {
  try { return await sendTab(tabId, { type: "inspect" }) as InspectResult; }
  catch { return { status: "no-chat", composerEmpty: true, pageError: null }; }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let followUpWrites: Promise<unknown> = Promise.resolve();

async function loadFollowUps(): Promise<FollowUp[]> {
  return restoreFollowUps((await chrome.storage.local.get("followUps")).followUps);
}

// Serialises every change to the stored follow-up list and tells open panels.
function updateFollowUps<T>(change: (list: FollowUp[]) => T): Promise<T> {
  const next = followUpWrites.catch(() => {}).then(async () => {
    const list = await loadFollowUps();
    const result = change(list);
    const open = list.filter((item) => item.status === "pending" || item.status === "due");
    const closed = list.filter((item) => !open.includes(item)).sort((x, y) => y.dueAt - x.dueAt).slice(0, 30);
    const kept = [...open, ...closed].sort((x, y) => x.dueAt - y.dueAt);
    await chrome.storage.local.set({ followUps: kept });
    broadcast({ type: "followups", followUps: kept });
    return result;
  });
  followUpWrites = next;
  return next;
}

async function scheduleFollowUps(run: RunSnapshot, by: PeerId, requests: { delayMs: number; note: string }[]): Promise<number> {
  const chats = {} as Record<PeerId, FollowUpChat>;
  for (const peer of PEERS) {
    const target = run.targets[peer];
    let { url, title } = target;
    try {
      const tab = await chrome.tabs.get(target.tabId);
      if (isChatUrl(tab.url ?? "")) { url = tab.url!; title = cleanChatTitle(tab.title ?? title); }
    } catch { /* The run's saved address still identifies the chat. */ }
    chats[peer] = { site: target.site, url, title };
  }
  const now = Date.now();
  const booked = await updateFollowUps((list) => {
    const added: FollowUp[] = [];
    requests.forEach((request, index) => {
      const source = `${run.id}:${run.forwardsCompleted}:${by}:${index}`;
      if (list.some((item) => item.source === source)) return;
      if (list.filter((item) => item.status === "pending" || item.status === "due").length >= MAX_PENDING) return;
      const item: FollowUp = { id: crypto.randomUUID(), source, createdAt: now, dueAt: now + request.delayMs,
        note: request.note, by, chats, status: "pending" };
      list.push(item);
      added.push(item);
    });
    return added;
  });
  for (const item of booked) await chrome.alarms.create(FOLLOW_UP + item.id, { when: item.dueAt });
  return booked.length;
}

async function markFollowUpDue(id: string): Promise<void> {
  const due = await updateFollowUps((list) => {
    const item = list.find((entry) => entry.id === id && entry.status === "pending");
    if (item) item.status = "due";
    return item;
  });
  if (!due) return;
  try {
    await chrome.notifications.create(FOLLOW_UP + id, {
      type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"), priority: 2, requireInteraction: true,
      title: `Follow-up due · ${SITE_NAMES[due.chats[due.by].site]} (${PEER_NAMES[due.by]}) asked for it`,
      message: due.note, buttons: [{ title: "Start follow-up" }],
    });
  } catch { /* The panel still lists the due follow-up. */ }
}

// Alarms can be lost when Chrome restarts; overdue follow-ups become due at the next launch.
async function reconcileFollowUps(): Promise<void> {
  for (const item of await loadFollowUps()) {
    if (item.status !== "pending") continue;
    if (item.dueAt <= Date.now()) await markFollowUpDue(item.id);
    else if (!(await chrome.alarms.get(FOLLOW_UP + item.id))) await chrome.alarms.create(FOLLOW_UP + item.id, { when: item.dueAt });
  }
}

async function finishFollowUp(id: string, status: "started" | "cancelled" | "due", error?: string): Promise<void> {
  await updateFollowUps((list) => {
    const item = list.find((entry) => entry.id === id);
    if (item) { item.status = status; item.error = error; }
  });
  if (status !== "due") {
    await chrome.alarms.clear(FOLLOW_UP + id);
    await chrome.notifications.clear(FOLLOW_UP + id).catch(() => false);
  }
}

// Finds the saved conversation in an open tab, or reopens it in a new window and
// waits until its message box is usable.
async function openFollowUpChat(chat: FollowUpChat): Promise<ChatTab | null> {
  const key = conversationKey({ tabId: 0, ...chat });
  const tabs = await listTabs();
  let tab = tabs.find((candidate) => candidate.site === chat.site &&
    (key ? conversationKey(candidate) === key : candidate.url === chat.url));
  if (!tab) {
    const opened = await chrome.windows.create({ url: chat.url, type: "normal", focused: true });
    const id = opened?.tabs?.[0]?.id;
    for (let i = 0; i < 100 && !tab; i++) {
      await delay(200);
      tab = (await listTabs()).find((candidate) => candidate.tabId === id);
    }
  }
  if (!tab) return null;
  for (let i = 0; i < 100; i++) {
    if (await ensureScript(tab.tabId)) {
      const state = await inspectTab(tab.tabId);
      if (state.status === "logged-out" || (state.status === "ok" && !state.generating)) break;
    }
    await delay(300);
  }
  return (await listTabs()).find((candidate) => candidate.tabId === tab.tabId) ?? null;
}

async function runFollowUp(id: string, signal: AbortSignal): Promise<StartResult> {
  const item = (await loadFollowUps()).find((entry) => entry.id === id);
  if (!item || (item.status !== "pending" && item.status !== "due")) return { ok: false, reason: "follow-up-gone" };
  const existing = await load();
  if (existing && existing.phase !== "stopped") return { ok: false, reason: "run-active" };
  const targets = {} as Record<PeerId, ChatTab>;
  for (const peer of PEERS) {
    if (signal.aborted) return { ok: false, reason: "stopped" };
    const tab = await openFollowUpChat(item.chats[peer]);
    if (!tab) {
      await finishFollowUp(id, "due", `${PEER_NAMES[peer]}: chat-unavailable`);
      return { ok: false, reason: "chat-unavailable", peer };
    }
    targets[peer] = tab;
  }
  if (signal.aborted) return { ok: false, reason: "stopped" };
  await finishFollowUp(id, "started");
  const settings = await relaySettings();
  const result = await startFromPanel({ prompt: followUpText(item), cap: settings.cap, targets }, signal, item.by);
  if (!result.ok && result.reason !== "stopped") {
    await finishFollowUp(id, "due", result.peer ? `${PEER_NAMES[result.peer]}: ${result.reason}` : result.reason);
  }
  return result;
}

function startFollowUp(id: string, respond: (value: object) => void): void {
  queueStart((signal) => runFollowUp(id, signal), (value: { queued?: boolean; reason?: string }) => {
    if (value.queued === false) void finishFollowUp(id, "due", value.reason).catch(() => {});
    respond(value);
  });
}

// The scheduling tip is shown once per conversation. Tab ids restart with the
// browser, so they are remembered only for this session.
async function needsBriefing(target: ChatTarget): Promise<boolean> {
  let url = target.url;
  try { url = (await chrome.tabs.get(target.tabId)).url ?? url; } catch { /* Use the saved address. */ }
  const key = conversationKey({ ...target, url });
  const tabKey = `${target.site}:tab:${target.tabId}`;
  const [local, session] = await Promise.all([chrome.storage.local.get("briefed"), chrome.storage.session.get("briefedTabs")]);
  const briefed: string[] = Array.isArray(local.briefed) ? local.briefed : [];
  const tabs: string[] = Array.isArray(session.briefedTabs) ? session.briefedTabs : [];
  const seen = (key !== null && briefed.includes(key)) || tabs.includes(tabKey);
  if (key) await chrome.storage.local.set({ briefed: [...briefed.filter((entry) => entry !== key), key].slice(-300) });
  await chrome.storage.session.set({ briefedTabs: [...tabs.filter((entry) => entry !== tabKey), tabKey].slice(-100) });
  return !seen;
}

const orchestrator = createOrchestrator({
  now: () => Date.now(),
  sleep: delay,
  load, save, submit,
  inspect: inspectTab,
  alwaysHeaders: async () => (await chrome.storage.local.get("alwaysHeaders")).alwaysHeaders === true,
  brief: needsBriefing,
  schedule: scheduleFollowUps,
  read: async (tabId): Promise<ReadResult> => {
    try { return await sendTab(tabId, { type: "read" }) as ReadResult; }
    catch { return { status: "no-chat", text: "", assistantCount: 0, generating: false, pageError: null }; }
  },
  tabAlive: async (tabId) => {
    try {
      const tab = await chrome.tabs.get(tabId);
      const run = await load();
      const target = run && PEERS.map((peer) => run.targets[peer]).find((chat) => chat.tabId === tabId);
      if (!target || siteForUrl(tab.url ?? "") !== target.site || !isChatUrl(tab.url ?? "")) return false;
      const before = conversationKey(target);
      const after = conversationKey({ ...target, url: tab.url ?? "" });
      return !before || before === after;
    } catch { return false; }
  },
});

async function startFromPanel(input: StartInput, signal: AbortSignal, opener: PeerId = "a"): Promise<StartResult> {
  const existing = await load();
  if (existing && existing.phase !== "stopped") return { ok: false, reason: "run-active" };
  if (typeof input.prompt !== "string") return { ok: false, reason: "empty-prompt" };
  const problem = targetProblem(input.targets);
  if (problem) return { ok: false, reason: problem };
  const targets = { ...input.targets };
  for (const peer of PEERS) {
    if (signal.aborted) return { ok: false, reason: "stopped" };
    const selected = targets[peer];
    try {
      const tab = await chrome.tabs.get(selected.tabId);
      if (siteForUrl(tab.url ?? "") !== selected.site || !isChatUrl(tab.url ?? "")) return { ok: false, reason: "tab-gone", peer };
      targets[peer] = { ...selected, url: tab.url ?? "", title: tab.title ?? selected.title };
    } catch { return { ok: false, reason: "tab-gone", peer }; }
    if (!(await ensureScript(selected.tabId))) return { ok: false, reason: "tab-not-ready", peer };
  }
  await setSelection({ a: targets.a.tabId, b: targets.b.tabId }, true);
  await chrome.storage.session.set({ relayCap: input.cap, relayPaused: false, relayError: null });
  return orchestrator.start({ ...input, first: "a", targets }, signal, opener);
}

// Only a user's Stop or Pause pauses the relay. Automatic stops (a closed or
// navigated tab) end the current run but leave the pair ready for the next Host message.
async function stop(pause = true): Promise<void> {
  stopEpoch++;
  activeStart?.abort();
  await chrome.storage.session.remove("autoStarter");
  if (pause) await chrome.storage.session.set({ relayPaused: true, relayError: null });
  broadcast({ type: "starting", starting: false });
  await orchestrator.stop();
  await Promise.allSettled([...submissions].map(([tabId, id]) =>
    chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: cancelPageSubmission, args: [id] }),
  ));
  void refreshReadiness().catch(() => {});
}

async function relaySettings(): Promise<{ enabled: boolean; cap: number; error: string | null }> {
  const saved = await chrome.storage.session.get(["relayPaused", "relayCap", "relayError"]);
  return { enabled: saved.relayPaused !== true,
    cap: validCap(saved.relayCap) ? saved.relayCap : DEFAULT_CAP,
    error: typeof saved.relayError === "string" ? saved.relayError : null };
}

async function attachHostReply(
  senderTabId: number | undefined,
  input: { prompt?: unknown; baselineCount?: unknown; baselineText?: unknown },
  signal: AbortSignal,
  latest = false,
): Promise<StartResult> {
  const settings = await relaySettings();
  if (!settings.enabled) return { ok: false, reason: "relay-paused" };
  const selection = await getSelection();
  if (!latest && selection.a !== senderTabId) return { ok: false, reason: "not-host" };
  const tabs = await listTabs();
  const a = tabs.find((tab) => tab.tabId === selection.a);
  const b = tabs.find((tab) => tab.tabId === selection.b);
  if (!a || !b) return { ok: false, reason: "invalid-target" };
  const targets = { a, b };
  const problem = targetProblem(targets);
  if (problem) return { ok: false, reason: problem };
  let host: ReadResult;
  try { host = await sendTab(a.tabId, { type: "observe" }) as ReadResult; }
  catch { return { ok: false, reason: "tab-not-ready", peer: "a" }; }
  if (latest) {
    if (host.status !== "ok" || host.generating || !host.text.trim() || host.assistantCount < 1) {
      return { ok: false, reason: "no-completed-reply" };
    }
    input = { prompt: "Continue from the latest Host reply.", baselineCount: host.assistantCount - 1, baselineText: null };
  }
  if (typeof input.prompt !== "string" || !Number.isInteger(input.baselineCount) ||
      typeof input.baselineCount !== "number" || input.baselineCount < 0 ||
      input.baselineText !== null && typeof input.baselineText !== "string") return { ok: false, reason: "invalid-baseline" };
  if (host.status !== "ok" || !(host.generating || host.assistantCount > input.baselineCount)) {
    return { ok: false, reason: "no-new-host-reply" };
  }
  return orchestrator.startFromHost({ targets, cap: settings.cap, prompt: input.prompt,
    baselineCount: input.baselineCount, baselineText: input.baselineText }, signal);
}

function queueStart(action: (signal: AbortSignal) => Promise<StartResult>, respond: (value: object) => void): void {
  if (activeStart || loopActive) { respond({ queued: false, ok: false, reason: "run-active" }); return; }
  const epoch = stopEpoch;
  const controller = new AbortController();
  activeStart = controller;
  respond({ queued: true });
  broadcast({ type: "starting", starting: true });
  void enqueue(async () => {
    try {
      if (epoch !== stopEpoch) { broadcast({ type: "start-result", result: { ok: false, reason: "stopped" } }); return; }
      await chrome.storage.session.remove("autoStarter");
      await chrome.storage.session.set({ relayError: null });
      const result = await action(controller.signal);
      if (!result.ok && result.reason !== "stopped") {
        // Report the failure without pausing: one busy Guest or draft must not
        // silently disable every later Host message.
        const reason = result.peer ? `${PEER_NAMES[result.peer]}: ${result.reason}` : result.reason;
        await chrome.storage.session.set({ relayError: reason });
      }
      broadcast({ type: "start-result", result });
    } finally {
      if (activeStart === controller) activeStart = null;
      broadcast({ type: "starting", starting: false });
      // A refresh begun while this start was active would report it as still active.
      void refreshReadiness(true).catch(() => {});
    }
  }).catch(() => {});
}

async function listTabs(onlyChats = true): Promise<ChatTab[]> {
  const tabs = await chrome.tabs.query({});
  return tabs.flatMap((tab) => {
    const url = tab.pendingUrl || tab.url || "";
    const site = siteForUrl(url);
    return typeof tab.id === "number" && site && (!onlyChats || isChatUrl(url)) ? [{
      tabId: tab.id, site, windowId: tab.windowId, active: Boolean(tab.active),
      title: cleanChatTitle(tab.title ?? ""), url,
    }] : [];
  });
}

async function getSelection(): Promise<ChatSelection> {
  const run = await load();
  if (run && run.phase !== "stopped") return { a: run.targets.a.tabId, b: run.targets.b.tabId };
  const { selection } = await chrome.storage.session.get("selection");
  const stored = selection as Partial<ChatSelection> | undefined;
  return {
    a: typeof stored?.a === "number" && Number.isInteger(stored.a) ? stored.a : null,
    b: typeof stored?.b === "number" && Number.isInteger(stored.b) ? stored.b : null,
  };
}

function syncLabels(): Promise<void> {
  labelsAgain = true;
  if (labelsPending) return labelsPending;
  labelsPending = (async () => {
    do {
      labelsAgain = false;
      const [selection, tabs] = await Promise.all([getSelection(), listTabs(false)]);
      await Promise.all(tabs.map(async (tab) => {
        const duplicate = tab.tabId === selection.a && tab.tabId === selection.b;
        const chat = isChatUrl(tab.url);
        const peer = duplicate || !chat ? null : tab.tabId === selection.a ? "a" : tab.tabId === selection.b ? "b" : null;
        try {
          const details = await chrome.tabs.get(tab.tabId);
          // ensureScript activates unloaded tabs; labelling must not steal focus.
          if (details.discarded || details.status === "unloaded") return;
          if (chat && await ensureScript(tab.tabId)) await probe(tab.tabId, { type: "identify", peer });
          else if (!chat) await probe(tab.tabId, { type: "identify", peer: null });
        } catch { /* A loading or discarded chat is labelled after it loads. */ }
      }));
    } while (labelsAgain);
    await refreshReadiness();
  })().finally(() => {
    labelsPending = null;
    if (labelsAgain) void syncLabels().catch(() => {});
  });
  return labelsPending;
}

function refreshReadiness(fresh = false): Promise<ReadinessReport> {
  if (readinessPending) {
    return fresh ? readinessPending.catch(() => {}).then(() => refreshReadiness()) : readinessPending;
  }
  readinessPending = (async () => {
    lastReadinessAt = Date.now();
    const selection = await getSelection();
    const run = await load();
    const settings = await relaySettings();
    let hasReply = false;
    const targets: Partial<Record<PeerId, ChatTab>> = {};
    const inspect = async (peer: PeerId): Promise<ChatReadiness> => {
      const id = selection[peer];
      if (id === null) return { state: "unselected", label: "Not selected" };
      if (selection.a === selection.b) return { state: "unavailable", label: "Choose different chats" };
      try {
        const tab = await chrome.tabs.get(id);
        if (!isChatUrl(tab.url ?? "")) return { state: "unavailable", label: "Chat unavailable" };
        if (tab.discarded) return { state: "unavailable", label: "Open this chat" };
        const site = siteForUrl(tab.url ?? "");
        if (site) targets[peer] = { tabId: id, site, windowId: tab.windowId, active: Boolean(tab.active), url: tab.url ?? "", title: tab.title ?? "" };
        const status = await sendTab(id, { type: "readiness", peer }) as InspectResult & { hasReply?: boolean };
        if (peer === "a") hasReply = status.hasReply === true;
        if (status.status === "logged-out") return { state: "unavailable", label: "Sign in" };
        if (status.status !== "ok") return { state: "unavailable", label: "No message box" };
        if (status.pageError) return { state: "unavailable", label: "Page error" };
        if (status.generating || (run && run.phase !== "stopped" && run.pendingTo === peer)) {
          return { state: "busy", label: run?.phase === "submit" ? "Receiving…" : "Replying…" };
        }
        if (!status.composerEmpty) return { state: "draft", label: "Unsent draft" };
        return { state: "ready", label: "Ready" };
      } catch { return { state: "unavailable", label: "Chat unavailable" }; }
    };
    const [a, b] = await Promise.all([inspect("a"), inspect("b")]);
    const problem = targets.a && targets.b ? targetProblem({ a: targets.a, b: targets.b }) : "invalid-target";
    const paired = !problem;
    const canSendLatest = paired && hasReply && a.state === "ready" && b.state === "ready";
    const blocked = a.state === "unavailable" || a.state === "busy" ? "Host: " + a.label
      : b.state !== "ready" && b.state !== "unselected" ? "Guest: " + b.label
      : a.state === "draft" ? "Send your draft in Host" : null;
    const active = Boolean((activeStart && !activeStart.signal.aborted) || (run && run.phase !== "stopped"));
    const reason = settings.error?.replace("composer-not-empty", "clear the unsent draft").replace("chat-busy", "wait for the reply to finish");
    const label = problem === "same-conversation" ? "Choose two different conversations"
      : !paired ? blocked ?? "Choose a Host and a Guest"
      : !settings.enabled ? reason ? `Paused · ${reason}` : "Relay paused"
      : active && run && run.phase !== "stopped" ? run.phase === "submit"
        ? `Sending ${PEER_NAMES[otherPeer(run.pendingTo!)]} → ${PEER_NAMES[run.pendingTo!]} · ${run.forwardsCompleted}/${run.cap}`
        : `${PEER_NAMES[run.pendingTo!]} replying · ${run.forwardsCompleted}/${run.cap}`
      : active ? "Connecting the relay…"
      : reason ? `Last relay failed · ${reason} · ${blocked ?? (canSendLatest ? "Start sends the latest Host reply" : "send a message in Host")}`
      : blocked ?? (canSendLatest ? "Connected · send in Host or press Start for its last reply" : "Connected · send a message in Host");
    const relay: RelayStatus = { enabled: settings.enabled, paired, active, label, canSendLatest,
      cap: active && run ? run.cap : settings.cap, forwards: run?.forwardsCompleted ?? 0,
      sender: active && run && run.phase !== "stopped" && run.pendingTo
        ? run.phase === "submit" ? otherPeer(run.pendingTo) : run.pendingTo
        : null };
    const report: ReadinessReport = { selection, chats: { a, b }, relay };
    const current = await getSelection();
    if (current.a === selection.a && current.b === selection.b) {
      await Promise.allSettled(PEERS.map((peer) => {
        const id = selection[peer];
        return id === null ? Promise.resolve() : probe(id, {
          type: "peer-readiness", peer, readiness: report.chats[otherPeer(peer)],
          locked: Boolean((activeStart && !activeStart.signal.aborted) || (run && run.phase !== "stopped")),
          relay,
        });
      }));
      broadcast({ type: "readiness", report });
      if (paired && !active && settings.enabled && targets.a && targets.b &&
          a.state === "ready" && b.state === "ready") {
        const { autoStarter } = await chrome.storage.session.get("autoStarter");
        if (autoStarter && typeof autoStarter === "object" && "prompt" in autoStarter &&
            typeof autoStarter.prompt === "string" && "cap" in autoStarter && typeof autoStarter.cap === "number" &&
            validCap(autoStarter.cap) && !activeStart && !loopActive) {
          const input = { prompt: autoStarter.prompt, cap: autoStarter.cap, targets: { a: targets.a, b: targets.b } };
          queueStart(async (signal) => {
            const latest = await getSelection();
            if (signal.aborted || latest.a !== selection.a || latest.b !== selection.b ||
                !(await relaySettings()).enabled) return { ok: false, reason: "stopped" };
            for (const peer of PEERS) {
              const target = input.targets[peer];
              const tab = await chrome.tabs.get(target.tabId);
              if (tab.pendingUrl || tab.url !== target.url) return { ok: false, reason: "tab-not-ready", peer };
            }
            return startFromPanel(input, signal);
          }, () => {});
        }
      }
    }
    return report;
  })().finally(() => { readinessPending = null; });
  return readinessPending;
}

function setSelection(request: Partial<ChatSelection>, duringStart = false): Promise<ChatSelection> {
  selectionQueue = selectionQueue.catch(() => ({ a: null, b: null })).then(async () => {
    const run = await load();
    if ((run && run.phase !== "stopped") || (!duringStart && activeStart && !activeStart.signal.aborted)) return getSelection();
    const [current, tabs] = await Promise.all([getSelection(), listTabs()]);
    const selection = mergeSelection(current, request, tabs);
    await chrome.storage.session.set({ selection });
    if (!duringStart && (selection.a !== current.a || selection.b !== current.b)) {
      await chrome.storage.session.set({ relayPaused: false, relayError: null });
    }
    broadcast({ type: "selection", selection });
    void refreshReadiness(true).catch(() => {});
    void syncLabels().catch(() => {});
    return selection;
  });
  return selectionQueue;
}

async function showChat(peer: PeerId): Promise<{ ok: boolean }> {
  const selection = await getSelection();
  const id = selection[peer];
  if (id === null) return { ok: false };
  const tab = await chrome.tabs.get(id);
  if (!isChatUrl(tab.url ?? "")) return { ok: false };
  await focusTab(id);
  await sendTab(id, { type: "identify", peer, flash: true });
  return { ok: true };
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "transmute-panel") return;
  ports.add(port);
  void load().then((run) => {
    const starting = Boolean(activeStart && !activeStart.signal.aborted && (!run || run.phase === "stopped"));
    try { port.postMessage({ type: "state", run, starting }); } catch { ports.delete(port); }
  }).catch(() => {});
  port.onDisconnect.addListener(() => ports.delete(port));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "chat-ready" && typeof sender.tab?.id === "number") {
    void syncLabels().catch(() => {});
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === "select-this-chat" && (message.peer === "a" || message.peer === "b")) {
    const tabId = sender.tab?.id;
    if (typeof tabId !== "number" || !isChatUrl(sender.tab?.url ?? "")) {
      sendResponse({ ok: false, reason: "invalid-target" });
      return false;
    }
    void setSelection({ [message.peer]: tabId }).then((selection) => {
      sendResponse({ ok: selection[message.peer as PeerId] === tabId, reason: "run-active" });
    }).catch(() => sendResponse({ ok: false, reason: "selection-failed" }));
    return true;
  }
  if (message?.type === "get-readiness") return answer(refreshReadiness(), sendResponse, null);
  if (message?.type === "get-selection") return answer(getSelection(), sendResponse, null);
  if (message?.type === "set-selection") {
    const requested = message.selection as Partial<ChatSelection> | undefined;
    if (!requested || typeof requested !== "object") { sendResponse({ a: null, b: null }); return false; }
    return answer(setSelection(requested), sendResponse, null);
  }
  if (message?.type === "show-chat" && (message.peer === "a" || message.peer === "b")) {
    void showChat(message.peer).then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "auto-start") {
    if (sender.url !== chrome.runtime.getURL("dist/panel.html") || (message.prompt !== null && (activeStart || loopActive ||
        typeof message.prompt !== "string" || !message.prompt.trim() || !validCap(message.cap)))) {
      sendResponse({ ok: false });
      return false;
    }
    const change = message.prompt === null ? chrome.storage.session.remove("autoStarter")
      : chrome.storage.session.set({ autoStarter: { prompt: message.prompt, cap: message.cap } });
    return answer(change.then(() => {
      void refreshReadiness(true).catch(() => {});
      return { ok: true };
    }), sendResponse, { ok: false });
  }
  if (message?.type === "start") {
    queueStart((signal) => startFromPanel(message as StartInput, signal), sendResponse);
    return false;
  }
  if (message?.type === "host-send" || message?.type === "relay-latest") {
    void (async () => {
      const selection = await getSelection();
      const settings = await relaySettings();
      const selectedSender = typeof sender.tab?.id === "number" &&
        (sender.tab.id === selection.a || sender.tab.id === selection.b);
      if (!selectedSender || !settings.enabled) { sendResponse({ queued: false, reason: "relay-paused" }); return; }
      if (message.type === "host-send" && sender.tab?.id !== selection.a) {
        sendResponse({ queued: false, reason: "not-host" }); return;
      }
      queueStart((signal) => attachHostReply(sender.tab?.id, message, signal, message.type === "relay-latest"), sendResponse);
    })().catch(() => sendResponse({ queued: false, reason: "relay-error" }));
    return true;
  }
  if (message?.type === "set-relay-enabled" && typeof message.enabled === "boolean") {
    void (async () => {
      if (message.enabled) await chrome.storage.session.set({ relayPaused: false, relayError: null });
      else await stop();
      await refreshReadiness(true);
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "set-relay-cap" && validCap(message.cap)) {
    return answer(chrome.storage.session.set({ relayCap: message.cap }).then(() => ({ ok: true })), sendResponse, { ok: false });
  }
  if (message?.type === "extend" && Number.isInteger(message.extra) && message.extra >= 1) {
    void (async () => {
      const run = await load();
      // A running relay is extended in place; a relay stopped at its limit restarts like a Start.
      if (run && run.phase !== "stopped") sendResponse({ queued: true, ...(await orchestrator.extend(message.extra)) });
      else queueStart((signal) => orchestrator.extend(message.extra, signal), sendResponse);
      void refreshReadiness(true).catch(() => {});
    })().catch(() => sendResponse({ queued: false, reason: "relay-error" }));
    return true;
  }
  if (message?.type === "get-followups") return answer(loadFollowUps(), sendResponse, null);
  if (message?.type === "followup-start" && typeof message.id === "string") {
    startFollowUp(message.id, sendResponse);
    return false;
  }
  if (message?.type === "followup-cancel" && typeof message.id === "string") {
    return answer(finishFollowUp(message.id, "cancelled").then(() => ({ ok: true })), sendResponse, { ok: false });
  }
  if (message?.type === "stop") return answer(stop().then(() => ({ ok: true })), sendResponse, { ok: false });
  if (message?.type === "submit-allowed") {
    // A failed check refuses the submission rather than leaving the page waiting.
    return answer((typeof sender.tab?.id === "number" && typeof message.submissionId === "string"
      ? submissionAllowed(sender.tab.id, message.submissionId)
      : Promise.resolve(false)).then((allowed) => ({ allowed })), sendResponse, { allowed: false });
  }
  if (message?.type === "tabs") return answer(listTabs(), sendResponse, null);
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const run = await load();
    if (run && run.phase !== "stopped" && PEERS.some((peer) => run.targets[peer].tabId === tabId)) {
      await save({ ...run, phase: "stopped", reason: "tab-gone" });
      await stop(false);
    }
  })().catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "complete" || info.url) void syncLabels().catch(() => {});
  if (!info.url) return;
  const url = info.url;
  void (async () => {
    const run = await load();
    if (!run || run.phase === "stopped") return;
    const target = PEERS.map((peer) => run.targets[peer]).find((chat) => chat.tabId === tabId);
    if (!target) return;
    const before = conversationKey(target);
    const after = conversationKey({ ...target, url });
    if (siteForUrl(url) !== target.site || !isChatUrl(url) || (before && before !== after)) {
      await save({ ...run, phase: "stopped", reason: "tab-gone" });
      await stop(false);
    }
  })().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM && !loopActive) void enqueue(() => orchestrator.resume()).catch(() => {});
  else if (alarm.name.startsWith(FOLLOW_UP)) void markFollowUpDue(alarm.name.slice(FOLLOW_UP.length)).catch(() => {});
});

chrome.notifications.onButtonClicked.addListener((id, button) => {
  if (id.startsWith(FOLLOW_UP) && button === 0) startFollowUp(id.slice(FOLLOW_UP.length), () => {});
});

chrome.notifications.onClicked.addListener((id) => {
  if (!id.startsWith(FOLLOW_UP)) return;
  void chrome.windows.getLastFocused()
    .then((window) => window.id === undefined ? undefined : chrome.sidePanel.open({ windowId: window.id }))
    .catch(() => {});
});

// A cold worker with no live run must not reject its first Start as busy.
void load().then(async (run) => {
  if (!run || run.phase === "stopped" || loopActive) return;
  await enqueue(async () => {
    const current = await load();
    if (!current || current.id !== run.id || current.phase === "stopped") return;
    await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    await orchestrator.resume();
  });
}).catch(() => {});
void reconcileFollowUps().catch(() => {});
void syncLabels().catch(() => {});
