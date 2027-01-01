import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
import { inspect, read } from "../src/adapters/chatgpt.ts";

const dir = dirname(fileURLToPath(import.meta.url));

function load(name: string): Document {
  const html = readFileSync(join(dir, "fixtures", name), "utf8");
  return parseHTML(html).document;
}

test("chatgpt streaming is generating", () => {
  const doc = load("chatgpt-streaming.html");
  const result = read(doc);
  assert.equal(result.generating, true);
});

test("Work Mode returns the reply body without the screen reader heading or buttons", () => {
  const { document } = parseHTML(`<body>
    <div data-chatgpt-search-unit-key="fallback-turn-2:assistant">
      <h4 class="sr-only" data-conversation-role="assistant">ChatGPT said:</h4>
      <div data-markdown-text-style="assistant-message">The finished reply.</div><button>Copy</button>
    </div><div class="ProseMirror" contenteditable="true"></div></body>`);
  assert.equal(read(document).text, "The finished reply.");
  assert.equal(read(document).assistantCount, 1);
});

test("chatgpt settled text matches the fixture", () => {
  const doc = load("chatgpt-settled.html");
  const result = read(doc);
  assert.equal(result.generating, false);
  assert.equal(result.text, "The settled answer.");
  assert.equal(inspect(doc).status, "ok");
});

test("chatgpt error banner is pageError", () => {
  const doc = load("chatgpt-error.html");
  const result = read(doc);
  assert.ok(result.pageError);
  assert.match(result.pageError, /You've reached your limit/);
});
