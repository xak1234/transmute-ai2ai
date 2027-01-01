import type { InspectResult, ReadResult } from "../machine/run.ts";
import {
  allMatches, clickSendButton, composerEmpty, composerText, firstMatch,
  insertText, messageText, pageError, pickComposer,
} from "./shared.ts";

// The signed-in ProseMirror editor and Submit were inspected in the live Grok
// chats on 2026-10-18; retain the anonymous textarea as a fallback.
const COMPOSER = ['[contenteditable="true"][aria-label="Ask Grok anything"]', '.query-bar-editor[contenteditable="true"]', 'textarea[aria-label="Ask Grok anything"]', '.query-bar textarea[aria-autocomplete="list"]'];
const SEND = ['button[data-testid="chat-submit"]', 'button[type="submit"][aria-label="Submit"]'];
const STOP = ['button[aria-label="Stop model response"]'];
const ASSISTANT = ['[data-testid="assistant-message"]'];
const BODY = [".response-content-markdown"];
const SIGN_IN = ['a[href^="/sign-in"]', 'a[href^="/sign-up"]'];
const ACCOUNT = ['a[href*="accounts.x.ai"]'];

export function findComposer(doc: Document): HTMLElement | null {
  return pickComposer(doc, COMPOSER);
}

export function inspect(doc: Document): InspectResult {
  const composer = findComposer(doc);
  const generating = firstMatch(doc, STOP) !== null;
  const error = pageError(doc, ASSISTANT);
  const authDialog = firstMatch(doc, ['[role="dialog"]']);
  // The signed-out landing page keeps a composer beside its /sign-in links.
  // Signed-in pages can link to accounts.x.ai for account settings, so that
  // link only means signed out when no composer is available.
  const needsLogin = firstMatch(doc, SIGN_IN) !== null ||
    (!composer && (firstMatch(doc, ACCOUNT) !== null || /sign (?:in|up)/i.test(authDialog?.textContent ?? "")));
  return {
    status: needsLogin ? "logged-out" : composer ? "ok" : "no-chat",
    composerEmpty: !composer || composerEmpty(composer),
    generating,
    pageError: error,
  };
}

export function read(doc: Document): ReadResult {
  const base = inspect(doc);
  const nodes = allMatches(doc, ASSISTANT);
  return {
    status: base.status,
    text: messageText(nodes[nodes.length - 1], BODY),
    assistantCount: nodes.length,
    generating: Boolean(base.generating),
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
