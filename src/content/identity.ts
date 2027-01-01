import { PEER_NAMES, SITE_NAMES, cleanChatTitle, isChatUrl, otherPeer, type ChatReadiness, type PeerId, type SiteId, type RelayStatus } from "../chats.ts";

const HOST_ID = "transmute-chat-identity";
const POSITION_KEY = "badgeTop";
const EDGE = 8;
const PEER_COLORS: Record<PeerId, { color: string; glow: string }> = {
  a: { color: "#7cb8ff", glow: "#7cb8ff88" },
  b: { color: "#ffd280", glow: "#ffd28088" },
};
let peer: PeerId | null = null;
let titleObserver: MutationObserver | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
let otherReadiness: ChatReadiness = { state: "unselected", label: "Not selected" };
let readinessTimer: ReturnType<typeof setInterval> | undefined;
let locked = false;
let choosing = false;
let relay: RelayStatus | undefined;
let relayChanging = false;
let savedTop: number | null = null;
let onResize: (() => void) | null = null;

export function updateRelayStatus(next: RelayStatus | undefined): void {
  relay = next;
  const shadow = document.getElementById(HOST_ID)?.shadowRoot;
  if (!shadow) return;
  const section = shadow.querySelector(".relay-section") as HTMLElement;
  section.hidden = !peer;
  shadow.querySelector(".relay-status")!.textContent = relay?.label ?? "Connecting the relay…";
  (shadow.querySelector(".relay-status") as HTMLElement).title = relay?.label ?? "";
  const toggle = shadow.querySelector(".relay-toggle") as HTMLButtonElement;
  toggle.textContent = relay?.enabled ? "Pause relay" : "Resume relay";
  toggle.disabled = !peer || !relay?.paired || relayChanging;
  const latest = shadow.querySelector(".relay-latest") as HTMLButtonElement;
  latest.disabled = !peer || !relay?.paired || !relay.canSendLatest || !relay.enabled || relay.active || locked || relayChanging || otherReadiness.state !== "ready";
  // The chat whose message is in flight pulses on both pages.
  const sender = relay?.active && relay.sender ? relay.sender : null;
  for (const button of shadow.querySelectorAll<HTMLButtonElement>("button[data-peer]")) {
    const sending = sender === button.dataset.peer;
    button.classList.toggle("sending", sending);
    button.title = sending ? `${PEER_NAMES[button.dataset.peer as PeerId]} is sending` : "";
  }
}

export function setIdentityLocked(next: boolean): void {
  locked = next;
  const shadow = document.getElementById(HOST_ID)?.shadowRoot;
  for (const button of shadow?.querySelectorAll<HTMLButtonElement>("button[data-peer]") ?? []) {
    button.disabled = locked || choosing || button.dataset.peer === peer;
    button.setAttribute("aria-pressed", String(button.dataset.peer === peer));
  }
  updateRelayStatus(relay);
}

export function updateOtherReadiness(readiness: ChatReadiness): void {
  otherReadiness = readiness;
  const badge = document.getElementById(HOST_ID)?.shadowRoot;
  const status = badge?.querySelector(".ready") as HTMLElement | null;
  if (!status || !peer) return;
  status.dataset.state = readiness.state;
  status.querySelector(".ready-text")!.textContent = `${PEER_NAMES[otherPeer(peer)]}: ${readiness.label}`;
  updateRelayStatus(relay);
}

function updateTitle(): void {
  const title = cleanChatTitle(document.title);
  const next = peer ? `[Transmute ${PEER_NAMES[peer]}] ${title}`.trim() : title;
  if (document.title !== next) document.title = next;
}

/** Place the bar at `top` px, kept inside the viewport; null means the default bottom position. */
function placeBar(host: HTMLElement, top: number | null): void {
  if (top === null) {
    host.style.top = "auto";
    host.style.bottom = "12px";
    return;
  }
  const height = host.getBoundingClientRect().height || 40;
  const clamped = Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE));
  host.style.bottom = "auto";
  host.style.top = `${clamped}px`;
}

function enableVerticalDrag(host: HTMLElement, bar: HTMLElement): void {
  let offset = 0;
  let dragging = false;
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    dragging = true;
    offset = event.clientY - host.getBoundingClientRect().top;
    bar.setPointerCapture(event.pointerId);
    bar.classList.add("dragging");
    event.preventDefault();
  });
  bar.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    placeBar(host, event.clientY - offset);
  });
  const finish = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove("dragging");
    if (bar.hasPointerCapture(event.pointerId)) bar.releasePointerCapture(event.pointerId);
    savedTop = host.getBoundingClientRect().top;
    try { void chrome.storage.local.set({ [POSITION_KEY]: savedTop }).catch(() => {}); } catch { /* Extension reloaded. */ }
  };
  bar.addEventListener("pointerup", finish);
  bar.addEventListener("pointercancel", finish);
  // Double-click the grip to return the bar to the bottom of the page.
  bar.querySelector(".grip")!.addEventListener("dblclick", () => {
    savedTop = null;
    placeBar(host, null);
    try { void chrome.storage.local.remove(POSITION_KEY).catch(() => {}); } catch { /* Extension reloaded. */ }
  });
  if (onResize) window.removeEventListener("resize", onResize);
  onResize = () => { if (savedTop !== null) placeBar(host, savedTop); };
  window.addEventListener("resize", onResize);
  try {
    void chrome.storage.local.get(POSITION_KEY).then((stored) => {
      const top = stored[POSITION_KEY];
      if (typeof top === "number" && Number.isFinite(top)) {
        savedTop = top;
        placeBar(host, top);
      }
    }).catch(() => {});
  } catch { /* Extension reloaded. */ }
}

export function setChatIdentity(nextPeer: PeerId | null, site: SiteId, flash = false): void {
  if (nextPeer !== peer) otherReadiness = { state: "unavailable", label: "Checking…" };
  peer = nextPeer;
  if (!peer) {
    titleObserver?.disconnect();
    titleObserver = null;
    clearTimeout(flashTimer);
    clearInterval(readinessTimer);
    readinessTimer = undefined;
    updateTitle();
  }
  if (!isChatUrl(location.href)) {
    document.getElementById(HOST_ID)?.remove();
    return;
  }

  let host = document.getElementById(HOST_ID);
  // A page can keep the previous extension's shadow DOM across a reload.
  // Rebuild that badge before the new controls or listeners access it.
  const version = chrome.runtime.getManifest().version;
  if (host && (host.dataset.transmuteVersion !== version || !host.shadowRoot?.querySelector(".badge.bar .relay-section"))) {
    host.remove();
    host = null;
  }
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.dataset.transmuteVersion = version;
    // Only the bar itself receives clicks; the surrounding page is free.
    host.style.cssText = "all:initial;position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;max-width:calc(100vw - 16px)";
    host.style.setProperty("--host-color", PEER_COLORS.a.color);
    host.style.setProperty("--host-glow", PEER_COLORS.a.glow);
    host.style.setProperty("--guest-color", PEER_COLORS.b.color);
    host.style.setProperty("--guest-glow", PEER_COLORS.b.glow);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>
      :host { color-scheme: dark; }
      .badge { box-sizing:border-box; display:flex; flex-wrap:nowrap; align-items:center; gap:8px; pointer-events:auto;
        max-width:calc(100vw - 16px); padding:5px 10px 5px 6px; border:2px solid var(--peer-color); border-radius:10px;
        background:#111827; color:#f8fafc; box-shadow:0 4px 18px #0007; white-space:nowrap;
        font:12px/1.2 system-ui,sans-serif; cursor:ns-resize; user-select:none; touch-action:none; }
      .badge.dragging { box-shadow:0 8px 28px #000a; }
      .grip { color:#64748b; font-size:14px; letter-spacing:-2px; padding:0 2px; }
      .badge:hover .grip, .badge.dragging .grip { color:#cbd5e1; }
      .sep { width:1px; align-self:stretch; background:#334155; flex:none; }
      strong { font-size:13px; color:var(--peer-color); }
      strong:empty { display:none; }
      small { color:#94a3b8; font-size:10px; letter-spacing:.06em; }
      .ready { display:flex; align-items:center; gap:5px; color:#cbd5e1; font-size:11px; }
      .ready[hidden] { display:none; }
      .led { width:8px; height:8px; border-radius:50%; background:#6b7280; flex:none; }
      .ready[data-state="ready"] .led { background:#39e879; box-shadow:0 0 7px #39e87988; }
      .ready[data-state="busy"] .led, .ready[data-state="draft"] .led { background:#ffbd4a; }
      .roles { display:flex; gap:4px; flex:none; }
      button { font:11px/1.2 system-ui,sans-serif; padding:4px 8px; border:1px solid #64748b; border-radius:6px; background:#1e293b; color:#f8fafc; cursor:pointer; flex:none; }
      button:disabled { cursor:default; opacity:.55; }
      button[data-peer] { --c:var(--host-color); --g:var(--host-glow); font-weight:600; padding:4px 11px;
        border:2px solid color-mix(in srgb, var(--c) 45%, transparent); background:transparent;
        color:color-mix(in srgb, var(--c) 70%, #94a3b8); }
      button[data-peer="b"] { --c:var(--guest-color); --g:var(--guest-glow); }
      button[data-peer]:not(:disabled):hover { border-color:var(--c); color:var(--c); }
      button[data-peer][aria-pressed="true"] { opacity:1; border-color:var(--c); background:var(--c); color:#0b1220;
        font-weight:800; box-shadow:0 0 10px var(--g); }
      button[data-peer][aria-pressed="false"]:disabled { opacity:.45; }
      button[data-peer].sending, button[data-peer][aria-pressed="false"].sending:disabled { opacity:1; border-color:var(--c); animation:sending 1s ease-in-out infinite; }
      button[data-peer][aria-pressed="false"].sending { color:var(--c); background:color-mix(in srgb, var(--c) 22%, transparent); }
      @keyframes sending {
        0%, 100% { box-shadow:0 0 0 0 var(--g); filter:brightness(1); }
        50% { box-shadow:0 0 0 6px var(--g), 0 0 16px var(--c); filter:brightness(1.35); }
      }
      .relay-latest { background:#5b4dff; border-color:#5b4dff; font-weight:600; }
      .selection-error { font-size:11px; color:#fda4af; overflow:hidden; text-overflow:ellipsis; max-width:260px; }
      .selection-error:empty { display:none; }
      .relay-section { display:flex; align-items:center; gap:8px; min-width:0; }
      .relay-section[hidden] { display:none; }
      .relay-status { color:#a7f3d0; font-size:11px; overflow:hidden; text-overflow:ellipsis; min-width:60px; max-width:320px; }
      .relay-controls { display:flex; gap:4px; flex:none; }
      .flash { animation:identify .5s ease-in-out 4; }
      @keyframes identify { 50% { transform:scale(1.06); box-shadow:0 0 0 7px var(--peer-glow); } }
      @media (prefers-reduced-motion:reduce) {
        .flash { animation:none; outline:4px solid var(--peer-color); }
        button[data-peer].sending { animation:none; outline:3px solid var(--c); outline-offset:2px; }
      }
    </style><aside class="badge bar" aria-label="Transmute chat controls" title="Drag up or down to move · double-click ⠿ to reset">
      <span class="grip" aria-hidden="true">⠿</span>
      <small>TRANSMUTE</small><span class="service"></span>
      <span class="sep"></span>
      <strong></strong>
      <span class="roles"><button type="button" data-peer="a" aria-label="Use this chat as Host">Host</button><button type="button" data-peer="b" aria-label="Use this chat as Guest">Guest</button></span>
      <span class="ready"><i class="led" aria-hidden="true"></i><span class="ready-text"></span></span>
      <span class="relay-section"><span class="sep"></span><span class="relay-status" role="status"></span><span class="relay-controls"><button type="button" class="relay-toggle">Pause relay</button><button type="button" class="relay-latest" aria-label="Start: send the Host's latest reply to the Guest" title="Send the Host's latest reply (its introduction) to the Guest and start relaying">Start</button></span></span>
      <span class="selection-error" role="status"></span></aside>`;
    for (const button of shadow.querySelectorAll<HTMLButtonElement>("button[data-peer]")) {
      button.addEventListener("click", () => {
        choosing = true;
        setIdentityLocked(locked);
        const status = shadow.querySelector(".selection-error")!;
        status.textContent = "";
        void chrome.runtime.sendMessage({ type: "select-this-chat", peer: button.dataset.peer })
          .then((result: { ok?: boolean; reason?: string }) => {
            if (!result?.ok) status.textContent = result?.reason === "run-active" ? "Stop the relay before changing roles." : "Unable to choose this chat.";
          })
          .catch(() => { status.textContent = "Reload Transmute and refresh this chat."; })
          .finally(() => { choosing = false; setIdentityLocked(locked); });
      });
    }
    for (const button of shadow.querySelectorAll<HTMLButtonElement>(".relay-toggle,.relay-latest")) {
      button.addEventListener("click", () => {
        relayChanging = true;
        updateRelayStatus(relay);
        const status = shadow.querySelector(".selection-error")!;
        status.textContent = "";
        const message = button.classList.contains("relay-toggle")
          ? { type: "set-relay-enabled", enabled: !relay?.enabled }
          : { type: "relay-latest" };
        void chrome.runtime.sendMessage(message).then((result: { ok?: boolean; queued?: boolean; reason?: string }) => {
          if (result?.ok === false || result?.queued === false) status.textContent = result.reason === "run-active" ? "The relay is already running." : "Wait for both chats to be ready.";
        }).catch(() => { status.textContent = "Reload Transmute and refresh this chat."; })
          .finally(() => { relayChanging = false; updateRelayStatus(relay); });
      });
    }
    document.documentElement.append(host);
    enableVerticalDrag(host, shadow.querySelector(".badge") as HTMLElement);
  }
  if (peer) host.dataset.transmutePeer = peer;
  else delete host.dataset.transmutePeer;
  host.style.setProperty("--peer-color", peer ? PEER_COLORS[peer].color : "#94a3b8");
  host.style.setProperty("--peer-glow", peer ? PEER_COLORS[peer].glow : "#94a3b855");
  const badge = host.shadowRoot!.querySelector(".badge") as HTMLElement;
  // The highlighted role button names the role; prompt only when none is chosen.
  badge.querySelector("strong")!.textContent = peer ? "" : "Choose role";
  badge.querySelector(".service")!.textContent = SITE_NAMES[site];
  badge.querySelector("small")!.textContent = `TRANSMUTE v${chrome.runtime.getManifest().version}`;
  (badge.querySelector(".ready") as HTMLElement).hidden = !peer;
  setIdentityLocked(locked);
  updateOtherReadiness(otherReadiness);
  if (flash) {
    clearTimeout(flashTimer);
    badge.classList.remove("flash");
    void badge.offsetWidth;
    badge.classList.add("flash");
    flashTimer = setTimeout(() => badge.classList.remove("flash"), 2200);
  }
  updateTitle();
  if (peer && readinessTimer === undefined) {
    readinessTimer = setInterval(() => {
      void chrome.runtime.sendMessage({ type: "get-readiness" }).catch(() => {});
    }, 2000);
  }
  if (peer && !titleObserver && document.head) {
    titleObserver = new MutationObserver(updateTitle);
    titleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
}

export function showRelayNotice(text: string): void {
  const status = document.getElementById(HOST_ID)?.shadowRoot?.querySelector(".selection-error");
  if (status) status.textContent = text;
}

export function disposeIdentity(): void {
  titleObserver?.disconnect();
  clearTimeout(flashTimer);
  clearInterval(readinessTimer);
  if (onResize) window.removeEventListener("resize", onResize);
  onResize = null;
  document.getElementById(HOST_ID)?.remove();
  peer = null;
  updateTitle();
}
