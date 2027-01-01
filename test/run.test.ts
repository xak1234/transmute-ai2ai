import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createOrchestrator,
  type Deps,
  type InspectResult,
  type ReadResult,
  type RunSnapshot,
} from "../src/machine/run.ts";
import { SCHEDULE_TIP } from "../src/machine/schedule.ts";

function emptyInspect(): InspectResult {
  return { status: "ok", composerEmpty: true, pageError: null };
}

function makeHarness(opts: {
  inspect?: Deps["inspect"];
  onSave?: (run: RunSnapshot | null) => void | Promise<void>;
  tabAlive?: Deps["tabAlive"];
} = {}) {
  let store: RunSnapshot | null = null;
  let now = 0;
  const submits: string[] = [];
  const submitTabs: number[] = [];
  let assistantCount = 0;
  let currentText = "";
  let emptyReplies = false;
  let generatingForever = false;
  let neverNew = false;

  const deps: Deps = {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    load: async () => store,
    save: async (run) => {
      store = run;
      await opts.onSave?.(run);
    },
    inspect: opts.inspect ?? (async () => emptyInspect()),
    submit: async (tabId, text) => {
      submits.push(text);
      submitTabs.push(tabId);
      const baselineCount = assistantCount;
      const baselineText = currentText || null;
      if (neverNew) {
        return { ok: true, baselineCount, baselineText };
      }
      assistantCount += 1;
      currentText = emptyReplies ? "" : `Reply ${assistantCount}`;
      return { ok: true, baselineCount, baselineText };
    },
    read: async (): Promise<ReadResult> => {
      if (generatingForever) {
        return {
          status: "ok",
          text: `partial-${now}`,
          assistantCount: assistantCount + 1,
          generating: true,
          pageError: null,
        };
      }
      return {
        status: "ok",
        text: currentText,
        assistantCount,
        generating: false,
        pageError: null,
      };
    },
    tabAlive: opts.tabAlive ?? (async () => true),
  };

  const orch = createOrchestrator(deps);
  return {
    orch,
    deps,
    submits,
    submitTabs,
    get store() {
      return store;
    },
    set store(value: RunSnapshot | null) {
      store = value;
    },
    setEmptyReplies() {
      emptyReplies = true;
    },
    setGeneratingForever() {
      generatingForever = true;
    },
    setNeverNew() {
      neverNew = true;
    },
    setSubmit(fn: Deps["submit"]) {
      deps.submit = fn;
    },
    setRead(fn: Deps["read"]) {
      deps.read = fn;
    },
  };
}

const targets = {
  a: { tabId: 1, site: "chatgpt" as const, title: "A", url: "https://chatgpt.com/c/a" },
  b: { tabId: 2, site: "claude" as const, title: "B", url: "https://claude.ai/chat/b" },
};
const toGuest = "New message (ChatGPT) to (Claude):\n";
const toHost = "New message (Claude) to (ChatGPT):\n";

test("a manually sent Host prompt is recorded but never submitted a second time", async () => {
  const h = makeHarness();
  let count = 1;
  let text = "Host answer";
  h.setRead(async () => ({ status: "ok", text, assistantCount: count, generating: false, pageError: null }));
  h.setSubmit(async (tabId, sent) => {
    h.submits.push(sent);
    h.submitTabs.push(tabId);
    const baselineCount = count;
    const baselineText = text;
    count++;
    text = `Answer ${count}`;
    return { ok: true, baselineCount, baselineText };
  });
  const result = await h.orch.startFromHost({ prompt: "User typed this in Host", cap: 2, targets,
    baselineCount: 0, baselineText: null });
  assert.equal(result.ok, true);
  assert.deepEqual(h.submits, [toGuest + "Host answer", toHost + "Answer 2"]);
  assert.deepEqual(h.submitTabs, [targets.b.tabId, targets.a.tabId]);
  assert.deepEqual(h.store?.transcript.map((entry) => entry.kind), ["seed", "forward", "forward", "final"]);
  assert.equal(h.store?.transcript[0].text, "User typed this in Host");
  assert.equal(h.store?.reason, "turn-cap");
});

test("manual Host attachment preserves an unsent Guest draft", async () => {
  const h = makeHarness({ inspect: async (id) => ({ ...emptyInspect(), composerEmpty: id !== targets.b.tabId }) });
  const result = await h.orch.startFromHost({ prompt: "Already sent", cap: 2, targets,
    baselineCount: 0, baselineText: null });
  assert.deepEqual(result, { ok: false, reason: "composer-not-empty", peer: "b" });
  assert.equal(h.submits.length, 0);
});

test("Stop while attaching a manual Host reply prevents every forward", async () => {
  const controller = new AbortController();
  const h = makeHarness({ onSave: async (run) => {
    if (run?.phase === "waiting") controller.abort();
  } });
  const result = await h.orch.startFromHost({ prompt: "Already sent in Host", cap: 2, targets,
    baselineCount: 0, baselineText: null }, controller.signal);
  assert.deepEqual(result, { ok: false, reason: "stopped" });
  assert.equal(h.submits.length, 0);
  assert.equal(h.store?.reason, "stopped");
});

test("cap 2 settles into a final reply with three submits", async () => {
  const h = makeHarness();
  const result = await h.orch.start({
    prompt: "Hello",
    first: "a",
    cap: 2,
    targets,
  });
  assert.equal(result.ok, true);
  assert.equal(h.submits.length, 3);
  assert.equal(h.submits[0], "Hello");
  assert.equal(h.submits[1], toGuest + "Reply 1");
  assert.equal(h.submits[2], toHost + "Reply 2");
  assert.equal(h.store?.phase, "stopped");
  assert.equal(h.store?.reason, "turn-cap");
  const kinds = h.store?.transcript.map((e) => e.kind);
  assert.deepEqual(kinds, ["seed", "forward", "forward", "final"]);
});

test("stop during waiting performs no further submit", async () => {
  const h = makeHarness();
  let reads = 0;
  h.setRead(async () => {
    reads += 1;
    if (reads === 1) await h.orch.stop();
    return {
      status: "ok",
      text: "partial",
      assistantCount: 1,
      generating: true,
      pageError: null,
    };
  });
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.submits.length, 1);
  assert.equal(h.store?.reason, "stopped");
});

test("stop persisted before the submit call skips submit", async () => {
  let orchRef: ReturnType<typeof createOrchestrator> | null = null;
  let halted = false;
  const h = makeHarness({
    onSave: async (run) => {
      if (run?.phase === "submit" && !halted) {
        halted = true;
        await orchRef!.stop();
      }
    },
  });
  orchRef = h.orch;
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.submits.length, 0);
  assert.equal(h.store?.reason, "stopped");
});

test("insert-mismatch stops with no later submit", async () => {
  const h = makeHarness();
  h.setSubmit(async () => ({
    ok: false,
    reason: "insert-mismatch",
    baselineCount: 0,
    baselineText: null,
  }));
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.store?.reason, "insert-mismatch");
  assert.equal(h.store?.attemptedText, "Hello");
  assert.equal(h.submits.length, 0);
});

test("empty settled reply stops without a forward", async () => {
  const h = makeHarness();
  h.setEmptyReplies();
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.submits.length, 1);
  assert.equal(h.store?.reason, "empty-reply");
});

test("ten minutes without settle is settle-timeout", async () => {
  const h = makeHarness();
  h.setGeneratingForever();
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.store?.reason, "settle-timeout");
  assert.equal(h.submits.length, 1);
});

test("thirty seconds with no new reply is send-did-not-start", async () => {
  const h = makeHarness();
  h.setNeverNew();
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.store?.reason, "send-did-not-start");
  assert.equal(h.submits.length, 1);
});

test("tab close during waiting is tab-gone", async () => {
  let alive = true;
  const h = makeHarness({ tabAlive: async () => alive });
  let reads = 0;
  h.setRead(async () => {
    reads += 1;
    if (reads === 1) alive = false;
    return {
      status: "ok",
      text: "partial",
      assistantCount: 1,
      generating: true,
      pageError: null,
    };
  });
  await h.orch.start({ prompt: "Hello", first: "a", cap: 6, targets });
  assert.equal(h.store?.reason, "tab-gone");
});

test("resume on phase submit does not call submit", async () => {
  const h = makeHarness();
  h.store = {
    id: "resume-test",
    phase: "submit",
    cap: 2,
    first: "a",
    targets,
    pendingText: "Hello",
    pendingTo: "a",
    forwardsCompleted: 0,
    transcript: [],
  };
  await h.orch.resume();
  assert.equal(h.submits.length, 0);
  assert.equal(h.store?.reason, "interrupted");
});

test("resume on waiting with cap 2 then one settled reply submits once", async () => {
  const h = makeHarness();
  h.store = {
    id: "resume-test",
    phase: "waiting",
    cap: 2,
    first: "a",
    targets,
    pendingText: "Hello",
    pendingTo: "a",
    forwardsCompleted: 0,
    waitStartedAt: 0,
    baselineCount: 0,
    baselineText: null,
    sawGenerating: false,
    transcript: [
      { kind: "seed", text: "Hello", at: 0, from: "user", to: "a" },
    ],
  };
  h.setRead(async () => ({
    status: "ok",
    text: "Reply from resume",
    assistantCount: 1,
    generating: false,
    pageError: null,
  }));
  h.setSubmit(async (_tabId, text) => {
    h.submits.push(text);
    return { ok: true, baselineCount: 99, baselineText: "x" };
  });
  await h.orch.resume();
  assert.equal(h.submits.length, 1);
  assert.equal(h.submits[0], toGuest + "Reply from resume");
});

test("non-empty composer on inspect performs no submit", async () => {
  const h = makeHarness({
    inspect: async () => ({
      status: "ok",
      composerEmpty: false,
      pageError: null,
    }),
  });
  const result = await h.orch.start({
    prompt: "Hello",
    first: "a",
    cap: 6,
    targets,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "composer-not-empty");
  assert.equal(h.submits.length, 0);
  assert.equal(h.store, null);
});

for (const site of ["chatgpt", "claude", "grok"] as const) {
  test(`two separate ${site} chats always start with the Host, including a stale first-speaker setting`, async () => {
    const h = makeHarness();
    const root = site === "chatgpt" ? "https://chatgpt.com/c/" : site === "grok" ? "https://grok.com/c/" : "https://claude.ai/chat/";
    const pair = {
      a: { ...targets.a, site, url: root + "one" },
      b: { ...targets.b, site, url: root + "two" },
    };
    await h.orch.start({ prompt: "Hello", first: "b", cap: 2, targets: pair });
    assert.deepEqual(h.submitTabs, [1, 2, 1]);
    assert.equal(h.store?.reason, "turn-cap");
    assert.deepEqual(h.store?.transcript.map((entry) => entry.from), ["user", "a", "b", "a"]);
  });
}

test("selecting the same tab twice cannot start a relay", async () => {
  const h = makeHarness();
  const result = await h.orch.start({ prompt: "Hello", first: "a", cap: 2,
    targets: { a: targets.a, b: { ...targets.b, tabId: 1 } } });
  assert.deepEqual(result, { ok: false, reason: "same-tab" });
  assert.equal(h.submits.length, 0);
});

test("selecting the same conversation in two tabs cannot start a relay", async () => {
  const h = makeHarness();
  const result = await h.orch.start({ prompt: "Hello", first: "a", cap: 2,
    targets: { a: targets.a, b: { ...targets.a, tabId: 2, url: "https://chat.openai.com/c/a?model=other" } } });
  assert.deepEqual(result, { ok: false, reason: "same-conversation" });
  assert.equal(h.submits.length, 0);
});

test("a chat already generating cannot start a relay", async () => {
  const h = makeHarness({ inspect: async () => ({ ...emptyInspect(), generating: true }) });
  const result = await h.orch.start({ prompt: "Hello", first: "a", cap: 2, targets });
  assert.deepEqual(result, { ok: false, reason: "chat-busy", peer: "a" });
  assert.equal(h.submits.length, 0);
});

test("Stop during preflight prevents the seed from being sent", async () => {
  const controller = new AbortController();
  const h = makeHarness({ inspect: async () => { controller.abort(); return emptyInspect(); } });
  const result = await h.orch.start({ prompt: "Hello", first: "a", cap: 2, targets }, controller.signal);
  assert.deepEqual(result, { ok: false, reason: "stopped" });
  assert.equal(h.submits.length, 0);
  assert.equal(h.store, null);
});

test("the forward limit accepts 99 and rejects values above the maximum", async () => {
  const h = makeHarness();
  assert.deepEqual(await h.orch.start({ prompt: "Hello", first: "a", cap: 1000, targets }),
    { ok: false, reason: "invalid-cap" });
  assert.equal(h.submits.length, 0);
  const ok = makeHarness();
  ok.setNeverNew();
  const stopper = ok.orch.start({ prompt: "Hello", first: "a", cap: 99, targets });
  await stopper;
  assert.equal(ok.store?.cap, 99);
});

test("extending a running relay adds forwards before it stops", async () => {
  let extended = false;
  let orchRef: ReturnType<typeof createOrchestrator> | null = null;
  const h = makeHarness({ onSave: async (run) => {
    if (!extended && run?.phase === "waiting" && run.forwardsCompleted === 1) {
      extended = true;
      assert.deepEqual(await orchRef!.extend(2), { ok: true });
    }
  } });
  orchRef = h.orch;
  await h.orch.start({ prompt: "Hello", first: "a", cap: 1, targets });
  assert.equal(h.store?.cap, 3);
  assert.equal(h.store?.forwardsCompleted, 3);
  assert.equal(h.store?.reason, "turn-cap");
  assert.equal(h.submits.length, 4);
});

test("extending a relay that reached its limit forwards the final reply once", async () => {
  const h = makeHarness();
  await h.orch.start({ prompt: "Hello", first: "a", cap: 1, targets });
  assert.equal(h.store?.reason, "turn-cap");
  assert.equal(h.submits.length, 2);
  const result = await h.orch.extend(2);
  assert.deepEqual(result, { ok: true });
  // Headers stop after the first HEADER_TURNS forwards of a relay.
  assert.deepEqual(h.submits.slice(2), [toHost + "Reply 2", "Reply 3"]);
  assert.deepEqual(h.submitTabs.slice(2), [targets.a.tabId, targets.b.tabId]);
  assert.equal(h.store?.cap, 3);
  assert.equal(h.store?.forwardsCompleted, 3);
  assert.equal(h.store?.reason, "turn-cap");
  assert.deepEqual(h.store?.transcript.map((e) => e.kind), ["seed", "forward", "forward", "forward", "final"]);
});

test("a relay stopped for another reason cannot be extended", async () => {
  const h = makeHarness();
  h.setEmptyReplies();
  await h.orch.start({ prompt: "Hello", first: "a", cap: 2, targets });
  assert.equal(h.store?.reason, "empty-reply");
  assert.deepEqual(await h.orch.extend(5), { ok: false, reason: "not-extendable" });
  assert.equal(h.submits.length, 1);
});

test("continuing at the limit waits for an unsent draft to be cleared", async () => {
  let draft = false;
  const h = makeHarness({ inspect: async () => ({ ...emptyInspect(), composerEmpty: !draft }) });
  await h.orch.start({ prompt: "Hello", first: "a", cap: 1, targets });
  draft = true;
  assert.deepEqual(await h.orch.extend(1), { ok: false, reason: "composer-not-empty", peer: "a" });
  assert.equal(h.submits.length, 2);
  assert.equal(h.store?.reason, "turn-cap");
});

test("schedule directives are booked for the replying AI, limited per relay, and removed before forwarding", async () => {
  const h = makeHarness();
  const booked: { by: string; notes: string[] }[] = [];
  h.deps.schedule = async (_run, by, requests) => { booked.push({ by, notes: requests.map((r) => r.note) }); return requests.length; };
  let count = 0;
  h.setSubmit(async (tabId, text) => {
    h.submits.push(text);
    h.submitTabs.push(tabId);
    return { ok: true, baselineCount: count++, baselineText: null };
  });
  h.setRead(async () => ({ status: "ok", assistantCount: count, generating: false, pageError: null,
    text: count === 1 ? "Fixed it. [[schedule 1h: check CI]] [[schedule 2h: a]] [[schedule 3h: b]]" : `Reply ${count}` }));
  await h.orch.start({ prompt: "Hello", cap: 1, targets });
  assert.deepEqual(booked, [{ by: "a", notes: ["check CI", "a"] }]);
  assert.equal(h.submits[1], toGuest + "Fixed it.");
  assert.equal(h.store?.scheduled, 2);
  assert.equal(h.store?.reason, "turn-cap");
});

test("headers appear only on the first two forwards unless always enabled", async () => {
  const h = makeHarness();
  await h.orch.start({ prompt: "Hello", cap: 4, targets });
  assert.deepEqual(h.submits.slice(1), [toGuest + "Reply 1", toHost + "Reply 2", "Reply 3", "Reply 4"]);
  const always = makeHarness();
  always.deps.alwaysHeaders = async () => true;
  await always.orch.start({ prompt: "Hello", cap: 3, targets });
  assert.deepEqual(always.submits.slice(1), [toGuest + "Reply 1", toHost + "Reply 2", toGuest + "Reply 3"]);
});

test("the scheduling tip is added the first time each chat receives a forward", async () => {
  const h = makeHarness();
  const seen = new Set<number>();
  h.deps.brief = async (target) => {
    if (seen.has(target.tabId)) return false;
    seen.add(target.tabId);
    return true;
  };
  await h.orch.start({ prompt: "Hello", cap: 3, targets });
  assert.deepEqual(h.submits.slice(1), [toGuest + "Reply 1\n" + SCHEDULE_TIP, toHost + "Reply 2\n" + SCHEDULE_TIP, "Reply 3"]);
});

test("a follow-up opener sends the first message to the AI that asked for it", async () => {
  const h = makeHarness();
  await h.orch.start({ prompt: "Follow up", cap: 1, targets }, undefined, "b");
  assert.deepEqual(h.submitTabs, [targets.b.tabId, targets.a.tabId]);
  assert.equal(h.store?.first, "b");
  assert.equal(h.store?.transcript[0].to, "b");
  assert.equal(h.submits[1], toHost + "Reply 1");
});
