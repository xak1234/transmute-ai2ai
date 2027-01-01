import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { inspect, read } from "../src/adapters/claude.ts";

const dir = dirname(fileURLToPath(import.meta.url));

function load(name: string): Document {
  const html = readFileSync(join(dir, "fixtures", name), "utf8");
  return parseHTML(html).document;
}

test("claude streaming is generating", () => {
  const doc = load("claude-streaming.html");
  const result = read(doc);
  assert.equal(result.generating, true);
});

test("claude settled text matches the fixture", () => {
  const doc = load("claude-settled.html");
  const result = read(doc);
  assert.equal(result.generating, false);
  assert.equal(result.text, "The settled answer.");
  assert.equal(inspect(doc).status, "ok");
});

test("claude error banner is pageError", () => {
  const doc = load("claude-error.html");
  const result = read(doc);
  assert.ok(result.pageError);
  assert.match(result.pageError, /You've reached your limit/);
});

test("a non-error alert is not a page error", () => {
  const { document } = parseHTML(`<!doctype html><body>
    <div role="alert">Copied</div>
    <div data-testid="assistant-message">Hi</div>
    <div class="ProseMirror" contenteditable="true"></div>
  </body>`);
  assert.equal(read(document).pageError, null);
  assert.equal(inspect(document).status, "ok");
});

test("claude streaming attribute counts as generating and a false value does not", () => {
  const streaming = parseHTML(`<!doctype html><body>
    <div data-testid="assistant-message" data-is-streaming="true">Partial</div>
    <div class="ProseMirror" contenteditable="true"></div>
  </body>`).document;
  assert.equal(read(streaming).generating, true);
  const settled = parseHTML(`<!doctype html><body>
    <div data-testid="assistant-message" data-is-streaming="false">Done</div>
    <div class="ProseMirror" contenteditable="true"></div>
  </body>`).document;
  assert.equal(read(settled).generating, false);
  assert.equal(read(settled).text, "Done");
});

test("Claude omits hidden headings and controls while waiting for the newest answer body", () => {
  const { document } = parseHTML('<body><div data-testid="assistant-message">Earlier</div><div data-testid="assistant-message"><h3 class="sr-only">Claude said</h3><div class="cds-message-actions-outset">Copy</div></div><div contenteditable="true" class="ProseMirror"></div></body>');
  assert.equal(read(document).text, "");
  const body = document.createElement("div");
  body.className = "standard-markdown";
  body.textContent = "Actual answer";
  document.querySelector("h3")!.after(body);
  assert.equal(read(document).text, "Actual answer");
});
