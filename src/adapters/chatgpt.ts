import type { InspectResult, ReadResult } from "../machine/run.ts";
import {
  allMatches,
  clickSendButton,
  composerEmpty,
  composerText,
  firstMatch,
  insertText,
  loggedOut,
  messageText,
  pageError,
  pickComposer,
} from "./shared.ts";

// Selectors pinned by test/fixtures/chatgpt-*.html
const COMPOSER = [
  'div#prompt-textarea[contenteditable="true"]',
  'div#prompt-textarea[contenteditable="plaintext-only"]',
  "div.ProseMirror#prompt-textarea",
  'form div.ProseMirror[contenteditable="true"]',
  'div.ProseMirror[contenteditable="true"]',
  '[data-testid="prompt-textarea"]',
  "#prompt-textarea",
];
const SEND = [
  'form[data-type="unified-composer"] button[data-testid="send-button"]',
  '[data-testid="send-button"]',
  '[data-testid="composer-send-button"]',
  "button[data-composer-submit]",
  "#composer-submit-button",
  'form[data-type="unified-composer"] button[aria-label^="Send" i]',
  'button[aria-label="Send prompt"]',
  'button[aria-label="Send message"]',
  // Live ChatGPT (2026-11-24, Work mode): a bare submit button labelled "Send"
  // in a form without data-type="unified-composer". Matches the MAIN-world profile.
  'form button[aria-label^="Send" i]',
];
const STOP = [
  '[data-testid="stop-button"]',
  '[data-testid="composer-stop-button"]',
  'button[aria-label="Stop streaming"]',
  'button[aria-label="Stop generating"]',
  'button[aria-label="Stop"]',
];
const ASSISTANT = [
  '[data-message-author-role="assistant"]',
  '[data-chatgpt-search-unit-key$=":assistant"]',
  '[data-markdown-text-style="assistant-message"]',
];
const LOGIN = [
  '[data-testid="login-button"]',
  'a[href^="/auth/login"]',
  'button[data-testid="login"]',
];

export function findComposer(doc: Document): HTMLElement | null {
  return pickComposer(doc, COMPOSER);
}

export function inspect(doc: Document): InspectResult {
  const composer = findComposer(doc);
  const error = pageError(doc, ASSISTANT);
  const generating = firstMatch(doc, STOP) !== null;
  if (!composer) {
    if (loggedOut(doc, LOGIN, composer)) {
      return { status: "logged-out", composerEmpty: true, pageError: error, generating };
    }
    return { status: "no-chat", composerEmpty: true, pageError: error, generating };
  }
  return {
    status: "ok",
    composerEmpty: composerEmpty(composer),
    generating,
    pageError: error,
  };
}

export function read(doc: Document): ReadResult {
  const base = inspect(doc);
  const nodes = allMatches(doc, ASSISTANT);
  const newest = nodes[nodes.length - 1];
  const text = messageText(newest, ['[data-markdown-text-style="assistant-message"]', ".markdown"]);
  const generating = Boolean(base.generating);
  return {
    status: base.status,
    text,
    assistantCount: nodes.length,
    generating,
    pageError: base.pageError,
  };
}

export function insert(doc: Document, text: string): boolean {
  const composer = findComposer(doc);
  if (!composer) return false;
  insertText(composer, text, { allowDomWrite: false });
  return true;
}

export function composerContents(doc: Document): string {
  const composer = findComposer(doc);
  return composer ? composerText(composer) : "";
}

export function clickSend(doc: Document): boolean {
  return clickSendButton(doc, SEND, findComposer(doc));
}

