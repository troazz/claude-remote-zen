#!/usr/bin/env node
// MCP server for Claude Code. Forwards tool calls to the Zen extension through the
// native host's Unix socket. It can only reach agent tabs: the extension refuses
// any tab it did not open, and there is no tool that lists the user's tabs.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { SOCKET_PATH } from '../host/socket-path.mjs';

const MAX_IMAGE_SIDE = 7900; // Claude rejects images over 8000px on a side
const SHOT_DIR = path.join(os.homedir(), 'Pictures', 'zen-claude');

// --- bridge connection ---
let conn = null;
let buf = '';
let nextId = 1;
const pending = new Map();

function connect() {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCKET_PATH);
    c.setEncoding('utf8');
    c.once('connect', () => { conn = c; resolve(c); });
    c.once('error', err => {
      reject(new Error(`Zen extension not connected (${err.code}). Is Zen running with the Zen Claude extension enabled?`));
    });
    c.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        const p = pending.get(msg.id);
        if (p) { pending.delete(msg.id); p(msg); }
      }
    });
    c.on('close', () => {
      if (conn === c) conn = null;
      buf = '';
      for (const [id, p] of pending) { pending.delete(id); p({ error: 'Connection to Zen closed (Zen quit or the extension reloaded).' }); }
    });
  });
}

async function send(tool, args = {}, timeoutMs = 60000) {
  const c = conn ?? await connect();
  const id = nextId++;
  const reply = await new Promise(resolve => {
    const t = setTimeout(() => { pending.delete(id); resolve({ error: `Timed out after ${timeoutMs / 1000}s waiting for Zen (${tool}).` }); }, timeoutMs);
    pending.set(id, msg => { clearTimeout(t); resolve(msg); });
    c.write(JSON.stringify({ id, tool, args }) + '\n');
  });
  if (reply.error) throw new Error(reply.error);
  return reply.result;
}

const text = s => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) }] });
const fail = err => ({ content: [{ type: 'text', text: String(err.message ?? err) }], isError: true });
const call = (tool, timeoutMs) => async args => {
  try { return text(await send(tool, args, timeoutMs)); } catch (e) { return fail(e); }
};

// --- tools ---
const server = new McpServer({ name: 'zen-claude', version: '0.1.0' });
const tab = z.number().int().optional().describe('Agent tab id from open_tab. Defaults to the agent tab used last.');
const ref = z.string().describe('Element ref from the latest snapshot, e.g. "e12"');

server.registerTool('open_tab', {
  description: 'Open a new agent tab in Zen and load a URL. Agent tabs share the user\'s logins, are marked as Claude\'s, and show Claude\'s cursor with a Take Over button. An agent tab closes itself after 15 minutes without a command, unless the user has control. This is the only way to get a tab: the user\'s own tabs cannot be listed or touched.',
  inputSchema: {
    url: z.string().describe('URL to load'),
    background: z.boolean().optional().describe('Open without switching to it (default false: the user can watch)'),
  },
}, call('open_tab'));

server.registerTool('navigate', {
  description: 'Load a URL in an agent tab, or go back, forward or reload. Waits for the page to load.',
  inputSchema: {
    tab,
    url: z.string().optional(),
    action: z.enum(['back', 'forward', 'reload']).optional(),
  },
}, call('navigate'));

server.registerTool('snapshot', {
  description: 'Read the agent tab: URL, title, headings, text and interactive elements with refs (e.g. [e12] button "Sign in"). Refs are valid until the next snapshot or navigation.',
  inputSchema: { tab, max_chars: z.number().int().optional().describe('Truncate output (default 15000)') },
}, call('snapshot'));

server.registerTool('click', {
  description: 'Move Claude\'s cursor to an element and click it. Waits for any navigation it starts.',
  inputSchema: { tab, ref },
}, call('click'));

server.registerTool('fill', {
  description: 'Set the value of a text field, textarea, contenteditable, select (by option value or label) or checkbox/radio ("true"/"false"). Replaces existing text.',
  inputSchema: {
    tab, ref,
    value: z.string(),
    submit: z.boolean().optional().describe('Submit the field\'s form afterwards'),
  },
}, call('fill'));

server.registerTool('press_key', {
  description: 'Press a key on the focused element (or ref): Enter (submits forms), Escape, Tab, ArrowDown, etc.',
  inputSchema: { tab, key: z.string(), ref: ref.optional() },
}, call('press_key'));

server.registerTool('scroll', {
  description: 'Scroll the agent tab by a page, to the top/bottom, or bring an element into view.',
  inputSchema: {
    tab,
    direction: z.enum(['down', 'up', 'top', 'bottom']).optional(),
    ref: ref.optional(),
  },
}, call('scroll'));

server.registerTool('wait_for', {
  description: 'Wait until text or a CSS selector appears (or disappears with gone=true) in the agent tab.',
  inputSchema: {
    tab,
    text: z.string().optional(),
    selector: z.string().optional(),
    gone: z.boolean().optional(),
    timeout_ms: z.number().int().optional().describe('Default 10000'),
  },
}, async args => {
  try { return text(await send('wait_for', args, (args.timeout_ms ?? 10000) + 5000)); } catch (e) { return fail(e); }
});

server.registerTool('screenshot', {
  description: `Capture the agent tab as PNG, without Claude's cursor or overlay. Saved to save_to or ${SHOT_DIR}; the image is also returned when small enough to view.`,
  inputSchema: {
    tab,
    full_page: z.boolean().optional().describe('Whole scrollable page instead of the viewport'),
    save_to: z.string().optional().describe('File path for the PNG'),
    scale: z.number().positive().max(4).optional().describe('Pixels per CSS pixel (default 1)'),
  },
}, async ({ save_to, ...args }) => {
  try {
    const shot = await send('screenshot', args, 90000);
    const file = save_to
      ? path.resolve(save_to.replace(/^~(?=\/|$)/, os.homedir()))
      : path.join(SHOT_DIR, `tab${shot.tab}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    const info = `Saved ${shot.width}x${shot.height} screenshot of ${shot.url} to ${file}`;
    const content = [{ type: 'text', text: info }];
    if (shot.width <= MAX_IMAGE_SIDE && shot.height <= MAX_IMAGE_SIDE) content.push({ type: 'image', data: shot.data, mimeType: 'image/png' });
    else content[0].text += ' (too large to return inline; open the file)';
    return { content };
  } catch (e) { return fail(e); }
});

server.registerTool('run_js', {
  description: 'Run JavaScript in the agent tab (page DOM, extension-isolated world) as the body of an async function; return a JSON-serialisable value. For checks that snapshot cannot express.',
  inputSchema: { tab, code: z.string() },
}, call('run_js'));

server.registerTool('hand_over', {
  description: 'Give the agent tab to the user for review or a decision, e.g. when a draft is ready or before saving, submitting, paying or deleting. Brings the tab to the front and shows your message in its bar with a reply box; you are paused until they hand it back. Then call wait_for_handback.',
  inputSchema: {
    tab,
    message: z.string().describe('Shown to the user, e.g. "Draft KVT-07 is ready. Review it, edit if needed, and tell me: save or discard?"'),
  },
}, call('hand_over'));

server.registerTool('wait_for_handback', {
  description: 'Wait until the user clicks "Hand back to Claude" in the agent tab. Returns user_message if they typed a reply in the tab: treat it as their instruction. Take a snapshot afterwards, since they may have changed the page. If it times out while the user still has control, call it again.',
  inputSchema: {
    tab,
    timeout_ms: z.number().int().positive().max(3600000).optional().describe('Default 300000 (5 minutes)'),
  },
}, async args => {
  try { return text(await send('wait_for_handback', args, (args.timeout_ms ?? 300000) + 10000)); } catch (e) { return fail(e); }
});

server.registerTool('list_tabs', {
  description: 'List Claude\'s open agent tabs (never the user\'s tabs) with URL, title and who has control.',
  inputSchema: {},
}, call('list_tabs'));

server.registerTool('close_tab', {
  description: 'Close an agent tab.',
  inputSchema: { tab },
}, call('close_tab'));

await server.connect(new StdioServerTransport());
