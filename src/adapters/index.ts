import { siteForHost } from "../chats.ts";
export { siteForHost } from "../chats.ts";
import type { InspectResult, ReadResult, SiteId } from "../machine/run.ts";
import * as chatgpt from "./chatgpt.ts";
import * as claude from "./claude.ts";
import * as gemini from "./gemini.ts";
import * as grok from "./grok.ts";

export interface SiteAdapter {
  findComposer(doc: Document): HTMLElement | null;
  inspect(doc: Document): InspectResult;
  read(doc: Document): ReadResult;
  insert(doc: Document, text: string): boolean;
  composerContents(doc: Document): string;
  clickSend(doc: Document): boolean;
}

const adapters: Record<SiteId, SiteAdapter> = { chatgpt, claude, grok, gemini };

export function adapterForHost(host: string): SiteAdapter | null {
  const site = siteForHost(host);
  return site ? adapters[site] : null;
}
