import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { adapterForHost } from "../src/adapters/index.ts";
import { inspect, read } from "../src/adapters/gemini.ts";
import { isChatUrl, targetProblem } from "../src/chats.ts";

const page = (content: string) => parseHTML(`<!doctype html><body>
  <rich-textarea><div contenteditable="true" class="ql-editor"><p><br></p></div></rich-textarea>
  ${content}</body>`).document;

test("Gemini recognises account routes and rejects duplicate chats across URL variants", () => {
  const url = "https://gemini.google.com/app";
  assert.equal(adapterForHost("gemini.google.com")?.read, read);
  assert.equal(isChatUrl(url), true);
  assert.equal(isChatUrl("https://gemini.google.com/share/123"), false);
  const a = { site: "gemini" as const, title: "", tabId: 4, url: url + "/abc" };
  const b = { ...a, tabId: 5, url: "https://gemini.google.com/u/1/app/abc?hl=en" };
  assert.equal(targetProblem({ a, b }), "same-conversation");
  assert.equal(targetProblem({ a, b: { ...b, url: url + "/xyz" } }), null);
});

test("Gemini reads answer text without thoughts, toolbars or user prompts", () => {
  const doc = page(`<model-response><message-content>Earlier</message-content></model-response>
    <user-query>Prompt</user-query><model-response><model-thoughts><message-content>Thinking</message-content></model-thoughts>
    <message-content><div class="markdown">Answer</div></message-content><button>Copy</button></model-response>
    <button aria-label="Stop response">Stop</button>`);
  assert.equal(read(doc).generating, true);
  assert.equal(read(doc).assistantCount, 2);
  assert.equal(read(doc).text, "Answer");
  doc.querySelector("[aria-label]")!.remove();
  assert.equal(read(doc).generating, false);
  doc.querySelector(".ql-editor")!.textContent = "Draft";
  assert.equal(inspect(doc).composerEmpty, false);
});

test("Gemini detects a sign-in link even when the editor is visible", () => {
  assert.equal(inspect(page('<a href="https://accounts.google.com/ServiceLogin?x=1">Sign in</a>')).status, "logged-out");
});
