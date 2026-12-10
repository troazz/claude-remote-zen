# claude-remote-zen

Let [Claude Code](https://claude.com/claude-code) drive the [Zen browser](https://zen-browser.app), with you watching. This follows the same idea as [yab](https://yetanotherbrowser.com): Claude opens its own **agent tabs** and only works in those. You see its cursor move, and you can **Take over** at any moment.

It was built for automated website testing and screenshots, and works with your normal Zen profile and logins.

```
Claude Code ⇄ MCP server ⇄ Unix socket ⇄ native messaging host ⇄ Zen extension ⇄ agent tabs
```

## What you get

- **Agent tabs only.** The extension keeps track of the tabs it opened, plus popups and `target=_blank` tabs opened from them, and refuses every other tab id. No tool lists your own tabs, so Claude cannot read or touch them.
- **Marked tabs.** Agent tabs go into an orange **Claude** tab group, and the page gets an orange frame and a status bar.
- **Visible cursor.** Before each click or fill, Claude's cursor moves to the element and shows a click ripple.
- **Overlay and Take over.** While Claude has control, your mouse, wheel and keyboard are blocked in that tab. **Take over** gives you the page and pauses Claude: its commands return `user_has_control`. **Hand back to Claude** gives it control again.
- **Your logins.** Agent tabs use your normal session, not a container, so signed-in sites work.
- **Clean screenshots.** The cursor and overlay are hidden while capturing. You can capture the viewport or the full page, even when the tab is in the background. Files go to `~/Pictures/zen-claude/` unless you give a path.
- **No open ports.** The bridge is a Unix socket in `$XDG_RUNTIME_DIR` with mode `0600`, so other users can't connect to it. Nothing listens on TCP.

## Requirements

- Linux with Zen (tested on Zen with Firefox engine 161). It should also work in Firefox 140 or later.
- Node.js 18 or later.
- Claude Code.

## Install

```sh
git clone https://github.com/troazz/claude-remote-zen.git
cd claude-remote-zen
./install.sh
```

`install.sh` installs the dependencies, registers the native messaging host in `~/.mozilla/native-messaging-hosts/` and builds `zen-claude.xpi`. It then prints two more steps:

1. **Install the extension in Zen.** It isn't signed by Mozilla, so choose one of these:
   - **Permanent:** set `xpinstall.signatures.required` to `false` in `about:config` (Zen honours this pref). Then go to about:addons → gear icon → **Install Add-on From File…** → `zen-claude.xpi`.
   - **Temporary:** go to about:debugging → **This Zen** → **Load Temporary Add-on…** → `extension/manifest.json`. It is removed when Zen restarts.
2. **Register the MCP server with Claude Code:**
   ```sh
   claude mcp add zen-claude -s user -- "$(command -v node)" "$PWD/mcp/server.mjs"
   ```
   Start a new Claude Code session so the tools load.

Re-run `./install.sh` if you move the folder or change your Node install.

## Usage

Ask Claude for a browser task, for example:

> Open my staging site in Zen, sign up with a test email, and screenshot every step.

Claude opens an agent tab, reads it with `snapshot`, acts through element refs, and captures screenshots.

| Tool | What it does |
|---|---|
| `open_tab` | Open an agent tab at a URL, in front or in the background |
| `navigate` | Load a URL, or go back, forward or reload |
| `snapshot` | Read the page: headings, text and interactive elements with refs such as `[e12] button "Sign in"` |
| `click` | Move the cursor to an element and click it, waiting for any navigation |
| `fill` | Set a text field, textarea, contenteditable, select or checkbox, and optionally submit the form |
| `press_key` | Press Enter, Escape, Tab, arrow keys or a character |
| `scroll` | Scroll by a page, to the top or bottom, or to an element |
| `wait_for` | Wait for text or a CSS selector to appear or disappear |
| `screenshot` | Capture the viewport or the full page as a PNG |
| `run_js` | Run JavaScript in the agent tab, for checks a snapshot can't express |
| `list_tabs` | List Claude's agent tabs (never your own) |
| `close_tab` | Close an agent tab |

## How it works

| Part | Role |
|---|---|
| `mcp/server.mjs` | MCP server that Claude Code starts over stdio. It forwards tool calls to the socket and writes screenshots to disk. |
| `host/host.mjs` | Native messaging host that Zen starts. It relays between the socket and the extension. |
| `extension/background.js` | Keeps the set of agent tabs, enforces the tab scope, and runs tab-level commands such as create, navigate and capture. |
| `extension/agent.js` | Injected into agent tabs only. It draws the overlay, cursor and Take over bar, blocks real input, and runs page actions. |

## Limits

- Clicks and key presses are synthetic events (`isTrusted: false`). Firefox extensions have no debugger API for real input. Normal forms, buttons and links work. Native file pickers, some popups and sites that require real user input may not.
- A page's `alert()` or `confirm()` dialog pauses the page until you dismiss it.
- Snapshots don't include the contents of cross-origin iframes.
- Extensions can't script browser pages such as `about:`, addons.mozilla.org or the PDF viewer.
- Reloading or updating the extension releases any open agent tabs; Claude has to open new ones.
