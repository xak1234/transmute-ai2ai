import { PEERS, PEER_NAMES, SITE_NAMES, SITE_HOME, chatLabel, targetProblem, type ChatSelection, type ChatTab, type ChatTarget, type PeerId, type SiteId, type ReadinessReport } from "../chats.ts";
import { MAX_CAP, validCap, type RunSnapshot, type StartResult } from "../machine/run.ts";
import type { FollowUp } from "../machine/schedule.ts";

const promptEl = document.querySelector("#prompt") as HTMLTextAreaElement;
const autoStartEl = document.querySelector("#auto-start") as HTMLInputElement;
const openingPrompt = () => promptEl.value.trim() || promptEl.placeholder;
const capEl = document.querySelector("#cap") as HTMLInputElement;
const extendByEl = document.querySelector("#extend-by") as HTMLInputElement;
const extendEl = document.querySelector("#extend") as HTMLButtonElement;
const alwaysHeadersEl = document.querySelector("#always-headers") as HTMLInputElement;
const followUpsEl = document.querySelector("#followups") as HTMLOListElement;
const startEl = document.querySelector("#start") as HTMLButtonElement;
const stopEl = document.querySelector("#stop") as HTMLButtonElement;
const formEl = document.querySelector("#form") as HTMLFormElement;
const statusEl = document.querySelector("#status") as HTMLParagraphElement;
const transcriptEl = document.querySelector("#transcript") as HTMLOListElement;
const relayStatusEl = document.querySelector("#relay-status") as HTMLParagraphElement;
const relayToggleEl = document.querySelector("#relay-toggle") as HTMLButtonElement;
const hostLockEl = document.querySelector("#a-lock") as HTMLElement;
const hostCardEl = document.querySelector(".chat-card.peer-a") as HTMLElement;
const picks: Record<PeerId, HTMLSelectElement> = {
  a: document.querySelector("#a-pick") as HTMLSelectElement,
  b: document.querySelector("#b-pick") as HTMLSelectElement,
};
const shows: Record<PeerId, HTMLButtonElement> = {
  a: document.querySelector("#a-show") as HTMLButtonElement,
  b: document.querySelector("#b-show") as HTMLButtonElement,
};
const services: Record<PeerId, HTMLSelectElement> = {
  a: document.querySelector("#a-service") as HTMLSelectElement,
  b: document.querySelector("#b-service") as HTMLSelectElement,
};
const opens: Record<PeerId, HTMLButtonElement> = {
  a: document.querySelector("#a-open") as HTMLButtonElement,
  b: document.querySelector("#b-open") as HTMLButtonElement,
};
document.querySelector("#version")!.textContent = `v${chrome.runtime.getManifest().version}`;

let tabs: ChatTab[] = [];
let run: RunSnapshot | null = null;
let starting = false;
let error = "";
let selection: ChatSelection = { a: null, b: null };
const selectionPending: Record<PeerId, number> = { a: 0, b: 0 };
let selectionRevision = 0;
const opening: Record<PeerId, boolean> = { a: false, b: false };
let refreshing = false;
let readiness: ReadinessReport | null = null;
// The browser window this panel belongs to; a panel in the Guest's window cannot change the Host.
let panelWindowId: number | null = null;
void chrome.windows.getCurrent().then((win) => { panelWindowId = win.id ?? null; render(); }).catch(() => {});

const reasons: Record<string, string> = {
  "same-tab": "Choose two different tabs.",
  "same-conversation": "Both tabs show the same conversation. Open a separate chat for the Guest.",
  "invalid-target": "Choose a service and a separate chat for the Host and Guest.",
  "run-active": "The shared relay is already running.",
  "chat-busy": "This chat is already generating a reply. Wait for it to finish.",
  "composer-not-empty": "The chat has an unsent draft. Send or clear it before starting.",
  "tab-not-ready": "The chat is not ready. Open it and try again.",
  "no-chat": "Open a chat with a message box, then try again.",
  "logged-out": "Sign in to this chat first.",
  "tab-gone": "A selected chat was closed or navigated away.",
  "send-unconfirmed": "Send was clicked once but the page did not confirm it. Check the chat before restarting.",
  "submit-uncertain": "The chat disconnected during Send. Check whether the message arrived before restarting.",
  "send-disabled": "The chat's Send button did not become available.",
  "interrupted": "The run was interrupted during Send. Check the chat before restarting.",
  "send-did-not-start": "The chat did not start a reply within 30 seconds.",
  "settle-timeout": "The chat did not finish its reply within 10 minutes.",
  "turn-cap": "Forward limit reached. Use Add forwards to continue.",
  "not-extendable": "Only a running relay or one that reached its forward limit can be extended.",
  "invalid-cap": `The forward limit must be between 1 and ${MAX_CAP}.`,
  "invalid-extend": "Enter how many forwards to add.",
  "follow-up-gone": "That follow-up was already started or cancelled.",
  "chat-unavailable": "A saved chat could not be reopened.",
  "stopped": "Stopped by you.",
};

function reasonText(reason?: string): string {
  return reason ? reasons[reason] ?? reason : "";
}

function chosenSelection(): ChatSelection {
  return { ...selection };
}

function applySelection(incoming: ChatSelection): void {
  for (const peer of PEERS) {
    if (!selectionPending[peer]) selection[peer] = incoming[peer];
  }
  selectionRevision++;
  populatePicks();
  render();
  // A chat chosen on its page may be newer than the tab list; fetch it so the card fills in now.
  if (PEERS.some((peer) => selection[peer] !== null && !tabs.some((tab) => tab.tabId === selection[peer]))) void refreshTabs().catch(() => {});
}

function windowNumber(windowId: number): number {
  return [...new Set(tabs.map((tab) => tab.windowId))].indexOf(windowId) + 1;
}

/** True in the panel of the Guest's window, when the Host lives in another window. */
function hostLockedHere(): boolean {
  const host = tabs.find((tab) => tab.tabId === selection.a);
  const guest = tabs.find((tab) => tab.tabId === selection.b);
  return Boolean(host && guest && panelWindowId !== null && guest.windowId === panelWindowId && host.windowId !== panelWindowId);
}

function applyReadiness(report: ReadinessReport): void {
  const selection = chosenSelection();
  if (report.selection.a === selection.a && report.selection.b === selection.b) {
    readiness = report;
    if (report.relay && document.activeElement !== capEl) capEl.value = String(report.relay.cap);
    render();
  }
}

async function refreshReadiness(): Promise<void> {
  try {
    const report = await chrome.runtime.sendMessage({ type: "get-readiness" }) as ReadinessReport | null;
    if (report) { applyReadiness(report); return; }
  } catch { /* Shown as not ready below. */ }
  readiness = null;
  render();
}

async function persistSelection(peer: PeerId): Promise<void> {
  selectionRevision++;
  selectionPending[peer]++;
  readiness = null;
  render();
  try { await chrome.runtime.sendMessage({ type: "set-selection", selection: { [peer]: selection[peer] } }); }
  finally { selectionPending[peer]--; render(); }
  const revision = selectionRevision;
  const saved = await chrome.runtime.sendMessage({ type: "get-selection" }) as ChatSelection | null;
  if (saved && revision === selectionRevision) applySelection(saved);
  await refreshReadiness();
}

// Chrome can stop the service worker, which disconnects this port. Reconnect
// so run state and start results keep arriving; the worker resends state on connect.
function connectWorker(): void {
  const port = chrome.runtime.connect({ name: "transmute-panel" });
  port.onMessage.addListener(onWorkerMessage);
  port.onDisconnect.addListener(() => { setTimeout(connectWorker, 500); });
}

function onWorkerMessage(message: {
  type: string; run?: RunSnapshot | null; result?: StartResult; starting?: boolean;
  selection?: ChatSelection; report?: ReadinessReport; followUps?: FollowUp[];
}): void {
  if (message.type === "followups" && message.followUps) renderFollowUps(message.followUps);
  else if (message.type === "readiness" && message.report) applyReadiness(message.report);
  else if (message.type === "selection" && message.selection) {
    applySelection(message.selection);
  } else if (message.type === "state") {
    run = message.run ?? null;
    if (message.starting !== undefined) starting = message.starting;
    if (run && run.phase !== "stopped") {
      starting = false;
      error = "";
      applySelection({ a: run.targets.a.tabId, b: run.targets.b.tabId });
    }
    render();
  } else if (message.type === "starting") {
    starting = message.starting === true;
    render();
  } else if (message.type === "start-result") {
    starting = false;
    if (message.result && !message.result.ok) {
      const peer = message.result.peer ? `${PEER_NAMES[message.result.peer]}: ` : "";
      error = peer + reasonText(message.result.reason);
    }
    render();
  }
}
connectWorker();

const followUpStatus: Record<FollowUp["status"], string> = {
  pending: "Scheduled", due: "Due now", started: "Started", cancelled: "Cancelled",
};

function renderFollowUps(list: FollowUp[]): void {
  followUpsEl.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("li");
    empty.textContent = "None yet.";
    followUpsEl.append(empty);
    return;
  }
  for (const item of list) {
    const row = document.createElement("li");
    row.dataset.status = item.status;
    const meta = document.createElement("span");
    meta.className = "meta";
    const when = new Date(item.dueAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const chat = item.chats[item.by];
    meta.textContent = `${followUpStatus[item.status]} · ${when} · asked by ${PEER_NAMES[item.by]} (${SITE_NAMES[chat.site]})`;
    row.append(meta, document.createTextNode(item.note));
    if (item.error) {
      const problem = document.createElement("span");
      problem.className = "followup-error";
      const [peer, reason] = item.error.includes(": ") ? item.error.split(": ", 2) : ["", item.error];
      problem.textContent = `${peer ? `${peer}: ` : ""}${reasonText(reason)}`;
      row.append(problem);
    }
    if (item.status === "pending" || item.status === "due") {
      const actions = document.createElement("div");
      actions.className = "actions";
      const start = document.createElement("button");
      start.type = "button";
      start.textContent = item.status === "due" ? "Start follow-up" : "Start now";
      start.addEventListener("click", () => {
        error = "";
        start.disabled = true;
        void chrome.runtime.sendMessage({ type: "followup-start", id: item.id })
          .then((result: { queued?: boolean; reason?: string }) => {
            if (result?.queued === false) { error = reasonText(result.reason); render(); }
          })
          .catch(() => { error = "Unable to start the follow-up."; render(); })
          .finally(() => { start.disabled = false; });
      });
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => {
        void chrome.runtime.sendMessage({ type: "followup-cancel", id: item.id })
          .then((result: { ok?: boolean } | undefined) => {
            if (result?.ok === false) { error = "Unable to cancel the follow-up."; render(); }
          })
          .catch(() => { error = "Unable to cancel the follow-up."; render(); });
      });
      actions.append(start, cancel);
      row.append(actions);
    }
    followUpsEl.append(row);
  }
}

void chrome.runtime.sendMessage({ type: "get-followups" })
  .then((list: FollowUp[] | null) => { if (list) renderFollowUps(list); })
  .catch(() => {});
function showAutoStart(value: unknown): void {
  autoStartEl.checked = Boolean(value);
  render();
}
void chrome.storage.session.get("autoStarter").then(({ autoStarter }) => showAutoStart(autoStarter));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.autoStarter) showAutoStart(changes.autoStarter.newValue);
});
autoStartEl.addEventListener("change", () => {
  void chrome.runtime.sendMessage({ type: "auto-start", prompt: autoStartEl.checked ? openingPrompt() : null, cap: Number(capEl.value) })
    .then((result) => { if (!result?.ok) throw new Error(); })
    .catch(() => { error = "Could not arm auto-start. Check the forward limit and try again."; showAutoStart(null); });
});
void chrome.storage.local.get("alwaysHeaders")
  .then((saved) => { alwaysHeadersEl.checked = saved.alwaysHeaders === true; })
  .catch(() => {});
alwaysHeadersEl.addEventListener("change", () => {
  void chrome.storage.local.set({ alwaysHeaders: alwaysHeadersEl.checked })
    .catch(() => { error = "Unable to save the header setting."; render(); });
});

function populatePicks(): void {
  for (const peer of PEERS) {
    const selected = tabs.find((tab) => tab.tabId === selection[peer]);
    if (selected) services[peer].value = selected.site;
    const site = services[peer].value as SiteId;
    const choices = tabs.filter((tab) => tab.site === site);
    const options = new Map([...picks[peer].options].map((option) => [option.value, option]));
    const desired = [{ value: "", text: choices.length ? `Choose the ${PEER_NAMES[peer]} chat…` : `No ${SITE_NAMES[site]} chats open — click Open chat`, title: "" }];
    for (const tab of choices) {
      desired.push({ value: String(tab.tabId), text: `${tab.title || "New chat"} · Window ${windowNumber(tab.windowId)}`, title: tab.url });
    }
    // Keep existing nodes in place so background polling cannot close a picker.
    for (let index = 0; index < desired.length; index++) {
      const item = desired[index];
      const option = options.get(item.value) ?? document.createElement("option");
      option.value = item.value;
      if (option.textContent !== item.text) option.textContent = item.text;
      if (option.title !== item.title) option.title = item.title;
      if (picks[peer].options[index] !== option) picks[peer].insertBefore(option, picks[peer].options[index] ?? null);
      options.delete(item.value);
    }
    for (const option of options.values()) option.remove();
    const value = selected ? String(selected.tabId) : "";
    if (picks[peer].value !== value) picks[peer].value = value;
  }
}

async function refreshTabs(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  const revision = selectionRevision;
  try {
    const [result, saved] = await Promise.all([
      chrome.runtime.sendMessage({ type: "tabs" }),
      chrome.runtime.sendMessage({ type: "get-selection" }) as Promise<ChatSelection | null>,
    ]);
    if (!result || !saved) throw new Error("Transmute did not answer");
    tabs = (result as ChatTab[]).sort((a, b) => a.windowId - b.windowId || a.tabId - b.tabId);
    if (run && run.phase !== "stopped") applySelection({ a: run.targets.a.tabId, b: run.targets.b.tabId });
    else if (revision === selectionRevision) applySelection(saved);
    else populatePicks();
    render();
    await refreshReadiness();
  } catch {
    error = "Unable to reach Transmute. Reload the extension and reopen this panel.";
    render();
  } finally { refreshing = false; }
}

function selectedTargets(): Record<PeerId, ChatTarget> | null {
  const a = tabs.find((tab) => tab.tabId === selection.a);
  const b = tabs.find((tab) => tab.tabId === selection.b);
  return a && b ? { a, b } : null;
}

function render(): void {
  const active = starting || Boolean(run && run.phase !== "stopped");
  const targets = selectedTargets();
  const problem = targets ? targetProblem(targets) : "invalid-target";
  const cap = Number(capEl.value);
  const selected = chosenSelection();
  const matches = readiness?.selection.a === selected.a && readiness?.selection.b === selected.b;
  const bothReady = matches && readiness!.chats.a.state === "ready" && readiness!.chats.b.state === "ready";
  relayStatusEl.textContent = readiness?.relay?.label ?? "Checking the relay…";
  relayToggleEl.textContent = readiness?.relay?.enabled ? "Pause relay" : "Resume relay";
  relayToggleEl.disabled = !readiness?.relay?.paired;
  startEl.disabled = active || opening.a || opening.b || selectionPending.a > 0 || selectionPending.b > 0 || autoStartEl.checked || !validCap(cap) || Boolean(problem) || !bothReady;
  stopEl.disabled = !active;
  const running = Boolean(run && run.phase !== "stopped");
  const atLimit = run?.phase === "stopped" && run.reason === "turn-cap";
  const extra = Number(extendByEl.value);
  extendEl.disabled = (starting && !running) || !(running || atLimit) || !Number.isInteger(extra) || extra < 1 || (run?.cap ?? 0) >= MAX_CAP;
  extendEl.textContent = atLimit ? "Continue with more forwards" : "Add forwards";
  for (const control of [promptEl, capEl, picks.a, picks.b, services.a, services.b]) control.disabled = active;
  autoStartEl.disabled = active;
  promptEl.disabled = capEl.disabled = active || autoStartEl.checked;
  const hostLocked = hostLockedHere();
  hostLockEl.hidden = !hostLocked;
  hostCardEl.classList.toggle("locked", hostLocked);
  for (const peer of PEERS) {
    const locked = peer === "a" && hostLocked;
    opens[peer].disabled = active || opening[peer] || locked;
    services[peer].disabled = active || opening[peer] || locked;
    picks[peer].disabled = active || opening[peer] || locked;
    const chat = tabs.find((tab) => tab.tabId === selected[peer]);
    shows[peer].disabled = !chat;
    document.querySelector(`#${peer}-details`)!.textContent = chat
      ? `${SITE_NAMES[chat.site]} · ${chat.title || "New chat"} · Window ${windowNumber(chat.windowId)} · ${new URL(chat.url).hostname}` : `Choose an open chat or click Open chat for ${SITE_NAMES[services[peer].value as SiteId]}.`;
    const indicator = document.querySelector(`#${peer}-ready`) as HTMLElement;
    const status = !chat ? { state: "unselected", label: "Not selected" }
      : run && run.phase !== "stopped" && run.pendingTo === peer ? { state: "busy", label: "Replying…" }
      : !matches ? { state: "unavailable", label: "Checking…" } : readiness!.chats[peer];
    indicator.dataset.state = status.state;
    indicator.querySelector("span")!.textContent = status.label;
  }
  if (error) statusEl.textContent = error;
  else if (starting) statusEl.textContent = "Checking both chats…";
  else if (run && run.phase !== "stopped") {
    const receiver = run.pendingTo ? chatLabel(run.pendingTo, run.targets[run.pendingTo]) : "chat";
    statusEl.textContent = `${run.phase === "submit" ? "Sending to" : "Waiting for"} ${receiver} · ${run.forwardsCompleted}/${run.cap} forwards`;
  } else if (problem) statusEl.textContent = reasonText(problem);
  else if (readiness?.relay?.paired) statusEl.textContent = readiness.relay.label;
  else if (run) statusEl.textContent = `Stopped · ${run.forwardsCompleted}/${run.cap} · ${reasonText(run.reason)}`;
  else statusEl.textContent = bothReady ? "Ready · Host goes first" : "Waiting for both chats to be ready…";

  transcriptEl.replaceChildren();
  for (const entry of run?.transcript ?? []) {
    const item = document.createElement("li");
    const meta = document.createElement("span");
    meta.className = "meta";
    const name = (peer?: PeerId | "user") => !peer ? "" : peer === "user" ? "You" : chatLabel(peer, run!.targets[peer]);
    meta.textContent = `${entry.kind} · ${name(entry.from)}${entry.to ? ` → ${name(entry.to)}` : ""}`;
    item.append(meta, document.createTextNode(entry.text));
    transcriptEl.append(item);
  }
}

formEl.addEventListener("submit", (event) => {
  event.preventDefault();
  const targets = selectedTargets();
  if (!targets || startEl.disabled) return;
  starting = true;
  error = "";
  render();
  void chrome.runtime.sendMessage({ type: "start", prompt: openingPrompt(), cap: Number(capEl.value), targets })
    .then((result: { queued?: boolean; reason?: string }) => {
      if (result?.queued === false) { starting = false; error = reasonText(result.reason); render(); }
    })
    .catch(() => { starting = false; error = "Unable to start the relay."; render(); });
});
stopEl.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "stop" })
    .then((result: { ok?: boolean } | undefined) => {
      starting = false;
      if (result?.ok === false) error = "Unable to stop the relay.";
      render();
    })
    .catch(() => { error = "Unable to stop the relay."; render(); });
});
for (const control of [promptEl, capEl]) control.addEventListener("input", () => { error = ""; render(); });
capEl.addEventListener("input", () => {
  const cap = Number(capEl.value);
  if (validCap(cap)) void chrome.runtime.sendMessage({ type: "set-relay-cap", cap }).catch(() => {});
});
extendByEl.addEventListener("input", () => { render(); });
extendEl.addEventListener("click", () => {
  error = "";
  void chrome.runtime.sendMessage({ type: "extend", extra: Number(extendByEl.value) })
    .then((result: { queued?: boolean; ok?: boolean; reason?: string }) => {
      if (result?.queued === false || result?.ok === false) error = reasonText(result.reason);
      render();
    })
    .catch(() => { error = "Unable to extend the relay."; render(); });
});
relayToggleEl.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "set-relay-enabled", enabled: !readiness?.relay?.enabled })
    .then(refreshReadiness)
    .catch(() => { error = "Unable to change the relay."; render(); });
});
for (const peer of PEERS) {
  services[peer].addEventListener("change", () => {
    error = "";
    selection[peer] = null;
    populatePicks();
    void persistSelection(peer).catch(() => { error = "Unable to save the selected service."; render(); });
  });
  opens[peer].addEventListener("click", () => {
    void (async () => {
      opening[peer] = true;
      error = "";
      render();
      try {
        const openedWindow = await chrome.windows.create({ url: SITE_HOME[services[peer].value as SiteId], type: "normal", focused: true });
        if (typeof openedWindow?.id !== "number") throw new Error("Window did not open");
        const tab = openedWindow.tabs?.[0];
        if (typeof tab?.id !== "number") throw new Error("Chat did not open");
        let chat: ChatTab | undefined;
        // A newly created window can briefly report about:blank without its
        // pending URL. Wait until the worker can validate and retain the tab.
        for (let i = 0; i < 50; i++) {
          const available = await chrome.runtime.sendMessage({ type: "tabs" }) as ChatTab[] | null;
          chat = available?.find((candidate) => candidate.tabId === tab.id);
          if (chat) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!chat) throw new Error("Chat did not load");
        tabs = [...tabs.filter((candidate) => candidate.tabId !== tab.id), chat];
        selection[peer] = tab.id;
        populatePicks();
        await persistSelection(peer);
      } catch { error = `Unable to open the ${PEER_NAMES[peer]} chat.`; }
      finally { opening[peer] = false; render(); }
    })().catch(() => {});
  });
  picks[peer].addEventListener("change", () => {
    error = "";
    selection[peer] = picks[peer].value ? Number(picks[peer].value) : null;
    void persistSelection(peer).catch(() => { error = "Unable to save the selected chat."; render(); });
  });
  shows[peer].addEventListener("click", () => {
    void (async () => {
      const result = await chrome.runtime.sendMessage({ type: "show-chat", peer });
      if (!result?.ok) { error = `Unable to show the ${PEER_NAMES[peer]} window.`; render(); }
    })().catch(() => { error = "The selected window is unavailable."; render(); });
  });
}
void refreshTabs().catch(() => {});
setInterval(() => { void refreshTabs().catch(() => {}); }, 2000);
render();
