import { adapterForHost } from "../adapters/index.ts";
import { normalizeComposerText, revealChatEnd } from "../adapters/shared.ts";
import { siteForHost, type ChatReadiness, type PeerId, type RelayStatus } from "../chats.ts";
import { disposeIdentity, setChatIdentity, setIdentityLocked, showRelayNotice, updateOtherReadiness, updateRelayStatus } from "./identity.ts";
import { watchManualHost } from "./manual.ts";

const adapter = adapterForHost(location.hostname);
const contentGlobal = globalThis as typeof globalThis & {
  __transmuteContentDispose?: () => void;
};
let selectedPeer: PeerId | null = null;
let relayStatus: RelayStatus | undefined;
let manual: ReturnType<typeof watchManualHost> | undefined;

if (adapter) {
  try { contentGlobal.__transmuteContentDispose?.(); } catch { /* The old extension context may have been invalidated. */ }
  manual = watchManualHost(adapter, showRelayNotice);
  const listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (message, _sender, sendResponse) => {
    void handle(message)
      .then(sendResponse)
      .catch((err: unknown) => {
        sendResponse({
          ok: false,
          reason: err instanceof Error ? err.message : "content-error",
          baselineCount: 0,
          baselineText: null,
        });
      });
    return true;
  };
  chrome.runtime.onMessage.addListener(listener);
  contentGlobal.__transmuteContentDispose = () => {
    disposeIdentity();
    manual?.dispose();
    chrome.runtime.onMessage.removeListener(listener);
  };
  const site = siteForHost(location.hostname);
  if (site) setChatIdentity(null, site);
  void chrome.runtime.sendMessage({ type: "chat-ready" }).catch(() => {});
}

async function handle(message: { type: string; text?: string; submissionId?: string; peer?: PeerId | null; flash?: boolean; readiness?: ChatReadiness; locked?: boolean; relay?: RelayStatus }) {
  if (!adapter) return { type: "ignored" };
  if (message.type === "ping") return { type: "pong", version: chrome.runtime.getManifest().version };
  if (message.type === "readiness") {
    const status = adapter.inspect(document);
    if (message.peer !== "a" || status.status !== "ok" || status.generating) return status;
    const reply = adapter.read(document);
    return { ...status, hasReply: reply.assistantCount > 0 && Boolean(reply.text.trim()) };
  }
  if (message.type === "observe") return adapter.read(document);
  if (message.type === "peer-readiness") {
    // A selected tab can be ready before the background scan labels every other window.
    if ((message.peer === "a" || message.peer === "b") && selectedPeer !== message.peer) {
      selectedPeer = message.peer;
      const site = siteForHost(location.hostname);
      if (site) setChatIdentity(selectedPeer, site);
    }
    if (message.readiness && typeof message.readiness.label === "string") updateOtherReadiness(message.readiness);
    setIdentityLocked(message.locked === true);
    relayStatus = message.relay;
    updateRelayStatus(relayStatus);
    manual?.update(selectedPeer, relayStatus);
    return { ok: true };
  }
  if (message.type === "identify") {
    const site = siteForHost(location.hostname);
    selectedPeer = message.peer === "a" || message.peer === "b" ? message.peer : null;
    if (site) setChatIdentity(selectedPeer, site, message.flash === true);
    manual?.update(selectedPeer, relayStatus);
    return { ok: true };
  }
  if (message.type === "inspect" || message.type === "read" || message.type === "submit") {
    revealChatEnd(document);
  }
  if (message.type === "inspect") return adapter.inspect(document);
  if (message.type === "read") return adapter.read(document);
  if (message.type === "submit") return submit(message.text ?? "", message.submissionId ?? "");
  return { ok: false, reason: "unknown-message", baselineCount: 0, baselineText: null };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function submit(text: string, submissionId: string) {
  async function allowed(): Promise<boolean> {
    try {
      const result = await chrome.runtime.sendMessage({ type: "submit-allowed", submissionId });
      return result?.allowed === true;
    } catch { return false; }
  }
  if (!adapter) {
    return { ok: false, reason: "no-chat", baselineCount: 0, baselineText: null };
  }
  if (!(await allowed())) {
    return { ok: false, reason: "stopped", baselineCount: 0, baselineText: null };
  }
  const inspected = adapter.inspect(document);
  if (inspected.status !== "ok") {
    const baseline = adapter.read(document);
    return {
      ok: false,
      reason: inspected.status,
      baselineCount: baseline.assistantCount,
      baselineText: baseline.text || null,
    };
  }
  if (!inspected.composerEmpty || inspected.generating) {
    const baseline = adapter.read(document);
    return {
      ok: false,
      reason: inspected.generating ? "chat-busy" : "composer-not-empty",
      baselineCount: baseline.assistantCount,
      baselineText: baseline.text || null,
    };
  }
  const baseline = adapter.read(document);
  adapter.insert(document, text);
  const gemini = siteForHost(location.hostname) === "gemini";
  await sleep(gemini ? 250 : 80);
  const compare = (value: string) => gemini ? normalizeComposerText(value).replace(/\n+/g, "\n") : normalizeComposerText(value);
  const got = compare(adapter.composerContents(document));
  const want = compare(text);
  if (got !== want) {
    return {
      ok: false,
      reason: "insert-mismatch",
      baselineCount: baseline.assistantCount,
      baselineText: baseline.text || null,
    };
  }
  for (let i = 0; i < 25; i++) {
    revealChatEnd(document);
    if (!(await allowed())) {
      return { ok: false, reason: "stopped", baselineCount: baseline.assistantCount, baselineText: baseline.text || null };
    }
    if (!want || compare(adapter.composerContents(document)) !== want) {
      return { ok: false, reason: "insert-mismatch", baselineCount: baseline.assistantCount, baselineText: baseline.text || null };
    }
    if (adapter.clickSend(document)) {
      return {
        ok: true,
        baselineCount: baseline.assistantCount,
        baselineText: baseline.text || null,
      };
    }
    await sleep(40);
  }
  return {
    ok: false,
    reason: "send-disabled",
    baselineCount: baseline.assistantCount,
    baselineText: baseline.text || null,
  };
}
