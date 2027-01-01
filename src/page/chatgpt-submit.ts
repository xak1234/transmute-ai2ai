/** Runs in the page MAIN world. Do not import project modules. */

export type ChatgptSubmitResult = {
  ok: boolean;
  reason?: string;
  baselineCount: number;
  baselineText: string | null;
};

export function normalizeForCompare(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .trim();
}

export function textsMatch(got: string, want: string): boolean {
  const g = normalizeForCompare(got);
  const w = normalizeForCompare(want);
  if (g === w) return true;
  const collapse = (s: string) => s.replace(/\n{2,}/g, "\n");
  return collapse(g) === collapse(w);
}

type PageProfile = {
  composer: string[];
  send: string[];
  stop: string[];
  assistant: string[];
  body?: string[];
};

const CHATGPT_PROFILE: PageProfile = {
  composer: [
    'div#prompt-textarea[contenteditable="true"]',
    'div#prompt-textarea[contenteditable="plaintext-only"]',
    "div.ProseMirror#prompt-textarea",
    'form[data-type="unified-composer"] div.ProseMirror[contenteditable="true"]',
    'form[data-type="unified-composer"] [contenteditable="true"][role="textbox"]',
    'form div.ProseMirror[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    "#prompt-textarea",
  ],
  send: [
    'form[data-type="unified-composer"] button[data-testid="send-button"]',
    'button[data-testid="send-button"]',
    'button[data-testid="composer-send-button"]',
    "button[data-composer-submit]",
    "#composer-submit-button",
    'form[data-type="unified-composer"] button[aria-label^="Send" i]',
    'form button[aria-label="Send prompt"]',
    'form button[aria-label="Send message"]',
    'form button[aria-label^="Send" i]',
  ],
  stop: [
    '[data-testid="stop-button"]',
    '[data-testid="composer-stop-button"]',
    'button[aria-label="Stop streaming"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label="Stop"]',
  ],
  assistant: [
    '[data-message-author-role="assistant"]',
    '[data-chatgpt-search-unit-key$=":assistant"]',
    '[data-markdown-text-style="assistant-message"]',
  ],
  body: ['[data-markdown-text-style="assistant-message"]', ".markdown"],
};

const GEMINI_PROFILE: PageProfile = {
  composer: ['rich-textarea .ql-editor[contenteditable="true"]', '[contenteditable="true"][aria-label="Enter a prompt for Gemini"]'],
  send: ['button[aria-label="Send message"]', 'button[aria-label="Send prompt"]', 'button.send-button:not([aria-label*="stop" i])'],
  stop: ['button[aria-label^="Stop response" i]', 'button[aria-label^="Stop generating" i]', 'button[aria-label="Stop"]', 'button.stop-button'],
  assistant: ['model-response message-content:not(model-thoughts *)', 'model-response response-container .markdown-main-panel:not(model-thoughts *)'],
  body: ['.markdown-main-panel', '.markdown'],
};

const GROK_PROFILE: PageProfile = {
  composer: ['[contenteditable="true"][aria-label="Ask Grok anything"]', '.query-bar-editor[contenteditable="true"]', 'textarea[aria-label="Ask Grok anything"]', '.query-bar textarea[aria-autocomplete="list"]'],
  send: ['button[data-testid="chat-submit"]', 'button[type="submit"][aria-label="Submit"]'],
  stop: ['button[aria-label="Stop model response"]'],
  assistant: ['[data-testid="assistant-message"]'],
  body: [".response-content-markdown"],
};

const CLAUDE_PROFILE: PageProfile = {
  composer: [
    '[data-testid="chat-input"] [contenteditable="true"]',
    '[data-testid="chat-input"]',
    'fieldset div.ProseMirror[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"]',
    '[contenteditable="true"].ProseMirror',
    '[contenteditable="true"][aria-label*="message" i]',
    '[contenteditable="true"][data-placeholder]',
  ],
  send: [
    'button[aria-label="Send message"]',
    'button[aria-label="Send Message"]',
    'fieldset button[aria-label*="Send" i]',
    'button[aria-label="Send"]',
    "fieldset button[type='submit']",
  ],
  stop: [
    '[data-is-streaming="true"]',
    'button[aria-label="Stop response"]',
    'button[aria-label="Stop Response"]',
    'button[aria-label*="Stop generating" i]',
  ],
  assistant: [
    '[data-testid="assistant-message"]',
    ".font-claude-response",
  ],
  body: [".standard-markdown", ".font-claude-response"],
};

export function chatgptFillAndSend(text: string, submissionId = ""): Promise<ChatgptSubmitResult> {
  return fillAndSend(text, CHATGPT_PROFILE, submissionId);
}

export function claudeFillAndSend(text: string, submissionId = ""): Promise<ChatgptSubmitResult> {
  return fillAndSend(text, CLAUDE_PROFILE, submissionId);
}

export function geminiFillAndSend(text: string, submissionId = ""): Promise<ChatgptSubmitResult> {
  return fillAndSend(text, GEMINI_PROFILE, submissionId);
}

export function grokFillAndSend(text: string, submissionId = ""): Promise<ChatgptSubmitResult> {
  return fillAndSend(text, GROK_PROFILE, submissionId);
}

async function fillAndSend(
  text: string,
  profile: PageProfile,
  submissionId: string,
): Promise<ChatgptSubmitResult> {
  const cancelled = () => Boolean(submissionId && g.__transmuteCancelledSubmissions?.has(submissionId));
  const composerSelectors = profile.composer;
  const sendSelectors = profile.send;
  const stopSelectors = profile.stop;
  const assistantSelectors = profile.assistant;

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const displayed = (el: Element | null): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    let node: HTMLElement | null = el;
    while (node) {
      if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  };

  const hasBox = (el: HTMLElement): boolean => {
    const rects = el.getClientRects();
    return rects.length > 0 && (rects[0].width > 4 || rects[0].height > 4);
  };

  // A chat in another window can be laid out late, or not at all while minimized.
  // Prefer a real box, then any displayed editor, and a contenteditable over the hidden textarea.
  const findComposer = (): HTMLElement | null => {
    const found: HTMLElement[] = [];
    for (const selector of composerSelectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (!displayed(node)) continue;
        const el = node as HTMLElement;
        const inner = el.querySelector(
          '[contenteditable="true"], [contenteditable="plaintext-only"], textarea',
        );
        const target =
          el.isContentEditable || el.tagName === "TEXTAREA"
            ? el
            : inner && displayed(inner)
              ? (inner as HTMLElement)
              : null;
        if (target && !found.includes(target)) found.push(target);
      }
    }
    if (found.length === 0) return null;
    const boxed = found.filter(hasBox);
    const pool = boxed.length > 0 ? boxed : found;
    const editable = pool.filter(
      (el) => el.isContentEditable || el.classList.contains("ProseMirror"),
    );
    const ranked = editable.length > 0 ? editable : pool;
    return ranked.reduce((best, el) => {
      const a = el.getBoundingClientRect();
      const b = best.getBoundingClientRect();
      if (a.height === 0 && b.height === 0) return best;
      return a.top >= b.top ? el : best;
    });
  };

  const labelOf = (el: HTMLElement): string =>
    `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""} ${el.getAttribute("data-testid") || ""} ${el.id || ""}`;

  const isVoiceOrStop = (el: HTMLElement): boolean =>
    /voice|dictation|microphone|speech|composer-speech|stop generating|stop streaming|stop response/i.test(
      labelOf(el),
    );

  const enabled = (el: HTMLElement): boolean => {
    const button = el as HTMLButtonElement;
    if (button.disabled) return false;
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (el.hasAttribute("disabled")) return false;
    return displayed(el) && !isVoiceOrStop(el);
  };

  const findSend = (composer: HTMLElement | null): HTMLElement | null => {
    const roots: ParentNode[] = [];
    const form =
      composer?.closest("form") ??
      composer?.closest("fieldset") ??
      composer?.closest('[data-type="unified-composer"]');
    if (form) roots.push(form);
    roots.push(document);
    const candidates: HTMLElement[] = [];
    for (const root of roots) {
      for (const selector of sendSelectors) {
        for (const node of root.querySelectorAll(selector)) {
          const button = node as HTMLElement;
          if (enabled(button) && !candidates.includes(button)) candidates.push(button);
        }
      }
    }
    const boxed = candidates.filter(hasBox);
    const pool = boxed.length > 0 ? boxed : candidates;
    if (pool.length === 0) return null;
    return pool.reduce((best, el) =>
      el.getBoundingClientRect().top >= best.getBoundingClientRect().top ? el : best,
    );
  };

  const revealChat = (focus?: HTMLElement | null) => {
    const scrollSelectors = [
      'button[aria-label="Scroll to bottom"]',
      'button[aria-label*="scroll to bottom" i]',
      'button[aria-label*="jump to bottom" i]',
      'button[data-testid*="scroll-to-bottom" i]',
      'button[data-testid*="scroll-down" i]',
    ];
    for (const selector of scrollSelectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (!displayed(node)) continue;
        const label = labelOf(node as HTMLElement);
        if (/top/i.test(label) && !/bottom/i.test(label)) continue;
        (node as HTMLElement).click();
      }
    }
    const target = focus ?? findComposer();
    if (target) {
      try {
        target.scrollIntoView({ block: "center", inline: "nearest" });
      } catch {
        // The page can still scroll its overflow parents.
      }
      let node: HTMLElement | null = target;
      while (node) {
        if (node.scrollHeight > node.clientHeight + 8) node.scrollTop = node.scrollHeight;
        node = node.parentElement;
      }
    }
    const scrolling = document.scrollingElement;
    if (scrolling) scrolling.scrollTop = scrolling.scrollHeight;
  };

  const generating = (): boolean => {
    for (const selector of stopSelectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (displayed(node)) return true;
      }
    }
    return false;
  };

  const readAssistants = () => {
    const nodes: HTMLElement[] = [];
    for (const selector of assistantSelectors) {
      for (const node of document.querySelectorAll(selector)) {
        if (displayed(node) && !nodes.includes(node as HTMLElement)) {
          nodes.push(node as HTMLElement);
        }
      }
    }
    const messages = nodes
      .filter((node) => !nodes.some((parent) => parent !== node && parent.contains(node)))
      .sort((a, b) => a.compareDocumentPosition(b) & 2 ? 1 : -1);
    const newest = messages[messages.length - 1];
    const bodies: HTMLElement[] = [];
    for (const selector of profile.body ?? []) {
      if (newest?.matches(selector) && !bodies.includes(newest)) bodies.push(newest);
      for (const node of newest?.querySelectorAll(selector) ?? []) {
        if (displayed(node) && !bodies.includes(node)) bodies.push(node);
      }
    }
    const content = bodies.filter((node) => !bodies.some((parent) => parent !== node && parent.contains(node)))
      .sort((a, b) => a.compareDocumentPosition(b) & 2 ? 1 : -1);
    return {
      count: messages.length,
      text: (content.length ? content : newest ? [newest] : []).map((node) => node.innerText || node.textContent || "").join("\n\n").trim(),
    };
  };

  const placeholderOf = (el: HTMLElement): string => {
    const bits = [
      el.getAttribute("data-placeholder"),
      el.getAttribute("aria-placeholder"),
      el.getAttribute("placeholder"),
    ];
    const child = el.querySelector("[data-placeholder]");
    if (child) bits.push(child.getAttribute("data-placeholder"));
    return bits.find((value) => value && value.trim())?.trim() ?? "";
  };

  const composerText = (el: HTMLElement): string => {
    if (el instanceof HTMLTextAreaElement) return el.value;
    return el.innerText || el.textContent || "";
  };

  const isEmpty = (el: HTMLElement): boolean => {
    const raw = normalizeForCompare(composerText(el));
    if (raw === "") return true;
    const placeholder = placeholderOf(el);
    return Boolean(placeholder) && normalizeForCompare(placeholder) === raw;
  };

  const selectAll = (el: HTMLElement) => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.execCommand("selectAll", false);
  };

  const insertViaExec = (el: HTMLElement, value: string) => {
    selectAll(el);
    document.execCommand("delete", false);
    selectAll(el);
    document.execCommand("insertText", false, value);
  };

  const insertViaPaste = (el: HTMLElement, value: string) => {
    selectAll(el);
    const dt = new DataTransfer();
    dt.setData("text/plain", value);
    let event: ClipboardEvent;
    try {
      event = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: dt,
      });
    } catch {
      event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true });
    }
    try {
      Object.defineProperty(event, "clipboardData", { value: dt });
    } catch {
      // clipboardData may already be set
    }
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };

  const insertViaTextarea = (el: HTMLElement, value: string) => {
    if (!(el instanceof HTMLTextAreaElement)) return;
    const desc = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    if (desc?.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const landed = (el: HTMLElement, value: string) => textsMatch(composerText(el), value);

  const insert = async (el: HTMLElement, value: string): Promise<boolean> => {
    window.focus();
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.click();
    el.focus();

    if (el instanceof HTMLTextAreaElement) {
      insertViaTextarea(el, value);
      await sleep(0);
      return landed(el, value);
    }

    // Gemini's Quill editor can keep only the first line of insertText.
    // Paste once and allow the editor to reconcile before checking the draft.
    if (profile === GEMINI_PROFILE) {
      const handled = insertViaPaste(el, value);
      await sleep(200);
      if (handled || !isEmpty(el)) {
        for (let i = 0; i < 20; i++) {
          if (landed(el, value)) return true;
          if (cancelled()) return false;
          await sleep(50);
        }
        return false;
      }
    }
    insertViaExec(el, value);
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        composed: true,
        inputType: "insertText",
        data: value,
      }),
    );
    if (landed(el, value)) return true;

    if (profile === GEMINI_PROFILE) return false;
    insertViaPaste(el, value);
    insertViaTextarea(el, value);

    for (let i = 0; i < 25; i++) {
      if (landed(el, value)) return true;
      await sleep(40);
    }
    return landed(el, value);
  };

  const fail = (reason: string, baseline: { count: number; text: string }): ChatgptSubmitResult => ({
    ok: false,
    reason,
    baselineCount: baseline.count,
    baselineText: baseline.text || null,
  });

  const baseline = readAssistants();
  if (cancelled()) return fail("stopped", baseline);
  revealChat(null);
  let composer = findComposer();
  for (let i = 0; composer === null && i < 20; i++) {
    await sleep(50);
    if (cancelled()) return fail("stopped", baseline);
    revealChat(null);
    composer = findComposer();
  }
  if (!composer) return fail("no-chat", baseline);
  if (generating()) return fail("chat-busy", baseline);
  if (!isEmpty(composer)) return fail("composer-not-empty", baseline);
  if (normalizeForCompare(text) === "") return fail("empty-prompt", baseline);

  revealChat(composer);
  if (cancelled()) return fail("stopped", baseline);
  const inserted = await insert(composer, text);
  if (cancelled()) return fail("stopped", baseline);
  if (!inserted) return fail("insert-mismatch", baseline);

  for (let i = 0; i < 60; i++) {
    if (cancelled()) return fail("stopped", baseline);
    revealChat(composer);
    const current = findComposer();
    if (!current || !landed(current, text)) return fail("insert-mismatch", baseline);
    const send = findSend(current);
    if (send) {
      // Once a click has happened, its outcome is uncertain until the page
      // acknowledges it. Clicking again can submit the same reply twice.
      if (cancelled()) return fail("stopped", baseline);
      send.click();
      for (let j = 0; j < 100; j++) {
        await sleep(50);
        if (cancelled()) return fail("stopped", baseline);
        const after = findComposer();
        if (generating() || readAssistants().count > baseline.count || (after && isEmpty(after))) {
          return { ok: true, baselineCount: baseline.count, baselineText: baseline.text || null };
        }
      }
      return fail("send-unconfirmed", baseline);
    }
    await sleep(50);
  }
  return fail("send-disabled", baseline);
}

const g = globalThis as typeof globalThis & {
  __transmuteChatgptFillAndSend?: typeof chatgptFillAndSend;
  __transmuteClaudeFillAndSend?: typeof claudeFillAndSend;
  __transmuteGeminiFillAndSend?: typeof geminiFillAndSend;
  __transmuteGrokFillAndSend?: typeof grokFillAndSend;
  __transmuteCancelledSubmissions?: Set<string>;
};
g.__transmuteCancelledSubmissions ??= new Set();
g.__transmuteChatgptFillAndSend = chatgptFillAndSend;
g.__transmuteClaudeFillAndSend = claudeFillAndSend;
g.__transmuteGeminiFillAndSend = geminiFillAndSend;
g.__transmuteGrokFillAndSend = grokFillAndSend;
