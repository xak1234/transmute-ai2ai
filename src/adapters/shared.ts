const ERROR_RE =
  /rate limit|too many requests|you.?ve reached|network error|something went wrong|overloaded|usage limit/i;

export function visible(el: Element | null): el is HTMLElement {
  if (!el || el.nodeType !== 1) return false;
  let node: Element | null = el;
  while (node) {
    if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return false;
    const style = node.ownerDocument.defaultView?.getComputedStyle?.(node);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
    // DOM fixtures do not provide getComputedStyle.
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(node.getAttribute("style") ?? "")) return false;
    node = node.parentElement;
  }
  return true;
}

export function firstMatch(root: ParentNode, selectors: string[]): HTMLElement | null {
  for (const selector of selectors) {
    for (const found of root.querySelectorAll(selector)) {
      if (visible(found)) return found;
    }
  }
  return null;
}

export function allMatches(root: ParentNode, selectors: string[]): HTMLElement[] {
  const seen = new Set<Element>();
  const out: HTMLElement[] = [];
  for (const selector of selectors) {
    for (const node of root.querySelectorAll(selector)) {
      if (visible(node) && !seen.has(node)) {
        seen.add(node);
        out.push(node as HTMLElement);
      }
    }
  }
  return out
    .filter((node) => !out.some((parent) => parent !== node && parent.contains(node)))
    .sort((a, b) => a.compareDocumentPosition(b) & 2 ? 1 : -1);
}

export function messageText(node: HTMLElement | undefined, bodySelectors: string[]): string {
  if (!node) return "";
  const bodies = bodySelectors.some((selector) => node.matches(selector)) ? [node] : allMatches(node, bodySelectors);
  return (bodies.length ? bodies : [node]).map((body) => body.innerText ?? body.textContent ?? "").join("\n\n").trim();
}

export function normalizeComposerText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .trim();
}

export function composerText(el: HTMLElement): string {
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT") {
    return String((el as HTMLTextAreaElement).value ?? "").replace(/\r\n/g, "\n");
  }
  return (el.innerText ?? el.textContent ?? "").replace(/\r\n/g, "\n");
}

function placeholderOf(el: HTMLElement): string {
  const own = [
    el.getAttribute("data-placeholder"),
    el.getAttribute("aria-placeholder"),
    el.getAttribute("placeholder"),
  ];
  const child = el.querySelector("[data-placeholder]");
  if (child) own.push(child.getAttribute("data-placeholder"));
  return own.find((value) => value && value.trim())?.trim() ?? "";
}

export function composerEmpty(el: HTMLElement): boolean {
  const text = normalizeComposerText(composerText(el));
  if (text === "") return true;
  const placeholder = placeholderOf(el);
  return Boolean(placeholder) && text === placeholder;
}

function isContentEditable(el: HTMLElement): boolean {
  const value = el.getAttribute("contenteditable");
  return value === "true" || value === "plaintext-only" || value === "";
}

function unwrapComposer(el: HTMLElement): HTMLElement {
  if (isContentEditable(el) || el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    return el;
  }
  const inner = el.querySelector(
    '[contenteditable="true"], [contenteditable="plaintext-only"], textarea',
  );
  return inner ? (inner as HTMLElement) : el;
}

function hasLayoutBox(el: HTMLElement): boolean | null {
  if (typeof el.getClientRects !== "function") return null;
  const rects = el.getClientRects();
  if (!rects) return null;
  if (rects.length === 0) return false;
  return rects[0].width >= 8 && rects[0].height >= 8;
}

function isDisplayed(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  const win = el.ownerDocument.defaultView;
  const style = win?.getComputedStyle?.(el);
  if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  return true;
}

function composerRank(el: HTMLElement): number {
  if (isContentEditable(el) || el.classList?.contains("ProseMirror")) return 3;
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return 1;
  return 2;
}

function lowestOnPage(els: HTMLElement[]): HTMLElement {
  return els.reduce((best, el) => {
    const a = el.getBoundingClientRect?.();
    const b = best.getBoundingClientRect?.();
    if (!a || !b) return best;
    if (a.height === 0 && b.height === 0) return best;
    return a.top >= b.top ? el : best;
  });
}

export function pickComposer(root: ParentNode, selectors: string[]): HTMLElement | null {
  const found = allMatches(root, selectors).map(unwrapComposer).filter(isDisplayed);
  const unique: HTMLElement[] = [];
  for (const el of found) {
    if (!unique.includes(el)) unique.push(el);
  }
  const boxed = unique.filter((el) => hasLayoutBox(el) === true);
  const pool = boxed.length > 0 ? boxed : unique;
  if (pool.length === 0) return null;
  const bestRank = Math.max(...pool.map(composerRank));
  const ranked = pool.filter((el) => composerRank(el) === bestRank);
  return lowestOnPage(ranked);
}

function textLanded(el: HTMLElement, want: string): boolean {
  return normalizeComposerText(composerText(el)) === normalizeComposerText(want);
}

export function pasteInto(el: HTMLElement, text: string): void {
  const dt = new DataTransfer();
  dt.setData("text/plain", text);
  let event: ClipboardEvent;
  try {
    event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clipboardData: dt,
    });
  } catch {
    event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  }
  Object.defineProperty(event, "clipboardData", { value: dt });
  el.dispatchEvent(event);
}

function writeParagraphs(el: HTMLElement, text: string): void {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = text
    .split("\n")
    .map((line) => `<p>${escape(line) || "<br>"}</p>`)
    .join("");
  el.innerHTML = html;
  try {
    fire(
      el,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: text,
      }),
    );
  } catch {
    fire(el, new Event("input", { bubbles: true }));
  }
}

function fire(el: HTMLElement, event: Event): void {
  try {
    el.dispatchEvent(event);
  } catch {
    // Some test DOMs lack InputEvent / ClipboardEvent constructors.
  }
}

export function insertText(
  el: HTMLElement,
  text: string,
  opts: { allowDomWrite?: boolean } = {},
): void {
  try {
    fire(el, new MouseEvent("mousedown", { bubbles: true }));
    el.click();
    el.focus();
  } catch {
    // Focus is optional; paste / DOM write still run.
  }

  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT") {
    const box = el as HTMLTextAreaElement;
    const proto = Object.getPrototypeOf(box);
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc?.set) desc.set.call(box, text);
    else box.value = text;
    try {
      fire(el, new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    } catch {
      fire(el, new Event("input", { bubbles: true }));
    }
    fire(el, new Event("change", { bubbles: true }));
    return;
  }

  const doc = el.ownerDocument;
  try {
    const selection = doc.defaultView?.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(el);
    selection?.removeAllRanges();
    selection?.addRange(range);
    doc.execCommand("selectAll", false);
    doc.execCommand("insertText", false, text);
  } catch {
    // Fall through to paste / DOM write.
  }
  if (textLanded(el, text)) return;

  try {
    pasteInto(el, text);
  } catch {
    // Fall through.
  }
  if (textLanded(el, text)) return;

  try {
    fire(
      el,
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertFromPaste",
        data: text,
      }),
    );
    fire(el, new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  } catch {
    fire(el, new Event("input", { bubbles: true }));
  }
  if (textLanded(el, text)) return;

  if (opts.allowDomWrite === false) return;
  writeParagraphs(el, text);
}

const SCROLL_TO_END = [
  'button[aria-label="Scroll to bottom"]',
  'button[aria-label*="scroll to bottom" i]',
  'button[aria-label*="jump to bottom" i]',
  'button[data-testid*="scroll-to-bottom" i]',
  'button[data-testid*="scroll-down" i]',
].join(",");

export function revealChatEnd(doc: Document): void {
  for (const node of doc.querySelectorAll(SCROLL_TO_END)) {
    const button = node as HTMLElement;
    const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("data-testid") || ""}`;
    if (/top/i.test(label) && !/bottom/i.test(label)) continue;
    try {
      button.click();
    } catch {
      // The down-arrow control is optional.
    }
  }
  const assistants = doc.querySelectorAll(
    '[data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"], [data-markdown-text-style="assistant-message"], [data-testid="assistant-message"], .font-claude-response',
  );
  const anchor =
    (assistants[assistants.length - 1] as HTMLElement | undefined) ??
    (doc.querySelector(
      'form[data-type="unified-composer"], [data-testid="chat-input"], div.ProseMirror, #prompt-textarea, textarea[aria-label="Ask Grok anything"]',
    ) as HTMLElement | null);
  if (anchor) {
    try {
      anchor.scrollIntoView({ block: "end", inline: "nearest" });
    } catch {
      // linkedom and some pages have no scrollIntoView.
    }
    let node: HTMLElement | null = anchor;
    while (node) {
      try {
        if (node.scrollHeight > node.clientHeight + 8) node.scrollTop = node.scrollHeight;
      } catch {
        // Ignore nodes that refuse scrollTop.
      }
      node = node.parentElement;
    }
  }
  const scrolling = doc.scrollingElement;
  if (scrolling) scrolling.scrollTop = scrolling.scrollHeight;
}

export function buttonEnabled(el: HTMLElement): boolean {
  const button = el as HTMLButtonElement;
  if (button.disabled) return false;
  if (el.getAttribute("aria-disabled") === "true") return false;
  if (el.hasAttribute("disabled")) return false;
  return true;
}

export function clickSendButton(
  doc: Document,
  sendSelectors: string[],
  composer: HTMLElement | null,
): boolean {
  const roots: ParentNode[] = [];
  const nearby = composer?.closest("form") ?? composer?.closest("fieldset");
  if (nearby) roots.push(nearby);
  roots.push(doc);
  for (const root of roots) {
    for (const selector of sendSelectors) {
      for (const node of root.querySelectorAll(selector)) {
        if (!visible(node) || !buttonEnabled(node as HTMLElement)) continue;
        const button = node as HTMLElement;
        const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""} ${button.getAttribute("data-testid") || ""}`;
        if (/voice|dictation|microphone|speech|stop generating|stop streaming|scroll to bottom/i.test(label)) {
          continue;
        }
        try {
          button.scrollIntoView({ block: "center", inline: "nearest" });
        } catch {
          // Still click when the page cannot scroll the button into view.
        }
        button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        button.click();
        return true;
      }
    }
  }
  return false;
}

export function pageError(doc: Document, assistantSelectors: string[]): string | null {
  const assistants = allMatches(doc, assistantSelectors);
  const alerts = allMatches(doc, ['[role="alert"]', "[data-testid='toast']"]);
  for (const alert of alerts) {
    if (assistants.some((a) => a.contains(alert))) continue;
    const text = (alert.innerText ?? alert.textContent ?? "").trim();
    if (text && ERROR_RE.test(text)) return text;
  }
  return null;
}

export function loggedOut(doc: Document, loginSelectors: string[], composer: HTMLElement | null): boolean {
  if (composer) return false;
  return firstMatch(doc, loginSelectors) !== null;
}
