import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_DELAY_MS, MIN_DELAY_MS, extractSchedules, followUpText, restoreFollowUps, type FollowUp } from "../src/machine/schedule.ts";

test("a schedule directive is removed from the reply and returned as a request", () => {
  const result = extractSchedules("The fix is in.\n[[schedule 2h: re-check the login bug fix]]\nThanks.");
  assert.equal(result.text, "The fix is in.\n\nThanks.");
  assert.deepEqual(result.requests, [{ delayMs: 2 * 3_600_000, note: "re-check the login bug fix" }]);
});

test("units accept short and long forms and case", () => {
  const { requests } = extractSchedules("[[Schedule 30 minutes: a]] [[schedule 3 days: b]] [[SCHEDULE 1hr: c]]");
  assert.deepEqual(requests.map((r) => r.delayMs), [30 * 60_000, 3 * 86_400_000, 3_600_000]);
});

test("delays are clamped to the allowed range", () => {
  const { requests } = extractSchedules("[[schedule 0m: too soon]] [[schedule 90d: too late]]");
  assert.deepEqual(requests.map((r) => r.delayMs), [MIN_DELAY_MS, MAX_DELAY_MS]);
});

test("a directive without a note is dropped but still removed", () => {
  const result = extractSchedules("Hello [[schedule 5m:   ]]");
  assert.equal(result.text, "Hello");
  assert.deepEqual(result.requests, []);
});

test("text without directives is returned unchanged", () => {
  const text = "  Keep   spacing\n\n\nexactly  ";
  assert.deepEqual(extractSchedules(text), { text, requests: [] });
});

test("follow-up text names the original request", () => {
  const item: FollowUp = {
    id: "1", source: "s", createdAt: Date.UTC(2026, 10, 25, 12), dueAt: 0, note: "Check CI", by: "b", status: "due",
    chats: { a: { site: "chatgpt", url: "https://chatgpt.com/c/1", title: "A" }, b: { site: "claude", url: "https://claude.ai/chat/2", title: "B" } },
  };
  assert.match(followUpText(item), /^Scheduled follow-up from Transmute \(you asked for this on .+\):\nCheck CI$/);
  assert.equal(restoreFollowUps([item, { id: 2 }, null]).length, 1);
});
