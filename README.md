# claude-remote-zen

[![M8ven Score](https://m8ven.ai/badge/mcp/troazz-claude-remote-zen-89eq39?v=f63fe1c66cffb0058edf83f815d8242b)](https://m8ven.ai/mcp/troazz-claude-remote-zen-89eq39?s=readme)

Let [Claude Code](https://claude.com/claude-code) drive Firefox or the [Zen browser](https://zen-browser.app), with you watching. This follows the same idea as [yab](https://yetanotherbrowser.com): Claude opens its own **agent tabs** and only works in those. You see its cursor move, and you can **Take over** at any moment.

It was built for automated website testing and screenshots, and works with your normal browser profile and logins.

**Get the add-on:** [Agent Tabs for Claude Code on addons.mozilla.org](https://addons.mozilla.org/firefox/addon/claude-agent-tabs/), then follow [Install](#install) to set up the companion app.

![Claude logs in to a test site, toggles two checkboxes and hands the tab over for review, in its own agent tab with a visible cursor and a Take over bar](docs/demo.gif)

[Full-quality video (MP4)](docs/demo.mp4)

```
Claude Code ⇄ MCP server ⇄ Unix socket ⇄ native messaging host ⇄ browser add-on ⇄ agent tabs
```

## What you get

- **Agent tabs only.** The extension keeps track of the tabs it opened, plus popups and `target=_blank` tabs opened from them, and refuses every other tab id. No tool lists your own tabs, so Claude cannot read or touch them.
- **Marked tabs.** Agent tabs go into an orange **Claude** tab group, and the page gets an orange frame and a status bar.
- **Visible cursor.** Before each click or fill, Claude's cursor moves to the element and shows a click ripple.
- **Overlay and Take over.** While Claude has control, your mouse, wheel and keyboard are blocked in that tab. **Take over** gives you the page and pauses Claude: its commands return `user_has_control`. **Hand back to Claude** gives it control again.
- **Review hand-over.** When a draft is ready, or before saving, submitting or deleting, Claude can hand the tab to you with a message, such as "Draft KVT-07 is ready, save or discard?". The tab comes to the front, the bar shows the message, and Claude waits. Type a reply in the bar's **Message for Claude** box and click **Hand back to Claude**. Claude receives your reply as its next instruction and continues from whatever state you left the page in.
- **Idle tabs close themselves.** An agent tab closes after 15 minutes without a command from Claude. A tab you control (after Take over or a review hand-over) is never closed, and its clock restarts when you hand it back.
- **Your logins.** Agent tabs use your normal session, not a container, so signed-in sites work.
- **Clean screenshots.** The cursor and overlay are hidden while capturing. You can capture the viewport or the full page, even when the tab is in the background. Files go to `~/Pictures/zen-claude/` unless you give a path.
- **No open ports.** The bridge is a Unix socket in `$XDG_RUNTIME_DIR` with mode `0600`, so other users can't connect to it. Nothing listens on TCP.

## Requirements

- Linux with Firefox 142 or later, or Zen (tested on Zen with Firefox engine 161).
- Node.js 18 or later.
- Claude Code.

## Install

The add-on is on the Firefox add-on store, signed by Mozilla. It needs a small companion app (the native messaging host and the MCP server in this repo), so there are three steps:

1. **Install the add-on** from [addons.mozilla.org: Agent Tabs for Claude Code](https://addons.mozilla.org/firefox/addon/claude-agent-tabs/). This works in Firefox and in Zen.
2. **Install the companion app:**
   ```sh
   git clone https://github.com/troazz/claude-remote-zen.git
   cd claude-remote-zen
   ./install.sh
   ```
   `install.sh` installs the dependencies and registers the native messaging host in `~/.mozilla/native-messaging-hosts/`, so the add-on can reach it.
3. **Register the MCP server with Claude Code:**
   ```sh
   claude mcp add zen-claude -s user -- "$(command -v node)" "$PWD/mcp/server.mjs"
   ```
   Start a new Claude Code session so the tools load.

Re-run `./install.sh` if you move the folder or change your Node install.

**Snap and Flatpak Firefox won't work.** Their sandbox prevents Firefox from starting the native messaging host, so the add-on can't connect. Use Firefox from your distro's own package or from mozilla.org. Ubuntu's default Firefox is a Snap.

## Build the add-on yourself

`install.sh` also builds `zen-claude.xpi` from `extension/`. Install that copy only if you are changing the add-on; otherwise use the store version above. Remove the store version first, because both use the same id. Your own build isn't signed by Mozilla, so choose one of these:

- **Temporary (any Firefox or Zen):** go to about:debugging → **This Firefox** (**This Zen**) → **Load Temporary Add-on…** → `extension/manifest.json`. It is removed when the browser restarts.
- **Permanent in Zen, Firefox Developer Edition, Nightly, ESR or unbranded builds:** set `xpinstall.signatures.required` to `false` in `about:config`, then go to about:addons → gear icon → **Install Add-on From File…** → `zen-claude.xpi`. Release and Beta Firefox ignore this pref.
- **Permanent in release Firefox:** have Mozilla sign your copy as an *unlisted* add-on, which is free and isn't published on the store. Mozilla won't sign another copy under this repo's id, so first change `gecko.id` in `extension/manifest.json` and `allowed_extensions` in `install.sh` to an id of your own, then re-run `./install.sh`. Create API keys at [addons.mozilla.org/developers/addon/api/key](https://addons.mozilla.org/developers/addon/api/key/), then run:
  ```sh
  npx web-ext sign --source-dir extension --channel unlisted \
    --api-key "$AMO_JWT_ISSUER" --api-secret "$AMO_JWT_SECRET"
  ```
  Install the signed `.xpi` it writes to `web-ext-artifacts/`.

Firefox 139 and later, and Zen, show the orange **Claude** tab group natively in the tab bar.

## Usage

Ask Claude for a browser task, for example:

> Open my staging site in the browser, sign up with a test email, and screenshot every step.

Claude opens an agent tab, reads it with `snapshot`, acts through element refs, and captures screenshots.

| Tool | What it does |
|---|---|
| `open_tab` | Open an agent tab at a URL, in front or in the background |
| `navigate` | Load a URL, or go back, forward or reload |
| `snapshot` | Read the page: headings, text and interactive elements with refs such as `[e12] button "Sign in"` |
| `text` | Read the page's text (or one element's, by CSS selector) without refs |
| `click` | Move the cursor to an element and click it, waiting for any navigation |
| `fill` | Set a text field, textarea, contenteditable, select or checkbox, and optionally submit the form |
| `choose` | Pick an option in a native select or a custom dropdown (Select2, `role=listbox`), searching it if needed |
| `upload` | Attach local files to a file input, including hidden ones |
| `hover` | Move the cursor over an element (JavaScript menus, tooltips) |
| `drag` | Drag an element onto another: HTML5 drag-and-drop or pointer moves |
| `download` | Download a URL or the file a click starts, with your cookies; returns the saved path |
| `dialog` | Set the answer for the next `confirm()` / `prompt()` dialog |
| `ask` | Ask you a question in the tab's bar (with optional one-click answers) and wait, while Claude keeps control |
| `run` | Run a script that calls the other tools as functions, for multi-step flows in one call |
| `press_key` | Press Enter, Escape, Tab, arrow keys or a character |
| `scroll` | Scroll by a page, to the top or bottom, or to an element |
| `wait_for` | Wait for text or a CSS selector to appear or disappear |
| `screenshot` | Capture the viewport or the full page as a PNG |
| `run_js` | Run JavaScript in the agent tab, for checks a snapshot can't express |
| `hand_over` | Give the tab to you for review or a decision, with a message shown in the bar |
| `wait_for_handback` | Wait until you hand the tab back; returns your reply from the bar |
| `list_tabs` | List Claude's agent tabs (never your own) |
| `close_tab` | Close an agent tab |

## How it works

| Part | Role |
|---|---|
| `mcp/server.mjs` | MCP server that Claude Code starts over stdio. It forwards tool calls to the socket and writes screenshots to disk. |
| `host/host.mjs` | Native messaging host that the browser starts. It relays between the socket and the extension. |
| `extension/background.js` | Keeps the set of agent tabs, enforces the tab scope, and runs tab-level commands such as create, navigate and capture. |
| `extension/agent.js` | Injected into agent tabs only. It draws the overlay, cursor and Take over bar, blocks real input, and runs page actions. |

## Limits

- Clicks and key presses are synthetic events (`isTrusted: false`). Firefox extensions have no debugger API for real input. Normal forms, buttons and links work. Native file pickers, some popups and sites that require real user input may not.
- Native dialogs in agent tabs never freeze the page: `alert()` is acknowledged, and `confirm()` / `prompt()` use the answer set with `dialog` or are dismissed (never accepted by default). Each dialog is reported to Claude. When you have control, you get the real dialogs. `beforeunload` prompts and dialogs inside iframes are not intercepted.
- Uploads are limited to 50 MB in total per call. Downloads go to the browser's download folder.
- `hover` fires JavaScript mouse events; menus opened only by CSS `:hover` don't react, so click them.
- `run` scripts run in a separate Node `vm` context with only the browser tools; it is not a security sandbox, so only run scripts you trust.
- Snapshots don't include the contents of cross-origin iframes.
- Extensions can't script browser pages such as `about:`, addons.mozilla.org or the PDF viewer.
- Reloading or updating the extension releases any open agent tabs; Claude has to open new ones.
