import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { findComposer, inspect } from "../src/adapters/chatgpt.ts";
import { findComposer as findClaude } from "../src/adapters/claude.ts";
import {
  composerEmpty,
  composerText,
  insertText,
  normalizeComposerText,
  revealChatEnd,
} from "../src/adapters/shared.ts";

test("chatgpt prefers a contenteditable over a hidden textarea with the same id", () => {
  const { document } = parseHTML(`<!doctype html>
    <textarea id="prompt-textarea" style="display:none"></textarea>
    <div class="ProseMirror" id="prompt-textarea" contenteditable="true"><p><br></p></div>
  `);
  const composer = findComposer(document);
  assert.ok(composer);
  assert.equal(composer.tagName, "DIV");
  assert.equal(inspect(document).composerEmpty, true);
});

test("placeholder-only composer counts as empty", () => {
  const { document } = parseHTML(
    `<div contenteditable="true" data-placeholder="Ask anything">Ask anything</div>`,
  );
  const el = document.querySelector("div") as HTMLElement;
  assert.equal(composerEmpty(el), true);
});

test("insertText writes into a contenteditable when execCommand is absent", () => {
  const { document } = parseHTML(
    `<div class="ProseMirror" contenteditable="true"><p><br></p></div>`,
  );
  const el = document.querySelector("div") as HTMLElement;
  insertText(el, "Hello from Transmute");
  assert.equal(normalizeComposerText(composerText(el)), "Hello from Transmute");
});

test("claude composer is the ProseMirror box", () => {
  const { document } = parseHTML(`<!doctype html>
    <div class="ProseMirror" contenteditable="true"></div>
    <button aria-label="Send message">Send</button>
  `);
  const composer = findClaude(document);
  assert.ok(composer);
  assert.equal(composer.classList.contains("ProseMirror"), true);
});

test("revealChatEnd clicks the down arrow that shows the rest of a long thread", () => {
  const { document } = parseHTML(`<!doctype html><body>
    <div data-message-author-role="assistant">Long reply</div>
    <button aria-label="Scroll to bottom">Down</button>
  </body>`);
  const button = document.querySelector("button") as HTMLButtonElement;
  let clicks = 0;
  button.click = () => {
    clicks += 1;
  };
  revealChatEnd(document);
  assert.equal(clicks, 1);
});
