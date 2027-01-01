import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { SiteAdapter } from "../src/adapters/index.ts";
import type { RelayStatus } from "../src/chats.ts";
import { watchManualHost } from "../src/content/manual.ts";

// The Host watcher only reacts to trusted Enter/Send events, which a DOM cannot
// synthesise, so this harness records its listeners and calls them directly.
function harness(responses: Array<{ queued: boolean; reason?: string }>) {
  const { document: dom } = parseHTML('<div id="composer" contenteditable="true"></div>');
  const composer = dom.getElementById("composer") as unknown as HTMLElement;
  const listeners = new Map<string, (event: unknown) => void>();
  const page = { generating: false, count: 1, draft: "" };
  const sent: unknown[] = [];
  const notices: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.Node = (dom.defaultView as unknown as { Node: unknown }).Node;
  g.document = {
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  g.chrome = { runtime: { sendMessage: async (message: unknown) => {
    sent.push(message);
    return responses.shift() ?? { queued: true };
  } } };
  const read = () => ({ status: "ok" as const, text: "reply", assistantCount: page.count, generating: page.generating, pageError: null });
  const adapter: SiteAdapter = {
    findComposer: () => composer,
    inspect: () => ({ status: "ok", composerEmpty: !page.draft, generating: page.generating, pageError: null }),
    read,
    insert: () => true,
    composerContents: () => page.draft,
    clickSend: () => false,
  };
  const watcher = watchManualHost(adapter, (text) => notices.push(text));
  const pressEnter = () => listeners.get("keydown")?.({ isTrusted: true, key: "Enter", shiftKey: false, isComposing: false, target: composer });
  return { watcher, page, sent, notices, pressEnter };
}

const relay = (extra: Partial<RelayStatus> = {}): RelayStatus =>
  ({ enabled: true, paired: true, active: false, label: "", cap: 2, forwards: 0, ...extra });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a Host send is forwarded even while the page still shows the previous relay as active", async () => {
  const h = harness([]);
  try {
    h.watcher.update("a", relay({ active: true }));
    h.page.draft = "Next question";
    h.pressEnter();
    h.page.generating = true;
    await wait(450);
    assert.equal(h.sent.length, 1);
    assert.equal((h.sent[0] as { type: string; prompt: string }).prompt, "Next question");
  } finally { h.watcher.dispose(); }
});

test("a briefly busy worker is retried, then a lasting rejection is shown on the badge", async () => {
  const retried = harness([{ queued: false, reason: "run-active" }]);
  try {
    retried.watcher.update("a", relay());
    retried.page.draft = "Retry me";
    retried.pressEnter();
    retried.page.generating = true;
    await wait(1200);
    assert.equal(retried.sent.length, 2);
    assert.deepEqual(retried.notices, [""]);
  } finally { retried.watcher.dispose(); }

  const rejected = harness([{ queued: false, reason: "not-host" }]);
  try {
    rejected.watcher.update("a", relay());
    rejected.page.draft = "Not forwarded";
    rejected.pressEnter();
    rejected.page.generating = true;
    await wait(450);
    assert.equal(rejected.sent.length, 1);
    assert.match(rejected.notices[0] ?? "", /no longer the Host/);
  } finally { rejected.watcher.dispose(); }
});

test("a paused relay and Guest messages do not start an exchange", async () => {
  const h = harness([]);
  try {
    h.watcher.update("a", relay({ enabled: false }));
    h.page.draft = "Paused";
    h.pressEnter();
    h.page.generating = true;
    h.watcher.update("b", relay());
    h.pressEnter();
    await wait(450);
    assert.equal(h.sent.length, 0);
  } finally { h.watcher.dispose(); }
});
