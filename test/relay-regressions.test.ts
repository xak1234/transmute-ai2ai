import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { read } from "../src/adapters/chatgpt.ts";
import { decide, STABLE_MS, type RunSnapshot } from "../src/machine/run.ts";

test("mixed assistant selectors return the newest reply in document order", () => {
  const { document } = parseHTML(`
    <div data-markdown-text-style="assistant-message">Older reply</div>
    <div data-message-author-role="assistant">Newest reply</div>
    <div id="prompt-textarea" contenteditable="true"></div>
  `);
  assert.equal(read(document).text, "Newest reply");
});

test("nested assistant selectors count one message once", () => {
  const { document } = parseHTML(`
    <div data-message-author-role="assistant">
      <div data-markdown-text-style="assistant-message">One reply</div>
    </div>
    <div id="prompt-textarea" contenteditable="true"></div>
  `);
  assert.equal(read(document).assistantCount, 1);
});

test("a hidden Stop button does not keep the reply generating forever", () => {
  const { document } = parseHTML(`
    <div id="prompt-textarea" contenteditable="true"></div>
    <button data-testid="stop-button" hidden>Stop</button>
  `);
  assert.equal(read(document).generating, false);
});

test("a visible Stop button is found after an aria-hidden copy", () => {
  const { document } = parseHTML(`
    <div id="prompt-textarea" contenteditable="true"></div>
    <button data-testid="stop-button" aria-hidden="true">Stop</button>
    <button data-testid="stop-button">Stop</button>
  `);
  assert.equal(read(document).generating, true);
});

const waiting: RunSnapshot = {
  id: "regression",
  phase: "waiting",
  cap: 2,
  first: "a",
  targets: {
    a: { tabId: 1, site: "chatgpt", title: "A", url: "https://chatgpt.com/c/a" },
    b: { tabId: 2, site: "claude", title: "B", url: "https://claude.ai/chat/b" },
  },
  pendingTo: "a",
  forwardsCompleted: 0,
  waitStartedAt: 0,
  baselineCount: 0,
  baselineText: null,
  lastText: "Reply",
  lastChangeAt: 0,
  transcript: [],
};

test("a temporarily missing chat cannot forward stale text", () => {
  const result = decide(waiting, {
    status: "no-chat", text: "Reply", assistantCount: 1,
    generating: false, pageError: null,
  }, STABLE_MS + 100);
  assert.equal(result.type, "poll");
});

test("streaming text must settle after generation ends", () => {
  const streaming = decide(waiting, {
    status: "ok", text: "Reply", assistantCount: 1,
    generating: true, pageError: null,
  }, STABLE_MS + 100);
  const justFinished = decide(streaming.run, {
    status: "ok", text: "Reply", assistantCount: 1,
    generating: false, pageError: null,
  }, STABLE_MS + 200);
  assert.equal(justFinished.type, "poll");
});
