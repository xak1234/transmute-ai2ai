import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationKey, isChatUrl, siteForHost, targetProblem } from "../src/chats.ts";
import { restoreRun } from "../src/machine/storage.ts";
import { mergeSelection } from "../src/machine/selection.ts";

test("independent role choices preserve the latest opposite role", () => {
  const available = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }];
  const host = mergeSelection({ a: null, b: null }, { a: 1 }, available);
  const paired = mergeSelection(host, { b: 2 }, available);
  assert.deepEqual(paired, { a: 1, b: 2 });
  assert.deepEqual(mergeSelection(paired, { a: 3 }, available), { a: 3, b: 2 });
  assert.deepEqual(mergeSelection(paired, { b: null }, available), { a: 1, b: null });
});

test("moving a selected chat to the other role swaps roles without losing the pair", () => {
  const available = [{ tabId: 1 }, { tabId: 2 }];
  assert.deepEqual(mergeSelection({ a: 1, b: 2 }, { a: 2 }, available), { a: 2, b: 1 });
  assert.deepEqual(mergeSelection({ a: 1, b: 2 }, { b: 1 }, available), { a: 2, b: 1 });
  assert.deepEqual(mergeSelection({ a: null, b: 2 }, { a: 2 }, available), { a: 2, b: null });
});

test("closed or invalid chats cannot enter a saved pair", () => {
  assert.deepEqual(mergeSelection({ a: 1, b: 2 }, { b: 3 }, [{ tabId: 1 }]), { a: 1, b: null });
  assert.deepEqual(mergeSelection({ a: null, b: null }, { a: 1, b: 1 }, [{ tabId: 1 }]), { a: 1, b: null });
});

test("only exact supported service hosts are accepted", () => {
  for (const host of ["chatgpt.com", "www.chatgpt.com", "chat.openai.com"]) assert.equal(siteForHost(host), "chatgpt");
  for (const host of ["claude.ai", "www.claude.ai", "claude.com", "www.claude.com"]) assert.equal(siteForHost(host), "claude");
  for (const host of ["grok.com", "www.grok.com"]) assert.equal(siteForHost(host), "grok");
  for (const host of ["claude.ai.evil.example", "evilchatgpt.com", "chatgpt.com.evil.example", "grok.com.evil.example", "x.com"]) assert.equal(siteForHost(host), null);
});

test("only chat routes are offered, excluding the settings window seen in the live capture", () => {
  for (const url of ["https://chatgpt.com/", "https://chatgpt.com/c/a", "https://chatgpt.com/g/g-123/c/a", "https://claude.ai/new", "https://claude.ai/chat/a", "https://grok.com/", "https://grok.com/c/a", "https://grok.com/chat/a"]) assert.equal(isChatUrl(url), true, url);
  for (const url of ["https://chatgpt.com/settings/plugins-settings", "https://chatgpt.com/auth/login", "https://chatgpt.com/gpts", "https://claude.ai/settings", "https://grok.com/imagine", "https://grok.com/library", "http://grok.com/", "not-a-url"]) assert.equal(isChatUrl(url), false, url);
});

test("Grok conversation identity detects duplicate conversations across route aliases", () => {
  const chat = { site: "grok" as const, title: "Grok", url: "https://grok.com/c/abc", tabId: 1 };
  assert.equal(conversationKey(chat), "grok:abc");
  assert.equal(targetProblem({ a: chat, b: { ...chat, tabId: 2, url: "https://www.grok.com/chat/abc" } }), "same-conversation");
});

test("saved Host and Guest runs can contain Grok", () => {
  const chat = { site: "grok", title: "Grok", url: "https://grok.com/c/a", tabId: 1 };
  const stored = { id: "grok-run", phase: "waiting", first: "a", pendingTo: "a", cap: 2, forwardsCompleted: 0,
    targets: { a: chat, b: { ...chat, site: "claude", tabId: 2, url: "https://claude.ai/chat/b" } }, transcript: [] };
  assert.deepEqual(restoreRun(stored), stored);
});

test("two separate new chats on the same service are allowed", () => {
  const chat = { site: "chatgpt" as const, title: "New chat", url: "https://chatgpt.com/" };
  assert.equal(targetProblem({ a: { ...chat, tabId: 1 }, b: { ...chat, tabId: 2 } }), null);
});

test("legacy transcripts survive the update and interrupted sends cannot resume", () => {
  const run = restoreRun({ phase: "waiting", first: "claude", pendingTo: "claude", cap: 2,
    tabs: { chatgpt: 10, claude: 20 }, forwardsCompleted: 1,
    transcript: [{ kind: "forward", text: "Keep me", at: 1, from: "chatgpt", to: "claude" }],
  });
  assert.equal(run?.phase, "stopped");
  assert.equal(run?.reason, "interrupted");
  assert.equal(run?.first, "b");
  assert.deepEqual(run?.transcript[0], { kind: "forward", text: "Keep me", at: 1, from: "a", to: "b" });
});
