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

// Selectors pinned by test/fixtures/claude-*.html
const COMPOSER = [
  '[data-testid="chat-input"] [contenteditable="true"]',
  '[data-testid="chat-input"]',
  "fieldset div.ProseMirror[contenteditable=\"true\"]",
  'div.ProseMirror[contenteditable="true"]',
  '[contenteditable="true"][aria-label*="Write" i]',
  '[contenteditable="true"][aria-label*="message" i]',
];
const SEND = [
  'button[aria-label="Send message"]',
  'button[aria-label="Send Message"]',
  'button[aria-label*="Send" i]',
  "fieldset button[type='submit']",
];
const STOP = [
  '[data-is-streaming="true"]',
  'button[aria-label="Stop response"]',
  'button[aria-label="Stop Response"]',
  'button[aria-label*="Stop generating" i]',
];
const ASSISTANT = [
  '[data-testid="assistant-message"]',
  ".font-claude-response",
];
const LOGIN = [
  'a[href*="login"]',
  'button[data-testid="login"]',
  'a[href*="sign-in"]',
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
  // Claude includes a screen-reader heading and an action bar in the turn.
  // Never use that wrapper as a reply while its markdown is still loading.
  const body = [".standard-markdown", ".font-claude-response"];
  const text = newest && newest.querySelector(".sr-only, .cds-message-actions-outset") && !firstMatch(newest, body)
    ? "" : messageText(newest, body);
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
  insertText(composer, text);
  return true;
}

export function composerContents(doc: Document): string {
  const composer = findComposer(doc);
  return composer ? composerText(composer) : "";
}

export function clickSend(doc: Document): boolean {
  return clickSendButton(doc, SEND, findComposer(doc));
}

