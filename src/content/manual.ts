import type { SiteAdapter } from "../adapters/index.ts";
import type { ReadResult } from "../machine/run.ts";
import type { PeerId, RelayStatus } from "../chats.ts";

// A relay that has just finished can still be reported as active for one
// readiness interval. Retry a "run-active" rejection briefly before reporting it.
export const RUN_ACTIVE_RETRY_MS = 2500;
const RETRY_DELAY_MS = 400;

const REJECTIONS: Record<string, string> = {
  "run-active": "The relay is busy; this message was not forwarded.",
  "relay-paused": "The relay is paused; this message was not forwarded.",
  "not-host": "This chat is no longer the Host; the message was not forwarded.",
};

// Capture the baseline before the site's own trusted Send action. Extension
// submissions use synthetic clicks and cannot start a second relay here.
export function watchManualHost(adapter: SiteAdapter, notify: (text: string) => void = () => {}): {
  update(peer: PeerId | null, relay?: RelayStatus): void;
  dispose(): void;
} {
  let peer: PeerId | null = null;
  let relay: RelayStatus | undefined;
  let pending: { baseline: ReadResult; prompt: string; at: number; notBefore: number } | null = null;
  let polling = false;
  let disposed = false;

  // The worker decides whether a relay is already running. Gating on the
  // page's last readiness copy dropped messages sent just after an exchange.
  function capture(): void {
    if (peer !== "a" || !relay?.paired || !relay.enabled) return;
    const inspected = adapter.inspect(document);
    const prompt = adapter.composerContents(document).trim();
    if (!prompt || inspected.status !== "ok" || inspected.generating || inspected.pageError) return;
    const now = Date.now();
    pending = { baseline: adapter.read(document), prompt, at: now, notBefore: now };
  }

  function keydown(event: KeyboardEvent): void {
    if (!event.isTrusted || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    const composer = adapter.findComposer(document);
    if (composer && event.target instanceof Node && composer.contains(event.target)) capture();
  }

  function click(event: MouseEvent): void {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return;
    const testId = button.getAttribute("data-testid") ?? "";
    const label = button.getAttribute("aria-label") ?? "";
    if (["send-button", "composer-send-button", "chat-submit"].includes(testId) ||
        button.hasAttribute("data-composer-submit") || button.id === "composer-submit-button" ||
        /^(?:send(?: prompt| message)?|submit)$/i.test(label)) capture();
  }

  async function poll(): Promise<void> {
    if (polling || disposed || !pending) return;
    const attempt = pending;
    if (Date.now() - attempt.at > 30000) {
      pending = null;
      notify("No Host reply detected. When the reply finishes, press Start to send it.");
      return;
    }
    if (peer !== "a" || !relay?.enabled || !relay.paired) {
      pending = null;
      return;
    }
    if (Date.now() < attempt.notBefore) return;
    const read = adapter.read(document);
    if (read.status !== "ok" || !(read.generating || read.assistantCount > attempt.baseline.assistantCount)) return;
    pending = null;
    polling = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "host-send", prompt: attempt.prompt,
        baselineCount: attempt.baseline.assistantCount, baselineText: attempt.baseline.text || null }) as
        { queued?: boolean; reason?: string } | undefined;
      if (result?.queued === true) notify("");
      else if (result?.queued === false) {
        const reason = result.reason ?? "relay-error";
        if (reason === "run-active" && Date.now() - attempt.at < RUN_ACTIVE_RETRY_MS && pending === null) {
          pending = { ...attempt, notBefore: Date.now() + RETRY_DELAY_MS };
        } else {
          notify(REJECTIONS[reason] ?? `The relay could not start (${reason}).`);
        }
      }
    } catch {
      // A reload disconnects the old watcher.
      notify("Reload Transmute and refresh this chat.");
    } finally { polling = false; }
  }

  document.addEventListener("keydown", keydown, true);
  document.addEventListener("click", click, true);
  const timer = setInterval(() => { void poll().catch(() => {}); }, 200);
  return {
    update(nextPeer, nextRelay) {
      if (nextPeer !== peer || !nextRelay?.enabled) pending = null;
      peer = nextPeer;
      relay = nextRelay;
    },
    dispose() {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("click", click, true);
    },
  };
}
