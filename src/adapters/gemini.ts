import type { InspectResult, ReadResult } from "../machine/run.ts";
import {
  allMatches, clickSendButton, composerEmpty, composerText, firstMatch,
  pasteInto, messageText, pageError, pickComposer,
} from "./shared.ts";

const COMPOSER = ['rich-textarea .ql-editor[contenteditable="true"]', '[contenteditable="true"][aria-label="Enter a prompt for Gemini"]'];
const SEND = ['button[aria-label="Send message"]', 'button[aria-label="Send prompt"]', 'button.send-button:not([aria-label*="stop" i])'];
const STOP = ['button[aria-label^="Stop response" i]', 'button[aria-label^="Stop generating" i]', 'button[aria-label="Stop"]', 'button.stop-button'];
const ASSISTANT = ['model-response message-content:not(model-thoughts *)', 'model-response response-container .markdown-main-panel:not(model-thoughts *)'];
const BODY = ['.markdown-main-panel', '.markdown'];
const SIGN_IN = ['a[href^="https://accounts.google.com/ServiceLogin"]', 'a[href^="https://accounts.google.com/"][aria-label="Sign in"]'];

export function findComposer(doc: Document): HTMLElement | null {
  return pickComposer(doc, COMPOSER);
}

export function inspect(doc: Document): InspectResult {
  const composer = findComposer(doc);
  const generating = firstMatch(doc, STOP) !== null;
  const error = pageError(doc, ASSISTANT);
  const needsLogin = firstMatch(doc, SIGN_IN) !== null;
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
  if (!composer || !composerEmpty(composer)) return false;
  composer.focus();
  pasteInto(composer, text);
  return true;
}

export function composerContents(doc: Document): string {
  const composer = findComposer(doc);
  return composer ? composerText(composer) : "";
}

export function clickSend(doc: Document): boolean {
  return clickSendButton(doc, SEND, findComposer(doc));
}
