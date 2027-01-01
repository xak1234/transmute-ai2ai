import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chatgptFillAndSend,
  claudeFillAndSend,
  grokFillAndSend,
  textsMatch,
} from "../src/page/chatgpt-submit.ts";

test("textsMatch trims and treats paragraph newlines as equal", () => {
  assert.equal(textsMatch("hello\n\nworld\n", "hello\nworld"), true);
  assert.equal(textsMatch("hello", "goodbye"), false);
});

test("page script installs the MAIN-world entry point", () => {
  const g = globalThis as Record<string, unknown>;
  assert.equal(g.__transmuteChatgptFillAndSend, chatgptFillAndSend);
  assert.equal(g.__transmuteClaudeFillAndSend, claudeFillAndSend);
  assert.equal(g.__transmuteGrokFillAndSend, grokFillAndSend);
});
