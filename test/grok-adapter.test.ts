import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { inspect, read, clickSend, findComposer } from "../src/adapters/grok.ts";
import { adapterForHost } from "../src/adapters/index.ts";

const composer = '<div class="query-bar"><textarea aria-label="Ask Grok anything" aria-autocomplete="list"></textarea><button data-testid="chat-submit" type="submit" aria-label="Submit">Send</button></div>';
const doc = (body: string) => parseHTML(`<!doctype html><body>${body}${composer}</body>`).document;

test("Grok's signed-in ProseMirror combobox is detected without the anonymous textarea", () => {
  const page = parseHTML('<body><div class="query-bar-editor tiptap ProseMirror" contenteditable="true" role="combobox" aria-label="Ask Grok anything"><p><br></p></div><textarea style="visibility:hidden"></textarea></body>').document;
  assert.equal(findComposer(page)?.tagName, "DIV");
  assert.equal(inspect(page).status, "ok");
  assert.equal(inspect(page).composerEmpty, true);
  page.querySelector('[contenteditable="true"]')!.textContent = "Keep this draft";
  assert.equal(inspect(page).composerEmpty, false);
});

test("Grok reads the newest response body and ignores user text, thinking and controls", () => {
  const page = doc(`<div data-testid="assistant-message"><div class="response-content-markdown">Old reply</div></div>
    <div data-testid="user-message">Do not forward this</div>
    <div data-testid="assistant-message"><h2 class="sr-only">Grok</h2><div>Thought for 1s</div>
    <div class="response-content-markdown">Newest reply</div><button>Copy</button></div>`);
  assert.equal(read(page).text, "Newest reply");
  assert.equal(read(page).assistantCount, 2);
  assert.equal(inspect(page).status, "ok");
  assert.ok(adapterForHost("grok.com"));
});

test("Grok tracks its verified Stop model response button, including hidden ancestors", () => {
  const page = doc('<button aria-label="Stop model response">Stop</button>');
  assert.equal(read(page).generating, true);
  page.querySelector('button[aria-label="Stop model response"]')!.setAttribute("hidden", "");
  assert.equal(read(page).generating, false);
  const hidden = doc('<aside hidden><button aria-label="Stop model response">Stop</button></aside>');
  assert.equal(read(hidden).generating, false);
});

test("Grok uses the textarea value for draft readiness", () => {
  const page = doc("");
  assert.equal(inspect(page).composerEmpty, true);
  page.querySelector("textarea")!.value = "Keep my draft";
  assert.equal(inspect(page).composerEmpty, false);
});

test("Grok respects aria-disabled and never clicks an unavailable Submit button", () => {
  const page = doc("");
  page.querySelector("button")!.setAttribute("aria-disabled", "true");
  assert.equal(clickSend(page), false);
});

test("Grok sign-in gate and page errors stop forwarding", () => {
  const gate = parseHTML('<body><div role="dialog">Sign up to continue</div></body>').document;
  assert.equal(inspect(gate).status, "logged-out");
  assert.equal(read(gate).status, "logged-out");
  assert.match(read(doc('<div role="alert">Too many requests</div>')).pageError ?? "", /Too many requests/);
});

test("Grok's signed-in account link does not report a usable chat as signed out", () => {
  const page = doc('<a href="https://accounts.x.ai/account">Manage account</a>');
  assert.equal(inspect(page).status, "ok");
  const gate = parseHTML('<body><a href="https://accounts.x.ai/sign-in">Sign in</a></body>').document;
  assert.equal(inspect(gate).status, "logged-out");
});

test("Grok's signed-out landing composer does not show a false green readiness LED", () => {
  const page = doc('<a href="/sign-in?return_to=%2F">Sign in</a><a href="/sign-up?return_to=%2F">Sign up</a>');
  assert.equal(inspect(page).status, "logged-out");
});
