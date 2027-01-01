import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { SCHEDULE_TIP } from "../src/machine/schedule.ts";

async function until(condition, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(100);
  }
  throw new Error("Timed out waiting for extension state");
}

// Exercise the real unpacked extension in a clean browser profile. All chat
// requests are fulfilled with fixtures; no account or real AI service is used.
const SERVICE = { chatgpt: "ChatGPT", claude: "Claude", grok: "Grok", gemini: "Gemini" };
const header = (from, to) => `New message (${SERVICE[from]}) to (${SERVICE[to]}):\n`;
// The first forward into each conversation also explains how to schedule a follow-up.
const tip = `\n${SCHEDULE_TIP}`;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const profile = mkdtempSync(join(tmpdir(), "transmute-browser-"));
const chrome = process.env.TRANSMUTE_CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
let context;

function fixture(site, name, mode = "reply") {
  const grok = site === "grok";
  const grokEditor = grok && mode === "editor";
  return `<!doctype html><html><head><title>${name}</title></head><body>
    ${mode === "old-badge" ? '<div id="transmute-chat-identity"><template shadowrootmode="open"><aside class="badge"><strong>Host</strong><span class="detail"><small>TRANSMUTE</small><span class="service">ChatGPT</span><span class="ready"><span class="ready-text"></span></span></span></aside></template></div>' : ""}
    <main id="messages"></main>
    <form class="query-bar">${site === "gemini" ? '<rich-textarea><div id="prompt-textarea" class="ql-editor" contenteditable="true"><p><br></p></div></rich-textarea>' : grok && !grokEditor ? '<textarea id="prompt-textarea" aria-label="Ask Grok anything" aria-autocomplete="list"></textarea>' : `<div id="prompt-textarea" class="ProseMirror ${grokEditor ? "query-bar-editor tiptap" : ""}" role="${grokEditor ? "combobox" : "textbox"}" ${grokEditor ? 'aria-label="Ask Grok anything"' : ""} contenteditable="true"><p><br></p></div>`}
    <button type="submit" data-testid="${grok ? "chat-submit" : "send-button"}" aria-label="${grok ? "Submit" : "Send message"}" ${mode === "disabled" ? "disabled" : ""} ${grok ? 'aria-disabled="true"' : ""}>Send</button>
    <button type="button" data-testid="stop-button" aria-label="${grok ? "Stop model response" : site === "chatgpt" ? "Stop" : "Stop response"}" hidden>Stop</button></form>
    <script>
      const site = ${JSON.stringify(site)}, name = ${JSON.stringify(name)}, mode = ${JSON.stringify(mode)}, grokEditor = ${grokEditor};
      const composer = document.querySelector('#prompt-textarea');
      const send = document.querySelector('[data-testid="send-button"],[data-testid="chat-submit"]');
      const stop = document.querySelector('[data-testid="stop-button"]');
      let query = '';
      composer.addEventListener('input', () => {
        if (site === 'grok') { query = grokEditor ? composer.innerText : composer.value; send.setAttribute('aria-disabled', String(!query.trim())); }
      });
      window.fixture = { clicks: 0, submissions: [] };
      if (site === 'gemini' && mode.startsWith('paste')) {
        composer.addEventListener('paste', event => {
          event.preventDefault();
          const value = event.clipboardData.getData('text/plain');
          setTimeout(() => { composer.innerText = mode === 'paste-partial' ? value.split('\\n')[0] : value; }, 75);
        });
      }
      composer.addEventListener('keydown', (event) => {
        if(event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send.click(); }
      });
      send.addEventListener('click', (event) => {
        event.preventDefault();
        window.fixture.clicks++;
        if (mode === 'unconfirmed') return;
        window.fixture.submissions.push(site === 'grok' ? query.trim() : composer.innerText.trim());
        if (site === 'grok' && !grokEditor) { composer.value = ''; composer.dispatchEvent(new Event('input', {bubbles:true})); }
        else composer.innerHTML = '<p><br></p>';
        stop.hidden = false;
        const reply = document.createElement(site === 'gemini' ? 'model-response' : 'div');
        if (site === 'chatgpt' && mode === 'work') reply.dataset.chatgptSearchUnitKey = 'fallback-turn-' + window.fixture.submissions.length + ':assistant';
        else if (site === 'chatgpt') reply.dataset.messageAuthorRole = 'assistant';
        else reply.dataset.testid = 'assistant-message';
        if (mode === 'work' || site === 'grok') {
          const heading = document.createElement('h4');
          heading.textContent = site === 'grok' ? 'Grok' : 'ChatGPT said:';
          heading.className = 'sr-only';
          reply.append(heading);
        }
        const body = document.createElement(site === 'gemini' ? 'message-content' : 'div');
        if (site === 'gemini') { reply.style.display = body.style.display = 'block'; reply.append('Gemini said'); body.className = 'markdown'; }
        if (site === 'chatgpt') body.dataset.markdownTextStyle = 'assistant-message';
        if (site === 'grok') body.className = 'response-content-markdown';
        if (site === 'claude' && mode === 'wrapped') {
          reply.innerHTML = '<h3 class="sr-only">Claude said</h3><div class="cds-message-actions-outset">Copy</div>';
          body.className = 'standard-markdown';
        }
        reply.append(body);
        reply.dataset.isStreaming = 'true';
        body.textContent = 'Thinking';
        document.querySelector('#messages').append(reply);
        setTimeout(() => {
          body.textContent = name + ' reply ' + window.fixture.submissions.length;
          stop.hidden = true;
          reply.dataset.isStreaming = 'false';
          setTimeout(() => { body.textContent += ' complete' + (mode === 'schedule' && window.fixture.submissions.length === 1 ? ' [[schedule 5m: re-check the fix]]' : ''); }, 150);
        }, mode === 'slow' ? 5000 : 150);
      });
    </script></body></html>`;
}

try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: chrome,
    channel: chrome ? undefined : "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  const browser = context.browser();
  assert.ok(browser);
  const protocol = await browser.newBrowserCDPSession();
  const { id } = await protocol.send("Extensions.loadUnpacked", { path: root });
  const cases = new Map();
  await context.route("https://**/*", async (route) => {
    const body = cases.get(route.request().url());
    if (body) await route.fulfill({ contentType: "text/html", body });
    else await route.abort();
  });
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/dist/panel.html`);
  const errors = [];
  panel.on("pageerror", (error) => errors.push(error.message));
  let sequence = 0;

  async function pair(sites, modes = ["reply", "reply"]) {
    const n = ++sequence;
    const pages = [];
    const urls = sites.map((site, i) => `${site === "gemini" ? "https://gemini.google.com/app/" : site === "chatgpt" ? "https://chatgpt.com/c/" : site === "grok" ? "https://grok.com/c/" : "https://claude.ai/chat/"}transmute-${n}-${i}`);
    for (let i = 0; i < sites.length; i++) {
      cases.set(urls[i], fixture(sites[i], i === 0 ? "A" : "B", modes[i]));
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(urls[i]);
      pages.push(page);
    }
    await until(() => panel.evaluate(async (urls) => {
      const tabs = await chrome.runtime.sendMessage({ type: "tabs" });
      return urls.every((url) => tabs.some((tab) => tab.url === url));
    }, urls));
    const tabs = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "tabs" }));
    const ids = urls.map((url) => tabs.find((tab) => tab.url === url).tabId);
    await panel.selectOption("#a-service", sites[0]);
    await panel.selectOption("#b-service", sites[1]);
    await panel.waitForFunction((ids) => document.querySelector(`#a-pick option[value="${ids[0]}"]`) && document.querySelector(`#b-pick option[value="${ids[1]}"]`), ids);
    await panel.selectOption("#a-pick", String(ids[0]));
    await panel.selectOption("#b-pick", String(ids[1]));
    await panel.fill("#prompt", "Opening seed");
    await panel.fill("#cap", "2");
    return { pages, ids };
  }

  async function runUntilStopped() {
    const previous = await panel.evaluate(async () => (await chrome.storage.session.get("run")).run?.id);
    await panel.click("#start");
    await until(() => panel.evaluate(async (previous) => {
      const { run } = await chrome.storage.session.get("run");
      return run?.id !== previous && run?.phase === "stopped";
    }, previous));
    return panel.evaluate(async () => (await chrome.storage.session.get("run")).run);
  }

  for (const mode of ["paste", "paste-partial"]) {
    const { pages, ids } = await pair(["claude", "gemini"], ["wrapped", mode]);
    await panel.evaluate(tabId => chrome.windows.create({ tabId, type: "normal" }), ids[1]);
    await panel.fill("#cap", "1");
    const run = await runUntilStopped();
    const guest = await pages[1].evaluate(() => window.fixture);
    assert.equal(run.reason, mode === "paste" ? "turn-cap" : "insert-mismatch");
    assert.deepEqual(guest.submissions, mode === "paste" ? [header("claude", "gemini") + "A reply 1 complete" + tip] : []);
    assert.equal(guest.clicks, mode === "paste" ? 1 : 0);
    console.log("PASS Claude to Gemini", mode, "verified across windows");
    for (const page of pages) await page.close();
  }

  {
    const { pages } = await pair(["chatgpt", "chatgpt"], ["old-badge", "reply"]);
    await until(() => pages[0].locator('#transmute-chat-identity .relay-status').textContent().then((text) => text?.includes('Connected')));
    for (const page of pages) {
      assert.equal(await page.locator("#transmute-chat-identity .relay-latest").isDisabled(), true);
    }
    const previous = await panel.evaluate(async () => (await chrome.storage.session.get('run')).run?.id);
    await pages[0].locator('#prompt-textarea').fill('Normal Host message');
    await pages[0].getByRole('button', {name:'Send message',exact:true}).click();
    await until(() => panel.evaluate(async (previous) => {
      const {run}=await chrome.storage.session.get('run');
      return run?.id!==previous && run?.phase==='stopped';
    }, previous));
    const manualRun = await panel.evaluate(async () => (await chrome.storage.session.get('run')).run);
    assert.equal(manualRun.reason,'turn-cap');
    assert.equal(manualRun.first,'a');
    assert.equal(manualRun.transcript[0].text,'Normal Host message');
    assert.deepEqual(await pages[0].evaluate(()=>window.fixture.submissions),['Normal Host message',header('chatgpt','chatgpt')+'B reply 1 complete'+tip]);
    assert.deepEqual(await pages[1].evaluate(()=>window.fixture.submissions),[header('chatgpt','chatgpt')+'A reply 1 complete'+tip]);
    await delay(2200);
    assert.equal(await panel.evaluate(async ()=>(await chrome.storage.session.get('run')).run.id),manualRun.id);
    assert.equal(await pages[0].evaluate(()=>window.fixture.submissions.length),2);
    console.log('PASS normal Host Send automatically relays to Guest and back; no duplicate prompt or restart after the cap');

    await pages[0].getByRole('button',{name:'Pause relay',exact:true}).click();
    await until(()=>panel.evaluate(async()=>!(await chrome.runtime.sendMessage({type:'get-readiness'})).relay.enabled));
    await pages[0].locator('#prompt-textarea').fill('Message while paused');
    await pages[0].locator('#prompt-textarea').press('Enter');
    await delay(1600);
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),1);
    await pages[1].getByRole('button',{name:'Resume relay',exact:true}).click();
    await until(()=>panel.evaluate(async()=>(await chrome.runtime.sendMessage({type:'get-readiness'})).relay.enabled));
    await delay(1500);
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),1);
    await pages[0].locator('#prompt-textarea').fill('New Host Enter message');
    await pages[0].locator('#prompt-textarea').press('Enter');
    await until(()=>panel.evaluate(async(previous)=>{
      const {run}=await chrome.storage.session.get('run');
      return run?.id!==previous&&run?.phase==='stopped';
    },manualRun.id));
    assert.equal(await pages[0].evaluate(()=>window.fixture.submissions.length),5);
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),2);
    console.log('PASS Pause prevents forwarding; Resume ignores old paused replies and handles the next Host Enter message');

    const beforeLatest=await panel.evaluate(async()=>(await chrome.storage.session.get('run')).run.id);
    await pages[1].getByRole('button',{name:"Start: send the Host's latest reply to the Guest",exact:true}).click();
    await until(()=>panel.evaluate(async(previous)=>{
      const {run}=await chrome.storage.session.get('run');
      return run?.id!==previous&&run?.phase==='stopped';
    },beforeLatest));
    assert.equal(await pages[0].evaluate(()=>window.fixture.submissions.length),6);
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),3);
    console.log('PASS Send latest Host reply starts from the existing response without resending the Host prompt');

    // A failed attach (here a Guest draft) reports its reason but must not pause
    // the relay, or every later Host message is silently ignored.
    const beforeDraft=await panel.evaluate(async()=>(await chrome.storage.session.get('run')).run.id);
    await pages[1].locator('#prompt-textarea').fill('Unsent Guest draft');
    await until(()=>panel.evaluate(async()=>(await chrome.runtime.sendMessage({type:'get-readiness'})).chats.b.state==='draft'));
    await pages[0].locator('#prompt-textarea').fill('Blocked by Guest draft');
    await pages[0].locator('#prompt-textarea').press('Enter');
    await until(()=>panel.evaluate(async()=>/composer-not-empty/.test((await chrome.storage.session.get('relayError')).relayError ?? '')));
    const afterFailure=await panel.evaluate(()=>chrome.runtime.sendMessage({type:'get-readiness'}));
    assert.equal(afterFailure.relay.enabled,true);
    assert.match(afterFailure.relay.label,/Last relay failed/);
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),3);
    await pages[1].locator('#prompt-textarea').evaluate((node)=>{ node.innerHTML='<p><br></p>'; });
    // The Host must also have finished replying to the blocked message: a Send
    // captured while the Host is still generating is deliberately ignored.
    await until(()=>panel.evaluate(async()=>{
      const {chats}=await chrome.runtime.sendMessage({type:'get-readiness'});
      return chats.a.state==='ready'&&chats.b.state==='ready';
    }));
    await pages[0].locator('#prompt-textarea').fill('After the draft was cleared');
    await pages[0].locator('#prompt-textarea').press('Enter');
    await until(()=>panel.evaluate(async(previous)=>{
      const {run}=await chrome.storage.session.get('run');
      return run?.id!==previous&&run?.phase==='stopped';
    },beforeDraft));
    const recovered=await panel.evaluate(async()=>(await chrome.storage.session.get('run')).run);
    assert.equal(recovered.reason,'turn-cap');
    assert.equal(recovered.transcript[0].text,'After the draft was cleared');
    assert.equal(await pages[1].evaluate(()=>window.fixture.submissions.length),4);
    console.log('PASS a failed Host attach reports its reason without pausing; the next Host message relays');
    for(const page of pages)await page.close();
  }

  {
    const { pages } = await pair(["gemini", "chatgpt"]);
    const second = await context.newPage();
    await second.goto(panel.url());
    await pages[1].locator("#prompt-textarea").fill("Keep my draft");
    await panel.fill("#prompt", "");
    await panel.fill("#cap", "1");
    const starter = await panel.locator("#prompt").getAttribute("placeholder");
    await panel.check("#auto-start");
    await until(() => second.locator("#auto-start").isChecked());
    await delay(900);
    assert.equal(await pages[0].evaluate(() => window.fixture.clicks), 0);
    await second.uncheck("#auto-start");
    await until(async () => !(await panel.locator("#auto-start").isChecked()));
    await panel.check("#auto-start");
    await until(() => second.locator("#auto-start").isChecked());
    await pages[1].locator("#prompt-textarea").fill("");
    await until(() => panel.evaluate(async () => {
      const { run, autoStarter } = await chrome.storage.session.get(["run", "autoStarter"]);
      return !autoStarter && run?.phase === "stopped" && run.targets.a.site === "gemini";
    }));
    assert.deepEqual(await pages[0].evaluate(() => window.fixture.submissions), [starter]);
    assert.equal(await pages[1].evaluate(() => window.fixture.clicks), 1);
    await second.reload();
    await delay(1000);
    assert.equal(await pages[0].evaluate(() => window.fixture.clicks), 1);
    await second.close();
    for (const page of pages) await page.close();
    console.log("PASS automatic introduction waits for draft clearance, cancels across panels and starts once");
  }
  if (!process.argv.includes('--manual-only')) {
  {
    const urls = ["https://chatgpt.com/c/pairing-host", "https://chatgpt.com/c/pairing-guest"];
    const chats = [];
    for (let i = 0; i < urls.length; i++) {
      cases.set(urls[i], fixture("chatgpt", i ? "Guest" : "Host"));
      const chat = await context.newPage();
      await chat.goto(urls[i]);
      chats.push(chat);
    }
    const second = await context.newPage();
    await second.goto(`chrome-extension://${id}/dist/panel.html`);
    await panel.evaluate(() => chrome.runtime.sendMessage({ type: "set-selection", selection: { a: null, b: null } }));
    const ids = await panel.evaluate(async (urls) => {
      const tabs = await chrome.runtime.sendMessage({ type: "tabs" });
      return urls.map((url) => tabs.find((tab) => tab.url === url).tabId);
    }, urls);
    // A panel lists chats for its chosen service, and an earlier check leaves Gemini selected.
    for (const control of [panel, second]) {
      for (const peer of ["a", "b"]) await control.selectOption(`#${peer}-service`, "chatgpt");
    }
    for (const control of [panel, second]) {
      await control.waitForFunction((ids) => ids.every((id) => document.querySelector(`#a-pick option[value="${id}"]`)) &&
        document.querySelector("#a-pick").value === "" && document.querySelector("#b-pick").value === "", ids);
    }
    await panel.evaluate(() => { window.pairingOption = document.querySelector("#a-pick option:last-child"); });
    await delay(2400);
    const dropdownStable = await panel.evaluate(() => window.pairingOption === document.querySelector("#a-pick option:last-child"));
    await Promise.all([
      panel.selectOption("#a-pick", String(ids[0])),
      second.selectOption("#b-pick", String(ids[1])),
    ]);
    await delay(1000);
    const selection = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "get-selection" }));
    console.log(JSON.stringify({ dropdownStable, simultaneousSelections: selection, expected: { a: ids[0], b: ids[1] } }));
    assert.equal(dropdownStable, true, "polling must preserve dropdown options while choosing a chat");
    assert.deepEqual(selection, { a: ids[0], b: ids[1] }, "choosing Host and Guest in separate panels must retain both choices");
    for (const control of [panel, second]) {
      await control.waitForFunction((ids) => document.querySelector("#a-pick").value === String(ids[0]) && document.querySelector("#b-pick").value === String(ids[1]), ids);
    }
    console.log("PASS stable dropdowns and simultaneous Host/Guest selections from two control panels");

    await panel.evaluate(() => chrome.runtime.sendMessage({ type: "set-selection", selection: { a: null, b: null } }));
    await until(() => chats[0].getByRole("button", { name: "Use this chat as Host" }).isEnabled());
    await until(() => chats[1].getByRole("button", { name: "Use this chat as Guest" }).isEnabled());
    await Promise.all([
      chats[0].getByRole("button", { name: "Use this chat as Host" }).click(),
      chats[1].getByRole("button", { name: "Use this chat as Guest" }).click(),
    ]);
    await until(() => panel.evaluate(async (ids) => {
      const selection = await chrome.runtime.sendMessage({ type: "get-selection" });
      return selection.a === ids[0] && selection.b === ids[1];
    }, ids));
    await chats[1].getByRole("button", { name: "Use this chat as Host" }).click();
    await until(() => panel.evaluate(async (ids) => {
      const selection = await chrome.runtime.sendMessage({ type: "get-selection" });
      return selection.a === ids[1] && selection.b === ids[0];
    }, ids));
    await chats[0].getByRole("button", { name: "Use this chat as Host" }).click();
    await until(() => panel.evaluate(async (ids) => {
      const selection = await chrome.runtime.sendMessage({ type: "get-selection" });
      return selection.a === ids[0] && selection.b === ids[1];
    }, ids));
    await until(() => second.evaluate(() => document.querySelector("#a-ready").dataset.state === "ready" && document.querySelector("#b-ready").dataset.state === "ready"));
    await second.fill("#prompt", "Paired seed");
    await second.fill("#cap", "1");
    await second.click("#start");
    await until(() => panel.locator("#stop").isEnabled());
    await until(() => second.locator("#stop").isEnabled());
    await until(() => chats[1].getByRole("button", { name: "Use this chat as Host" }).isDisabled());
    await until(() => panel.evaluate(async () => (await chrome.storage.session.get("run")).run?.phase === "stopped"));
    const pairedRun = await panel.evaluate(async () => (await chrome.storage.session.get("run")).run);
    assert.equal(pairedRun.reason, "turn-cap");
    assert.equal(pairedRun.first, "a");
    assert.deepEqual(pairedRun.transcript.map((entry) => entry.kind), ["seed", "forward", "final"]);
    assert.deepEqual(await chats[0].evaluate(() => window.fixture.submissions), ["Paired seed"]);
    assert.deepEqual(await chats[1].evaluate(() => window.fixture.submissions), [header("chatgpt", "chatgpt") + "Host reply 1 complete" + tip]);
    console.log("PASS page role buttons pair concurrently and swap roles; either panel can start the shared Host-first relay");

    const previousRun = pairedRun.id;
    const attempts = await Promise.all([panel, second].map((control) => control.evaluate(async (ids) => {
      const tabs = await chrome.runtime.sendMessage({ type: "tabs" });
      return chrome.runtime.sendMessage({ type: "start", prompt: "One shared start", cap: 1,
        targets: { a: tabs.find((tab) => tab.tabId === ids[0]), b: tabs.find((tab) => tab.tabId === ids[1]) } });
    }, ids)));
    assert.equal(attempts.filter((attempt) => attempt.queued === true).length, 1);
    assert.equal(attempts.filter((attempt) => attempt.reason === "run-active").length, 1);
    await until(() => panel.evaluate(async (previousRun) => {
      const { run } = await chrome.storage.session.get("run");
      return run?.id !== previousRun && run?.phase === "stopped";
    }, previousRun));
    await delay(1800);
    assert.deepEqual(await chats[0].evaluate(() => window.fixture.submissions), ["Paired seed", "One shared start"]);
    assert.equal(await chats[1].evaluate(() => window.fixture.submissions.length), 2);
    console.log("PASS simultaneous Start requests run exactly one relay with no queued duplicate");

    cases.set("https://chatgpt.com/", fixture("chatgpt", "Opened Host"));
    cases.set("https://claude.ai/new", fixture("claude", "Opened Guest"));
    await panel.selectOption("#a-service", "chatgpt");
    await second.selectOption("#b-service", "claude");
    const previousPages = new Set(context.pages());
    await Promise.all([panel.click("#a-open"), second.click("#b-open")]);
    await until(() => panel.evaluate(async () => {
      const selection = await chrome.runtime.sendMessage({ type: "get-selection" });
      const tabs = await chrome.runtime.sendMessage({ type: "tabs" });
      return tabs.some((tab) => tab.tabId === selection.a && tab.site === "chatgpt") &&
        tabs.some((tab) => tab.tabId === selection.b && tab.site === "claude");
    }));
    await until(() => context.pages().filter((page) => !previousPages.has(page)).length === 2);
    const opened = context.pages().filter((page) => !previousPages.has(page));
    for (const page of opened) {
      const url = page.url().includes("claude") ? "https://claude.ai/new" : "https://chatgpt.com/";
      await page.goto(url);
    }
    await until(() => panel.evaluate(() => document.querySelector("#a-ready").dataset.state === "ready" && document.querySelector("#b-ready").dataset.state === "ready"));
    for (const page of opened) {
      assert.equal(await page.evaluate(() => window.fixture.clicks), 0);
      await page.close();
    }
    console.log("PASS Host and Guest Open chat actions from separate panels retain both new windows");
    await second.close();
    for (const chat of chats) await chat.close();
  }

  if (!process.argv.includes("--selection-only")) {
  {
    const settingsUrl = "https://chatgpt.com/settings/plugins-settings";
    cases.set(settingsUrl, fixture("chatgpt", "Plugins"));
    const settings = await context.newPage();
    await settings.goto(settingsUrl);
    const listed = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "tabs" }));
    assert.equal(listed.some((tab) => tab.url.includes("/settings/")), false);
    await settings.close();
    for (const [site, url] of Object.entries({ chatgpt: "https://chatgpt.com/", claude: "https://claude.ai/new", grok: "https://grok.com/", gemini: "https://gemini.google.com/app" })) {
      cases.set(url, fixture(site, "Opened " + site));
      await panel.selectOption("#a-service", site);
      const previousPages = new Set(context.pages());
      await panel.click("#a-open");
      await until(() => panel.evaluate(async (site) => {
        const { selection } = await chrome.storage.session.get("selection");
        const tabs = await chrome.runtime.sendMessage({ type: "tabs" });
        return tabs.some((tab) => tab.tabId === selection?.a && tab.site === site) && document.querySelector("#a-pick").value === String(selection.a);
      }, site));
      await until(() => context.pages().some((page) => !previousPages.has(page)));
      const opened = context.pages().find((page) => !previousPages.has(page));
      assert.ok(opened);
      // Chrome starts this window before Playwright can attach its route. DNS
      // is disabled above; navigate again after attachment to load the fixture.
      await opened.goto(url);
      await until(() => opened.evaluate(() => document.getElementById("transmute-chat-identity")?.dataset.transmutePeer === "a"));
      assert.equal(await opened.evaluate(() => window.fixture.clicks), 0);
      if (site === "grok") {
        await opened.evaluate(() => {
          const login = document.createElement('a');
          login.href = '/sign-in?return_to=%2F';
          login.id = 'fixture-login'; login.textContent = 'Sign in';
          document.body.append(login);
        });
        await until(() => panel.evaluate(() => document.querySelector('#a-ready').dataset.state === 'unavailable' && document.querySelector('#a-ready').textContent.includes('Sign in')));
        await opened.locator('#fixture-login').evaluate((node) => node.remove());
        await until(() => panel.evaluate(() => document.querySelector('#a-ready').dataset.state === 'ready'));
      }
      await opened.close();
    }
    console.log("PASS settings excluded; all four services open and select a new Host window without sending");
  }

  {
    const { pages, ids } = await pair(["chatgpt", "claude"]);
    await until(() => pages[0].evaluate(() => document.getElementById("transmute-chat-identity")?.dataset.transmutePeer === "a"));
    await until(() => pages[1].evaluate(() => document.getElementById("transmute-chat-identity")?.dataset.transmutePeer === "b"));
    assert.match(await pages[0].title(), /^\[Transmute Host\]/);
    assert.match(await pages[1].title(), /^\[Transmute Guest\]/);
    assert.equal(await panel.locator("#first").count(), 0);
    await panel.evaluate((tabId) => chrome.windows.create({ tabId, type: "normal" }), ids[1]);
    for (const [peer, index] of [["a", 0], ["b", 1]]) {
      await panel.click(`#${peer}-show`);
      await until(() => panel.evaluate(async (id) => {
        const tab = await chrome.tabs.get(id);
        const window = await chrome.windows.get(tab.windowId);
        return tab.active && window.focused;
      }, ids[index]));
    }
    await pages[0].evaluate(() => { document.title = "Identical title"; });
    await pages[1].evaluate(() => { document.title = "Identical title"; });
    await until(async () => (await pages[0].title()) === "[Transmute Host] Identical title");
    await until(async () => (await pages[1].title()) === "[Transmute Guest] Identical title");
    await panel.reload();
    await panel.waitForFunction((ids) => document.querySelector("#a-pick").value === String(ids[0]) && document.querySelector("#b-pick").value === String(ids[1]), ids);
    assert.equal(await pages[0].evaluate(() => window.fixture.clicks), 0);
    assert.equal(await pages[1].evaluate(() => window.fixture.clicks), 0);
    await panel.fill("#prompt", "Opening seed");
    await panel.fill("#cap", "2");
    await until(() => panel.evaluate(() => document.querySelector("#a-ready").dataset.state === "ready" && document.querySelector("#b-ready").dataset.state === "ready"));
    await pages[1].locator("#prompt-textarea").fill("Keep my draft");
    await until(() => panel.evaluate(() => document.querySelector("#b-ready").dataset.state === "draft"));
    await until(() => pages[0].evaluate(() => document.getElementById("transmute-chat-identity").shadowRoot.querySelector(".ready").dataset.state === "draft"));
    assert.equal(await panel.locator("#start").isDisabled(), true);
    const blocked = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "get-readiness" }));
    assert.match(blocked.relay.label, /Guest: Unsent draft/);
    assert.equal(blocked.relay.canSendLatest, false);
    await pages[1].locator("#prompt-textarea").fill("");
    await pages[1].evaluate(() => { document.querySelector('[data-testid="stop-button"]').hidden = false; });
    await until(() => panel.evaluate(() => document.querySelector("#b-ready").dataset.state === "busy"));
    await pages[1].evaluate(() => { document.querySelector('[data-testid="stop-button"]').hidden = true; });
    await until(() => panel.evaluate(() => document.querySelector("#b-ready").dataset.state === "ready"));
    await pages[1].evaluate(() => { document.querySelector("#prompt-textarea").remove(); });
    await until(() => panel.evaluate(() => document.querySelector("#b-ready").dataset.state === "unavailable"));
    const missing = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "get-readiness" }));
    assert.match(missing.relay.label, /Guest: No message box/);
    await pages[1].reload();
    await until(() => pages[1].evaluate(() => document.getElementById("transmute-chat-identity")?.dataset.transmutePeer === "b"));
    await until(() => panel.evaluate(() => document.querySelector("#b-ready").dataset.state === "ready"));
    console.log("PASS Host/Guest labels, correct window focus, remembered selections, and labels restored after reload");
    console.log("PASS readiness LEDs track empty composers, drafts, busy chats and missing composers; opposite chat status updates");
    for (const page of pages) await page.close();
  }

  for (const [sites, first, modes = ["reply", "reply"]] of [
    [["gemini", "chatgpt"], "a"],
    [["claude", "gemini"], "a"],
    [["gemini", "grok"], "a"],
    [["gemini", "gemini"], "a"],
    [["chatgpt", "claude"], "a"],
    [["claude", "chatgpt"], "a"],
    [["chatgpt", "chatgpt"], "a"],
    [["claude", "claude"], "a"],
    [["grok", "chatgpt"], "a"],
    [["chatgpt", "grok"], "a"],
    [["grok", "claude"], "a"],
    [["claude", "grok"], "a"],
    [["grok", "grok"], "a"],
    [["grok", "grok"], "a", ["editor", "editor"]],
    [["chatgpt", "chatgpt"], "a", ["work", "work"]],
  ]) {
    const { pages, ids } = await pair(sites, modes);
    // Put B in a separate window to exercise cross-window focus and messaging.
    await panel.evaluate((tabId) => chrome.windows.create({ tabId, type: "normal" }), ids[1]);
    const run = await runUntilStopped();
    assert.equal(run?.reason, "turn-cap");
    assert.deepEqual(run.transcript.map((entry) => entry.kind), ["seed", "forward", "forward", "final"]);
    const firstIndex = first === "a" ? 0 : 1;
    const a = await pages[firstIndex].evaluate(() => window.fixture);
    const b = await pages[1 - firstIndex].evaluate(() => window.fixture);
    assert.deepEqual(a.submissions, ["Opening seed", header(sites[1], sites[0]) + `${first === "a" ? "B" : "A"} reply 1 complete` + tip]);
    assert.deepEqual(b.submissions, [header(sites[0], sites[1]) + `${first.toUpperCase()} reply 1 complete` + tip]);
    assert.equal(a.clicks + b.clicks, 3);
    console.log(`PASS ${sites.join(" <-> ")} Host=${sites[0]}, Guest=${sites[1]}, separate windows, exact forwarding, final reply retained`);
    for (const page of pages) await page.close();
  }

  {
    const { pages } = await pair(["chatgpt", "claude"]);
    const limited = await runUntilStopped();
    assert.equal(limited.reason, "turn-cap");
    await until(() => panel.locator("#extend").isEnabled());
    assert.equal(await panel.locator("#extend").textContent(), "Continue with more forwards");
    await panel.fill("#extend-by", "1");
    await panel.click("#extend");
    await until(() => panel.evaluate(async (previous) => {
      const { run } = await chrome.storage.session.get("run");
      return run?.id !== previous && run?.phase === "stopped";
    }, limited.id));
    const continued = await panel.evaluate(async () => (await chrome.storage.session.get("run")).run);
    assert.equal(continued.reason, "turn-cap");
    assert.equal(continued.cap, 3);
    assert.deepEqual(continued.transcript.map((entry) => entry.kind), ["seed", "forward", "forward", "forward", "final"]);
    assert.deepEqual(await pages[1].evaluate(() => window.fixture.submissions),
      [header("chatgpt", "claude") + "A reply 1 complete" + tip, "A reply 2 complete"]);
    assert.equal((await pages[0].evaluate(() => window.fixture.submissions)).length, 2);
    console.log("PASS Add forwards continues a relay that reached its limit, forwarding the final reply once; headers stop after two forwards");
    for (const page of pages) await page.close();
  }

  {
    // The Guest books a follow-up; the Host tab is then closed and must be reopened.
    const { pages } = await pair(["chatgpt", "claude"], ["reply", "schedule"]);
    const hostUrl = pages[0].url();
    await runUntilStopped();
    const hostSubmissions = await pages[0].evaluate(() => window.fixture.submissions);
    assert.equal(hostSubmissions[1], header("claude", "chatgpt") + "B reply 1 complete" + tip, "the directive is removed before forwarding");
    await until(() => panel.locator('#followups li[data-status="pending"]').count().then((count) => count === 1));
    const [booked] = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "get-followups" }));
    assert.equal(booked.by, "b");
    assert.equal(booked.note, "re-check the fix");
    assert.ok(booked.dueAt - booked.createdAt >= 5 * 60_000 - 1000);
    await pages[0].close();
    const previous = await panel.evaluate(async () => (await chrome.storage.session.get("run")).run.id);
    await panel.locator('#followups li[data-status="pending"] button', { hasText: "Start now" }).click();
    await until(() => panel.evaluate(async (previous) => {
      const { run } = await chrome.storage.session.get("run");
      return run?.id !== previous && run?.phase === "stopped";
    }, previous), 45000);
    const followRun = await panel.evaluate(async () => (await chrome.storage.session.get("run")).run);
    assert.equal(followRun.reason, "turn-cap");
    assert.equal(followRun.first, "b");
    assert.match(followRun.transcript[0].text, /^Scheduled follow-up from Transmute \(you asked for this on .+\):\nre-check the fix$/);
    const guest = await pages[1].evaluate(() => window.fixture.submissions);
    assert.equal(guest[1], followRun.transcript[0].text);
    const reopened = context.pages().find((page) => page.url() === hostUrl);
    assert.ok(reopened, "the closed Host conversation is reopened");
    assert.equal((await reopened.evaluate(() => window.fixture.submissions))[0], header("claude", "chatgpt") + "B reply 2 complete");
    const [started] = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "get-followups" }));
    assert.equal(started.status, "started");
    console.log("PASS an AI-booked follow-up is listed, reopens a closed chat, and starts with the AI that asked for it");
    await reopened.close();
    await pages[1].close();
  }

  {
    const { pages } = await pair(["chatgpt", "claude"], ["slow", "reply"]);
    await panel.click("#start");
    await until(() => panel.evaluate(async () => (await chrome.storage.session.get("run")).run?.phase === "waiting"));
    await panel.click("#stop");
    await until(() => panel.evaluate(async () => (await chrome.storage.session.get("run")).run?.reason === "stopped"));
    await pages[0].waitForTimeout(1300);
    assert.equal((await pages[1].evaluate(() => window.fixture.submissions)).length, 0);
    console.log("PASS Stop while waiting sends nothing to the other chat");
    for (const page of pages) await page.close();
  }

  {
    const { pages } = await pair(["chatgpt", "claude"], ["disabled", "reply"]);
    await panel.click("#start");
    await pages[0].waitForFunction(() => document.querySelector("#prompt-textarea").innerText.trim() === "Opening seed");
    await panel.click("#stop");
    await until(() => panel.evaluate(async () => (await chrome.storage.session.get("run")).run?.reason === "stopped"));
    await pages[0].evaluate(() => { document.querySelector('[data-testid="send-button"]').disabled = false; });
    await pages[0].waitForTimeout(500);
    assert.equal(await pages[0].evaluate(() => window.fixture.clicks), 0);
    console.log("PASS Stop after insertion prevents Send even when the button later enables");
    for (const page of pages) await page.close();
  }

  {
    const { pages } = await pair(["chatgpt", "claude"], ["unconfirmed", "reply"]);
    const run = await runUntilStopped();
    assert.equal(run.reason, "send-unconfirmed");
    assert.equal(await pages[0].evaluate(() => window.fixture.clicks), 1);
    assert.equal(await pages[1].evaluate(() => window.fixture.clicks), 0);
    console.log("PASS an unconfirmed Send is clicked exactly once and is never retried");
    for (const page of pages) await page.close();
  }
  }
  }
  assert.deepEqual(errors, []);
  console.log("PASS all browser checks; no page errors");
} finally {
  await context?.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
