import { CHAT_URLS } from "../chats.ts";

// This function is copied into the selected tab and must be self-contained.
function inspectChatDom() {
  const selectors = [
    '[data-message-author-role="assistant"]',
    '[data-chatgpt-search-unit-key$=":assistant"]',
    '[data-markdown-text-style="assistant-message"]',
    '[data-testid="assistant-message"]',
    ".font-claude-response",
    '[data-message-author-role="user"]',
    '[data-turn="assistant"]',
    '[data-turn="user"]',
    'article[data-testid^="conversation-turn-"]',
  ];
  const visible = (element: Element): boolean => {
    let node: Element | null = element;
    while (node) {
      const style = getComputedStyle(node);
      if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true" ||
          style.display === "none" || style.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  };
  const sample = (element: Element) => ({
    tag: element.tagName,
    visible: visible(element),
    role: element.getAttribute("data-message-author-role") ?? element.getAttribute("data-turn"),
    text: ((element as HTMLElement).innerText ?? element.textContent ?? "").slice(-1800),
    html: element.outerHTML.slice(0, 1600),
  });
  const composer = document.querySelectorAll('#prompt-textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [data-testid="chat-input"], textarea');
  const controls = document.querySelectorAll('button[aria-label*="stop" i], button[data-testid*="stop" i], [data-is-streaming="true"]');
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    identity: document.getElementById("transmute-chat-identity")?.dataset.transmutePeer ?? null,
    markers: [...new Set(document.body.innerText.match(/TRANSMUTE-TEST-\d+/g) ?? [])],
    selectors: selectors.map((selector) => {
      const nodes = [...document.querySelectorAll(selector)];
      return { selector, count: nodes.length, latest: nodes.slice(-2).map(sample) };
    }),
    composers: [...composer].slice(-3).map(sample),
    generationControls: [...controls].slice(-5).map(sample),
  };
}

const output = document.querySelector("#output") as HTMLPreElement;
const status = document.querySelector("#status") as HTMLParagraphElement;
const refresh = document.querySelector("#refresh") as HTMLButtonElement;
const download = document.querySelector("#download") as HTMLButtonElement;
let report: unknown;

function saveReport(): void {
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `Transmute-Diagnostics-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function capture(): Promise<void> {
  refresh.disabled = true;
  download.disabled = true;
  status.textContent = "Reading the current run and chat pages…";
  try {
    const stored = await chrome.storage.session.get(["run", "selection"]);
    const tabs = await chrome.tabs.query({ url: CHAT_URLS });
    const chats = await Promise.all(tabs.map(async (tab) => {
      const info = { tabId: tab.id, windowId: tab.windowId, title: tab.title, url: tab.url, active: tab.active };
      if (typeof tab.id !== "number") return info;
      try {
        const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: inspectChatDom });
        return { ...info, dom: result?.result };
      } catch (error) {
        return { ...info, error: error instanceof Error ? error.message : String(error) };
      }
    }));
    report = {
      capturedAt: new Date().toISOString(),
      version: chrome.runtime.getManifest().version,
      extensionId: chrome.runtime.id,
      stored,
      chats,
    };
    output.textContent = JSON.stringify(report, null, 2);
    status.textContent = "Captured. This page does not send chat messages. The report includes message text for debugging.";
    download.disabled = false;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally { refresh.disabled = false; }
}

refresh.addEventListener("click", () => { void capture().catch(() => {}); });
download.addEventListener("click", saveReport);
void capture().catch(() => {});
