import type { PeerId, SiteId } from "../chats.ts";

export const MIN_DELAY_MS = 60_000;
export const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PENDING = 10;
export const MAX_PER_RUN = 2;
export const MAX_NOTE = 500;

// Sent once per conversation so each AI knows it can book a follow-up.
export const SCHEDULE_TIP = "Transmute tip: to arrange a follow-up conversation between you two later " +
  "(for example to re-check a code issue), put a line like [[schedule 2h: re-check the login bug fix]] in your reply. " +
  "Use m, h or d, from 1m up to 30d.";

export interface ScheduleRequest {
  delayMs: number;
  note: string;
}

export interface FollowUpChat {
  site: SiteId;
  url: string;
  title: string;
}

export type FollowUpStatus = "pending" | "due" | "started" | "cancelled";

export interface FollowUp {
  id: string;
  // Identifies the reply that asked for it, so a resumed read cannot book it twice.
  source: string;
  createdAt: number;
  dueAt: number;
  note: string;
  by: PeerId;
  chats: Record<PeerId, FollowUpChat>;
  status: FollowUpStatus;
  error?: string;
}

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const PATTERN = /\[\[\s*schedule\s+(\d{1,6})\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*:\s*([^\]]*?)\s*\]\]/gi;

// Removes every [[schedule …]] directive from a reply and returns the requests it made.
export function extractSchedules(text: string): { text: string; requests: ScheduleRequest[] } {
  const requests: ScheduleRequest[] = [];
  const stripped = text.replace(PATTERN, (_match, amount: string, unit: string, note: string) => {
    const clean = note.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE);
    const delay = Number(amount) * UNITS[unit[0].toLowerCase()];
    if (clean) requests.push({ note: clean, delayMs: Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, delay)) });
    return "";
  });
  if (stripped === text) return { text, requests };
  return { text: stripped.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), requests };
}

export function followUpText(followUp: FollowUp): string {
  const asked = new Date(followUp.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `Scheduled follow-up from Transmute (you asked for this on ${asked}):\n${followUp.note}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function restoreFollowUps(stored: unknown): FollowUp[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter((item): item is FollowUp => record(item) && typeof item.id === "string" &&
    typeof item.source === "string" && typeof item.note === "string" && typeof item.createdAt === "number" &&
    typeof item.dueAt === "number" && (item.by === "a" || item.by === "b") &&
    ["pending", "due", "started", "cancelled"].includes(String(item.status)) && record(item.chats) &&
    ["a", "b"].every((peer) => {
      const chat = (item.chats as Record<string, unknown>)[peer];
      return record(chat) && typeof chat.url === "string" && typeof chat.title === "string" &&
        ["chatgpt", "claude", "grok", "gemini"].includes(String(chat.site));
    }));
}
