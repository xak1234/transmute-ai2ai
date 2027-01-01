export type SiteId = "chatgpt" | "claude" | "grok" | "gemini";
export type PeerId = "a" | "b";

export interface ChatTarget {
  tabId: number;
  site: SiteId;
  title: string;
  url: string;
}

export interface ChatTab extends ChatTarget {
  windowId: number;
  active: boolean;
}

export const PEERS = ["a", "b"] as const;
export const PEER_NAMES: Record<PeerId, string> = { a: "Host", b: "Guest" };
export type ChatSelection = Record<PeerId, number | null>;
export interface ChatReadiness {
  state: "ready" | "busy" | "draft" | "unavailable" | "unselected";
  label: string;
}
export interface ReadinessReport {
  selection: ChatSelection;
  chats: Record<PeerId, ChatReadiness>;
  relay?: RelayStatus;
}
export interface RelayStatus {
  enabled: boolean;
  paired: boolean;
  canSendLatest?: boolean;
  active: boolean;
  label: string;
  cap: number;
  forwards: number;
  /** The chat whose message is in flight: replying now, or being delivered to the other chat. */
  sender?: PeerId | null;
}
export const SITE_NAMES: Record<SiteId, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  grok: "Grok",
  gemini: "Gemini",
};
export const SITE_HOME: Record<SiteId, string> = {
  chatgpt: "https://chatgpt.com/",
  claude: "https://claude.ai/new",
  grok: "https://grok.com/",
  gemini: "https://gemini.google.com/app",
};
export const CHAT_URLS = [
  "https://chatgpt.com/*",
  "https://www.chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://claude.ai/*",
  "https://www.claude.ai/*",
  "https://claude.com/*",
  "https://www.claude.com/*",
  "https://grok.com/*",
  "https://www.grok.com/*",
  "https://gemini.google.com/*",
];

export function siteForHost(host: string): SiteId | null {
  if (["chatgpt.com", "www.chatgpt.com", "chat.openai.com"].includes(host)) {
    return "chatgpt";
  }
  if (["claude.ai", "www.claude.ai", "claude.com", "www.claude.com"].includes(host)) {
    return "claude";
  }
  if (["grok.com", "www.grok.com"].includes(host)) return "grok";
  if (host === "gemini.google.com") return "gemini";
  return null;
}

// Service settings, marketing and library pages are not chat destinations.
export function isChatUrl(url: string): boolean {
  const site = siteForUrl(url);
  if (!site) return false;
  const path = new URL(url).pathname.replace(/\/+$/, "") || "/";
  if (site === "chatgpt") return path === "/" || /^\/c\/[^/]+$/.test(path) ||
    /^\/g\/[^/]+(?:\/c\/[^/]+)?$/.test(path);
  if (site === "claude") return path === "/" || path === "/new" || /^\/chat\/[^/]+$/.test(path);
  if (site === "gemini") return /^(?:\/u\/\d+)?\/app(?:\/[\w-]+)?$/.test(path);
  return ["/", "/c", "/chat"].includes(path) || /^\/(?:c|chat)\/[^/]+$/.test(path);
}

export function siteForUrl(url: string): SiteId | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? siteForHost(parsed.hostname) : null;
  } catch {
    return null;
  }
}

export function otherPeer(peer: PeerId): PeerId {
  return peer === "a" ? "b" : "a";
}

export function chatLabel(peer: PeerId, target: ChatTarget): string {
  return `${PEER_NAMES[peer]} · ${SITE_NAMES[target.site]}`;
}

export function cleanChatTitle(title: string): string {
  return title.replace(/^(?:\[Transmute (?:AI [AB]|Host|Guest)\]\s*)+/, "");
}

export function conversationKey(target: ChatTarget): string | null {
  try {
    const path = new URL(target.url).pathname;
    const match = target.site === "chatgpt" ? path.match(/\/c\/([^/]+)/)
      : target.site === "gemini" ? path.match(/\/app\/([\w-]+)\/?$/)
      : target.site === "grok" ? path.match(/^\/(?:c|chat)\/([^/]+)/)
      : path.match(/^\/chat\/([^/]+)/);
    return match ? `${target.site}:${match[1]}` : null;
  } catch {
    return null;
  }
}

export function targetProblem(targets: Record<PeerId, ChatTarget>): string | null {
  for (const peer of PEERS) {
    const target = targets?.[peer];
    if (!target || !Number.isInteger(target.tabId) || target.tabId < 0 ||
        siteForUrl(target.url) !== target.site || !isChatUrl(target.url)) return "invalid-target";
  }
  if (targets.a.tabId === targets.b.tabId) return "same-tab";
  const a = conversationKey(targets.a);
  const b = conversationKey(targets.b);
  return a !== null && a === b ? "same-conversation" : null;
}
