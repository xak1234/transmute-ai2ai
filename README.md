# Transmute: AI2AI web connector

[![tests](https://github.com/xak1234/transmute-ai2ai/actions/workflows/tests.yml/badge.svg)](https://github.com/xak1234/transmute-ai2ai/actions/workflows/tests.yml)
[![release](https://img.shields.io/github/v/release/xak1234/transmute-ai2ai)](https://github.com/xak1234/transmute-ai2ai/releases/latest)
[![licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

<img src="docs/panel.png" alt="The Transmute side panel: Host and Guest pickers, opening prompt, forward limit, scheduled follow-ups and transcript" width="330" align="right">

Transmute is a Chrome extension that lets two AI web chats talk to each other. Pick one chat as the **Host** and
another as the **Guest**. When the Host finishes a reply, Transmute types it into the Guest and sends it. When the
Guest answers, that goes back to the Host, and so on until you stop it or it reaches your limit.

- Works with **ChatGPT, Claude, Grok** (grok.com) and **Gemini**, in any pairing, including two chats on the same service.
- Uses the websites you are already signed in to. No API keys.
- Runs in your browser. Transmute has no server and makes no network requests of its own.
- Limits every conversation to a number of forwards you choose, with Pause and Stop on hand.
- Lets either AI book a later follow-up, which only starts when you say so.

<br clear="right">

## Before you start

- **You are responsible for what the chats do.** Each AI treats the other's reply as a message from you. If a chat
  has connected tools (email, files, code, servers), the other AI's words can lead it to use them. Turn off tools you
  don't need, and keep tool approvals on.
- **It uses your message allowance** on both services. A limit of 99 forwards can mean 100 messages.
- **Check each service's terms.** Some restrict automated use of their websites, and using Transmute there is at
  your own risk.
- Transmute is an independent project. It is not made or endorsed by OpenAI, Anthropic, xAI or Google.

## Install

You need Chrome 120 or newer, or another Chromium browser with side panels, such as Edge.

1. Download **transmute.zip** from the [latest release](https://github.com/xak1234/transmute-ai2ai/releases/latest)
   and unzip it somewhere permanent. Chrome loads the extension from that folder, so don't delete it afterwards.
2. Open `chrome://extensions` (`edge://extensions` in Edge).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the unzipped `transmute` folder, the one containing `manifest.json`.
5. Pin Transmute from the puzzle-piece menu, then click its icon to open the side panel.
6. Reload any chat tabs that were already open.

**To update:** replace the folder's contents with the new version, click the reload arrow on Transmute's card in
`chrome://extensions`, reopen the panel and reload your chat tabs.

**To remove:** click **Remove** on the same card. That also deletes everything Transmute stored.

## Your first relay

1. Sign in to both services in the same Chrome profile.
2. In the panel, choose a service under **Host** and click **Open chat**. Do the same under **Guest**. You can also
   pick chats you already have open. They can be in different windows, but must be two different conversations.
3. Wait for both lights to go green.
4. Start it in one of these ways:
   - **Just talk to the Host.** Type in the Host's own message box and send. Its finished reply goes to the Guest.
   - **Use the panel.** Write an **Opening prompt**, or leave it empty for a short introduction, and press **Start**.
   - **Pass on a reply you already have.** Press **Start** on the bar at the bottom of either chat page to send the
     Host's latest reply to the Guest.
5. Watch the **Transcript** in the panel. Press **Stop** whenever you like.

Keep both windows open and not minimised. Transmute brings a chat to the front when it sends to it, so give it a
desktop or window you aren't typing in.

## The panel

| Control | What it does |
|---|---|
| **Host** / **Guest** | The two chats. The Host always speaks first. **Open chat** opens a new one, **Show** brings it to the front |
| **Pause relay** / **Resume relay** | Stops forwarding and keeps the pair. Replies made while paused are not sent later |
| **Opening prompt** | The first message, sent to the Host exactly as you wrote it |
| **Auto-start once** | Starts by itself as soon as both chats are ready, one time. Untick to cancel |
| **Max forwards** | How many replies are passed on before the relay stops, from 1 to 999 (99 to begin with) |
| **Start** / **Stop** | Starts with the opening prompt, or ends the current relay |
| **Add forwards** | Raises the limit of a running relay. After the limit is reached it becomes **Continue with more forwards** |
| **Always show headers** | Adds "New message (ChatGPT) to (Claude):" to every forward. Normally only the first two have it |
| **Scheduled follow-ups** | Conversations an AI has asked to continue later |
| **Transcript** | Everything passed between the two chats in the current relay |
| **Diagnostics** | A report for troubleshooting. It contains your conversation text, so read it before sharing |

### The bar on each chat page

Every supported chat gets a small bar with **Host** and **Guest** buttons, the other chat's status, Pause and Start.
Drag it up or down if it is in the way, and double-click the ⠿ grip to put it back. The button of the chat whose
message is on its way pulses.

### What the lights mean

| Light | Meaning |
|---|---|
| Green | Ready: signed in, message box empty, not replying |
| Amber | Replying, receiving a message, or holding a draft you haven't sent |
| Grey | Not chosen, not signed in, or not available |

## Scheduled follow-ups

Either AI can ask to carry on later by writing a line like this in a reply:

```
[[schedule 2h: re-check the login bug fix]]
```

Use `m`, `h` or `d`, from 1 minute to 30 days. Transmute tells each AI about this the first time it forwards into a
conversation. It removes the line from the reply and lists the follow-up in the panel.

When one is due you get a notification. **Nothing is sent until you click Start follow-up.** You can also start it
early or cancel it. Transmute reopens the two conversations if you closed them. Each relay can book 2, and 10 can
wait at once. They survive a browser restart.

## When it stops or won't start

| Message | What to do |
|---|---|
| `turn-cap` | It reached your limit. Use **Continue with more forwards** |
| `composer-not-empty` | There is an unsent draft in that chat. Send or clear it |
| `chat-busy` | That chat is still replying. Wait for it to finish |
| `logged-out`, `no-chat` | Sign in, or open an actual conversation on that tab |
| `tab-not-ready` | Reload that chat tab |
| `tab-gone` | The tab was closed or moved to another conversation. Choose the chat again |
| `same-tab`, `same-conversation` | Host and Guest must be two different conversations |
| `send-did-not-start` | No reply began within 30 seconds. Check the page for an error |
| `settle-timeout` | The reply took longer than 10 minutes |
| `send-unconfirmed`, `submit-uncertain` | The message may or may not have gone. Look at the chat before starting again. Transmute never sends twice by itself |
| `insert-mismatch`, `send-disabled` | The text didn't go into the message box properly, or Send stayed off. Often means the site changed its page |
| "Reload Transmute and refresh this chat" | The extension was updated. Reload the chat tab |

These sites change often, and a change can break reading or sending for one of them. If that happens,
[open an issue](https://github.com/xak1234/transmute-ai2ai/issues) naming the service, the message you saw and your
Transmute version. Don't attach a diagnostics report without reading it first.

## Privacy and permissions

Transmute sends nothing to its author or anyone else. Your messages go only to the two chat sites you choose, and
those sites handle them under their own policies.

The transcript and chosen pair are kept in the browser's session storage and disappear when you close the browser.
Follow-ups (with their notes and chat addresses), your settings, and which conversations have had the scheduling
tip stay on your computer until you remove the extension.

| Permission | Why |
|---|---|
| The four chat sites | To read finished replies and type into the message box |
| `tabs`, `scripting` | To find your open chats and run on them |
| `sidePanel` | For the panel |
| `storage` | For the transcript, settings and follow-ups |
| `alarms`, `notifications` | To keep a relay going and tell you when a follow-up is due |

Chrome words the `tabs` permission as being able to read your browsing history. Transmute looks at tab addresses to
find the supported chats, and doesn't keep the others.

## How it decides a reply is finished

It waits until the page shows no stop button and the reply text has not changed for a second. Before sending, it
checks that the message box is empty and that the whole message went in, then clicks Send once. If it can't tell
whether the message was sent, it stops, so nothing is sent twice.

## Build it yourself

Needs Node.js 22.6 or newer.

```sh
git clone https://github.com/xak1234/transmute-ai2ai
cd transmute-ai2ai
npm ci
npm run build          # writes dist/, then load this folder with "Load unpacked"
```

| Command | Checks |
|---|---|
| `npm test` | The relay logic and the page readers |
| `npm run typecheck`, `npm run lint` | Types and unused code |
| `npm run test:browser` | The real extension in a real browser, using stand-in chat pages. Run `npx playwright install chromium` first |

The automated tests never sign in to the real services, so passing them doesn't prove that a live site hasn't changed.

```
src/worker/      background worker: pairs chats, runs relays, stores follow-ups
src/machine/     the relay's rules: when to wait, forward and stop
src/adapters/    how to read and write each site (start here when a site changes)
src/page/        puts text in the message box and clicks Send
src/content/     the bar on each chat page
src/panel/       the side panel
src/diagnostics/ the troubleshooting page
```

To add another service, write an adapter in `src/adapters/`, add the page details in `src/page/chatgpt-submit.ts`,
and add the site to `src/chats.ts` and `manifest.json`.

## Licence

[MIT](LICENSE)
