import type { PeerId } from "../chats.ts";
import type { RunSnapshot, TranscriptEntry } from "./run.ts";

type LegacySite = "chatgpt" | "claude";
type LegacyEntry = Omit<TranscriptEntry, "from" | "to"> & {
  from?: LegacySite | "user";
  to?: LegacySite;
};
type LegacyRun = Omit<RunSnapshot, "id" | "targets" | "first" | "pendingTo" | "transcript"> & {
  first: LegacySite;
  pendingTo?: LegacySite;
  tabs: Record<LegacySite, number>;
  transcript: LegacyEntry[];
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function restoreRun(stored: unknown): RunSnapshot | null {
  if (!record(stored) || !["submit", "waiting", "stopped"].includes(String(stored.phase)) ||
      !Number.isInteger(stored.cap) || !Number.isInteger(stored.forwardsCompleted) ||
      !Array.isArray(stored.transcript)) return null;
  const legacy = !("targets" in stored);
  const roles = legacy ? ["chatgpt", "claude"] : ["a", "b"];
  if (!roles.includes(String(stored.first)) ||
      (stored.pendingTo !== undefined && !roles.includes(String(stored.pendingTo)))) return null;
  if (!stored.transcript.every((entry: unknown) => record(entry) &&
      ["seed", "forward", "final"].includes(String(entry.kind)) && typeof entry.text === "string" &&
      typeof entry.at === "number" && (entry.from === undefined || entry.from === "user" || roles.includes(String(entry.from))) &&
      (entry.to === undefined || roles.includes(String(entry.to))))) return null;
  if (!legacy) {
    if (typeof stored.id !== "string" || !record(stored.targets)) return null;
    for (const peer of ["a", "b"]) {
      const target = stored.targets[peer];
      if (!record(target) || !Number.isInteger(target.tabId) || !["chatgpt", "claude", "grok", "gemini"].includes(String(target.site)) ||
          typeof target.url !== "string" || typeof target.title !== "string") return null;
    }
    return stored as unknown as RunSnapshot;
  }
  if (!record(stored.tabs) || !Number.isInteger(stored.tabs.chatgpt) || !Number.isInteger(stored.tabs.claude)) return null;
  const value = stored as unknown as LegacyRun;
  const peer = (site: LegacySite): PeerId => site === "chatgpt" ? "a" : "b";
  const { tabs, first, pendingTo, transcript, ...rest } = value;
  return {
    ...rest,
    id: "legacy-run",
    phase: "stopped",
    reason: value.phase === "stopped" ? value.reason : "interrupted",
    first: peer(first),
    pendingTo: pendingTo ? peer(pendingTo) : undefined,
    targets: {
      a: { tabId: tabs.chatgpt, site: "chatgpt", title: "ChatGPT", url: "https://chatgpt.com/" },
      b: { tabId: tabs.claude, site: "claude", title: "Claude", url: "https://claude.ai/" },
    },
    transcript: transcript.map((entry) => ({
      ...entry,
      from: entry.from && entry.from !== "user" ? peer(entry.from) : entry.from,
      to: entry.to ? peer(entry.to) : undefined,
    })),
  };
}
