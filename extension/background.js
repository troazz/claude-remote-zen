// Owns the set of agent tabs and executes commands from the native host.
// Invariant: every command resolves its tab through agentTab(), which refuses any
// tab this extension did not open (or that was not opened from one of its tabs).
// Nothing here enumerates the user's tabs.
'use strict';

const HOST = 'zen_claude_bridge';
const agentTabs = new Map(); // tabId -> { control: 'agent' | 'user', note: string|null, ask: {question, choices}|null, lastActive: ms }
const handbackWaiters = new Map(); // tabId -> Set of resolve(reason)
const answerWaiters = new Map(); // tabId -> resolve(answer) for a pending ask
const groupByWindow = new Map(); // windowId -> tab group id
let lastTab = null;

// --- native host connection ---
let retryMs = 1000;
function connect() {
  const port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener(async msg => {
    retryMs = 1000;
    let reply;
    try { reply = { id: msg.id, result: await run(msg.tool, msg.args || {}) }; }
    catch (e) { reply = { id: msg.id, error: e?.message || String(e) }; }
    try { port.postMessage(reply); } catch {}
  });
  port.onDisconnect.addListener(p => {
    console.warn('zen-claude: native host disconnected:', p.error?.message);
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 30000);
  });
}
connect();

// --- agent tab bookkeeping ---
function agentTab(id, { acting = true } = {}) {
  const tabId = id ?? lastTab;
  if (tabId == null) throw new Error('No agent tab yet. Open one with open_tab.');
  const t = agentTabs.get(tabId);
  if (!t) throw new Error(`Tab ${tabId} is not an agent tab. Claude can only use tabs it opened with open_tab.`);
  t.lastActive = Date.now();
  if (acting && t.control === 'user') {
    throw new Error(`user_has_control: the user took over tab ${tabId}. Wait until they click "Hand back to Claude", then retry.`);
  }
  lastTab = tabId;
  return tabId;
}

// Tabs opened from an agent tab (popups, target=_blank) and native dialogs the page
// raised, since the last command; both are reported with the command's result.
let openedSinceCommand = [];
let dialogsSinceCommand = [];
const uploadChunks = new Map(); // upload id -> [base64 chunk, ...]

async function adopt(tab, { select = true } = {}) {
  agentTabs.set(tab.id, { control: 'agent', note: null, ask: null, lastActive: Date.now() });
  if (select) lastTab = tab.id;
  return markTab(tab);
}

// Put agent tabs in an orange "Claude" tab group so they stand out in the tab list.
async function markTab(tab) {
  if (!browser.tabs.group) return 'none: tab groups unsupported';
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = groupByWindow.get(tab.windowId);
    try {
      const groupId = await browser.tabs.group(existing != null
        ? { tabIds: [tab.id], groupId: existing }
        : { tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
      if (groupId !== existing) {
        groupByWindow.set(tab.windowId, groupId);
        await browser.tabGroups.update(groupId, { title: 'Claude', color: 'orange' });
      }
      return 'Claude tab group';
    } catch (e) {
      groupByWindow.delete(tab.windowId); // the user may have closed or ungrouped it
      if (attempt) return `none: ${e?.message || e}`;
    }
  }
}

// Close agent tabs Claude has left idle. A tab the user controls is never closed:
// they may be reviewing it, and the clock restarts when they hand it back.
const IDLE_CLOSE_MS = 15 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, t] of agentTabs) {
    if (t.control === 'agent' && !t.ask && now - t.lastActive > IDLE_CLOSE_MS) browser.tabs.remove(id).catch(() => {});
  }
}, 60 * 1000);

browser.tabs.onCreated.addListener(tab => {
  if (tab.openerTabId != null && agentTabs.has(tab.openerTabId)) { // popups and target=_blank
    openedSinceCommand.push(tab.id);
    adopt(tab, { select: false });
  }
});
browser.tabs.onRemoved.addListener(id => {
  agentTabs.delete(id);
  resolveHandback(id, 'closed');
  answerWaiters.get(id)?.(null);
  if (lastTab === id) lastTab = null;
});

// The page UI is injected into agent tabs only, on every top-level navigation.
browser.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (frameId === 0 && agentTabs.has(tabId)) inject(tabId).catch(() => {});
});
const inject = tabId => browser.tabs.executeScript(tabId, { file: '/agent.js', runAt: 'document_start', frameId: 0 });

// The page UI holds a port open so it can remove itself when the extension goes away.
// Without a listener Firefox closes the port at once and the overlay would vanish.
browser.runtime.onConnect.addListener(port => {
  if (port.name !== 'agent-ui' || !agentTabs.has(port.sender?.tab?.id)) port.disconnect();
});

// Control of a tab passes between Claude ('agent') and the user ('user'). The note is
// Claude's message shown in the bar when it handed the tab over for review.
function setControl(tabId, control, note = null, reply = null) {
  const t = agentTabs.get(tabId);
  if (!t) return;
  t.control = control;
  t.note = control === 'user' ? note : null;
  t.lastActive = Date.now();
  if (control === 'agent') resolveHandback(tabId, 'handed_back', reply);
  pushState(tabId);
}

function pushState(tabId) {
  const t = agentTabs.get(tabId);
  if (t) browser.tabs.sendMessage(tabId, { cmd: 'state', control: t.control, note: t.note, ask: t.ask }, { frameId: 0 }).catch(() => {});
}

function resolveHandback(tabId, reason, reply = null) {
  const waiters = handbackWaiters.get(tabId);
  if (!waiters) return;
  handbackWaiters.delete(tabId);
  for (const resolve of waiters) resolve({ reason, reply });
}

// Messages from the page UI (Take over / Hand back).
browser.runtime.onMessage.addListener((msg, sender) => {
  const id = sender.tab?.id;
  const t = agentTabs.get(id);
  if (!t) return;
  if (msg.type === 'getControl') return Promise.resolve({ control: t.control, note: t.note, ask: t.ask });
  if (msg.type === 'answer' && t.ask) {
    t.ask = null;
    t.lastActive = Date.now();
    answerWaiters.get(id)?.(String(msg.text ?? ''));
    pushState(id);
    return Promise.resolve({ ok: true });
  }
  if (msg.type === 'setControl' && (msg.control === 'agent' || msg.control === 'user')) {
    setControl(id, msg.control, null, typeof msg.reply === 'string' ? msg.reply.trim() || null : null);
    return Promise.resolve({ control: t.control, note: t.note });
  }
});

// --- talking to the page ---
async function page(tabId, msg, { navigates = false } = {}) {
  try {
    await browser.tabs.sendMessage(tabId, { cmd: 'ping' }, { frameId: 0 });
  } catch {
    try { await inject(tabId); } catch (e) {
      throw new Error(`This page can't be controlled (${e?.message}). Browser pages such as about: and addons.mozilla.org block extensions.`);
    }
  }
  let r;
  try {
    r = await browser.tabs.sendMessage(tabId, msg, { frameId: 0 });
  } catch (e) {
    if (navigates) return { note: 'The page navigated before replying.' };
    throw e;
  }
  if (r?.dialogs) dialogsSinceCommand.push(...r.dialogs);
  if (r?.error) throw new Error(r.error);
  return r;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Wait for a load the last action may have started.
async function settle(tabId, timeoutMs = 30000) {
  await sleep(350);
  await new Promise(resolve => {
    let timer;
    const done = () => { clearTimeout(timer); browser.tabs.onUpdated.removeListener(onUpd); resolve(); };
    const onUpd = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    browser.tabs.onUpdated.addListener(onUpd);
    timer = setTimeout(done, timeoutMs);
    browser.tabs.get(tabId).then(t => { if (t.status === 'complete') done(); }, done);
  });
}

async function info(tabId) {
  const t = await browser.tabs.get(tabId);
  return { tab: tabId, url: t.url, title: t.title, control: agentTabs.get(tabId)?.control };
}

// PNG width/height live at bytes 16..24 of the IHDR chunk.
function pngSize(b64) {
  const bytes = atob(b64.slice(0, 44));
  const u32 = o => ((bytes.charCodeAt(o) << 24) | (bytes.charCodeAt(o + 1) << 16) | (bytes.charCodeAt(o + 2) << 8) | bytes.charCodeAt(o + 3)) >>> 0;
  return { width: u32(16), height: u32(20) };
}

// --- commands ---
const tools = {
  async open_tab({ url, background }) {
    if (!url) throw new Error('url is required');
    const step = (name, p) => p.catch(e => { throw new Error(`${name}: ${e?.message || e}`); });
    // Zen sometimes rejects an active create ("unexpected error"); a background create
    // followed by activation works in that state.
    const tab = await step('tabs.create', browser.tabs.create({ url, active: !background }).catch(async e => {
      if (background) throw e;
      const t = await browser.tabs.create({ url, active: false });
      await browser.tabs.update(t.id, { active: true });
      return t;
    }));
    const marker = await step('adopt', adopt(tab));
    await step('settle', settle(tab.id));
    return { ...(await step('info', info(tab.id))), marker };
  },

  async navigate({ tab, url, action }) {
    const id = agentTab(tab);
    if (url) await browser.tabs.update(id, { url });
    else if (action === 'back') await browser.tabs.goBack(id);
    else if (action === 'forward') await browser.tabs.goForward(id);
    else if (action === 'reload') await browser.tabs.reload(id);
    else throw new Error('Give url or action.');
    await settle(id);
    return info(id);
  },

  async snapshot({ tab, max_chars }) {
    const id = agentTab(tab);
    return (await page(id, { cmd: 'snapshot', max: max_chars ?? 15000 })).text;
  },

  async click({ tab, ref }) {
    const id = agentTab(tab);
    const r = await page(id, { cmd: 'click', ref }, { navigates: true });
    await settle(id);
    return { ...r, ...(await info(id)) };
  },

  async fill({ tab, ref, value, submit }) {
    const id = agentTab(tab);
    const r = await page(id, { cmd: 'fill', ref, value: String(value ?? ''), submit: !!submit }, { navigates: !!submit });
    if (submit) await settle(id);
    return { ...r, ...(submit ? await info(id) : {}) };
  },

  async press_key({ tab, key, ref }) {
    const id = agentTab(tab);
    const r = await page(id, { cmd: 'press_key', key, ref }, { navigates: true });
    await settle(id);
    return { ...r, ...(await info(id)) };
  },

  async scroll({ tab, direction, ref }) {
    const id = agentTab(tab);
    return page(id, { cmd: 'scroll', direction: direction ?? 'down', ref });
  },

  async wait_for({ tab, text, selector, gone, timeout_ms }) {
    const id = agentTab(tab);
    if (!text && !selector) throw new Error('Give text or selector.');
    return page(id, { cmd: 'wait_for', text, selector, gone: !!gone, timeout: timeout_ms ?? 10000 });
  },

  async screenshot({ tab, full_page, scale }) {
    const id = agentTab(tab);
    const dims = await page(id, { cmd: 'ui', visible: false });
    let dataUrl;
    try {
      const opts = { format: 'png', scale: scale ?? 1 };
      if (full_page) opts.rect = { x: 0, y: 0, width: dims.scrollWidth, height: Math.min(dims.scrollHeight, 32000) };
      dataUrl = await browser.tabs.captureTab(id, opts);
    } finally {
      await page(id, { cmd: 'ui', visible: true }).catch(() => {});
    }
    const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
    return { tab: id, url: (await browser.tabs.get(id)).url, data, ...pngSize(data) };
  },

  async run_js({ tab, code }) {
    const id = agentTab(tab);
    const wrapped = `(async () => {\n${code}\n})().then(v => ({ ok: JSON.stringify(v === undefined ? null : v) }), e => ({ err: String(e) + (e && e.stack ? '\\n' + e.stack : '') }))`;
    const [r] = await browser.tabs.executeScript(id, { code: wrapped, frameId: 0 });
    if (r?.err) throw new Error(r.err);
    return r?.ok ? JSON.parse(r.ok) : null;
  },

  async text({ tab, selector, max_chars }) {
    const id = agentTab(tab);
    return (await page(id, { cmd: 'text', selector, max: max_chars ?? 20000 })).text;
  },

  async choose({ tab, ref, option }) {
    const id = agentTab(tab);
    const r = await page(id, { cmd: 'choose', ref, option: String(option ?? '') }, { navigates: true });
    await settle(id);
    return r;
  },

  async dialog({ tab, accept, text }) {
    const id = agentTab(tab);
    return page(id, { cmd: 'dialog', accept: !!accept, text });
  },

  // Files arrive in chunks: messages from the native host are capped at 1 MB.
  upload_chunk({ id, data }) {
    if (!uploadChunks.has(id)) uploadChunks.set(id, []);
    uploadChunks.get(id).push(data);
    return { received: uploadChunks.get(id).length };
  },

  async upload({ tab, ref, selector, files }) {
    const assembled = (files || []).map(f => ({ name: f.name, type: f.type, data: (uploadChunks.get(f.upload_id) || []).join('') }));
    for (const f of files || []) uploadChunks.delete(f.upload_id);
    const id = agentTab(tab);
    if (!assembled.length) throw new Error('No files given.');
    return page(id, { cmd: 'upload', ref, selector, files: assembled });
  },

  async hover({ tab, ref }) {
    const id = agentTab(tab);
    return page(id, { cmd: 'hover', ref });
  },

  async drag({ tab, from_ref, to_ref, from_selector, to_selector }) {
    const id = agentTab(tab);
    const r = await page(id, { cmd: 'drag', from_ref, to_ref, from_selector, to_selector }, { navigates: true });
    await settle(id);
    return r;
  },

  // Download with the user's cookies: a URL, or click a ref that starts a download.
  async download({ tab, url, ref, timeout_ms }) {
    const id = agentTab(tab);
    const timeout = timeout_ms ?? 120000;
    let dlId;
    if (url) {
      const base = (await browser.tabs.get(id)).url;
      dlId = await browser.downloads.download({ url: new URL(url, base).href, saveAs: false, conflictAction: 'uniquify' });
    } else if (ref) {
      const created = new Promise(resolve => {
        const onCreated = item => { browser.downloads.onCreated.removeListener(onCreated); clearTimeout(t); resolve(item.id); };
        const t = setTimeout(() => { browser.downloads.onCreated.removeListener(onCreated); resolve(null); }, 15000);
        browser.downloads.onCreated.addListener(onCreated);
      });
      await page(id, { cmd: 'click', ref }, { navigates: true });
      dlId = await created;
      if (dlId == null) throw new Error('Clicking did not start a download within 15s.');
    } else {
      throw new Error('Give url or ref.');
    }
    const state = await new Promise(resolve => {
      let timer;
      const done = st => { clearTimeout(timer); browser.downloads.onChanged.removeListener(onChanged); resolve(st); };
      const onChanged = d => {
        if (d.id !== dlId || !d.state) return;
        if (d.state.current === 'complete') done('complete');
        else if (d.state.current === 'interrupted') done(`interrupted (${d.error?.current || 'unknown error'})`);
      };
      browser.downloads.onChanged.addListener(onChanged);
      timer = setTimeout(() => done('timeout'), timeout);
      browser.downloads.search({ id: dlId }).then(([d]) => {
        if (d?.state === 'complete') done('complete');
        else if (d?.state === 'interrupted') done(`interrupted (${d.error || 'unknown error'})`);
      });
    });
    const [item] = await browser.downloads.search({ id: dlId });
    if (state !== 'complete') throw new Error(`Download ${state}: ${item?.url}`);
    return { path: item.filename, bytes: item.fileSize > 0 ? item.fileSize : item.bytesReceived, mime: item.mime, url: item.finalUrl || item.url };
  },

  // Ask the user a question in the agent tab's bar; Claude keeps control meanwhile.
  async ask({ tab, question, choices, timeout_ms }) {
    const id = agentTab(tab);
    const t = agentTabs.get(id);
    if (!question) throw new Error('question is required');
    t.ask = { question, choices: (choices || []).slice(0, 6) };
    pushState(id);
    await browser.tabs.update(id, { active: true });
    const start = Date.now();
    const answer = await new Promise(resolve => {
      const timer = setTimeout(() => resolve(undefined), timeout_ms ?? 600000);
      answerWaiters.set(id, a => { clearTimeout(timer); answerWaiters.delete(id); resolve(a); });
    });
    answerWaiters.delete(id);
    const waited_ms = Date.now() - start;
    if (answer === null) return { answered: false, closed: true, waited_ms };
    if (answer === undefined) {
      t.ask = null;
      pushState(id);
      return { answered: false, waited_ms, note: 'No answer in time; the question was removed.' };
    }
    return { answered: true, answer, waited_ms };
  },

  async hand_over({ tab, message }) {
    const id = agentTab(tab);
    setControl(id, 'user', message || 'Claude is waiting for you');
    await browser.tabs.update(id, { active: true });
    return { ...(await info(id)), note: 'The user now has control. Call wait_for_handback to continue after they hand it back.' };
  },

  async wait_for_handback({ tab, timeout_ms }) {
    const id = agentTab(tab, { acting: false });
    if (agentTabs.get(id).control === 'agent') return { handed_back: true, ...(await info(id)) };
    const timeout = timeout_ms ?? 300000;
    const start = Date.now();
    const { reason, reply } = await new Promise(resolve => {
      if (!handbackWaiters.has(id)) handbackWaiters.set(id, new Set());
      const waiters = handbackWaiters.get(id);
      const done = r => { clearTimeout(timer); waiters.delete(done); resolve(r); };
      const timer = setTimeout(() => done({ reason: 'timeout' }), timeout);
      waiters.add(done);
    });
    const waited_ms = Date.now() - start;
    if (reason === 'closed') return { handed_back: false, closed: true, waited_ms, note: `The user closed tab ${id}.` };
    if (reason === 'timeout') return { handed_back: false, waited_ms, note: 'Still with the user. Call wait_for_handback again to keep waiting.' };
    return {
      handed_back: true, waited_ms, ...(await info(id)),
      user_message: reply,
      note: reply ? 'The user replied in the tab; follow user_message. Take a snapshot first: they may have changed the page.' : 'Take a snapshot: the user may have changed the page.',
    };
  },

  async list_tabs() {
    return Promise.all([...agentTabs.keys()].map(info));
  },

  async close_tab({ tab }) {
    const id = agentTab(tab);
    await browser.tabs.remove(id);
    return { closed: id };
  },
};

async function run(tool, args) {
  const fn = tools[tool];
  if (!fn) throw new Error(`Unknown tool ${tool}`);
  openedSinceCommand = [];
  dialogsSinceCommand = [];
  let result = await fn(args);
  if (typeof result === 'object' && result) delete result.dialogs;
  const extra = {};
  if (openedSinceCommand.length) {
    extra.opened_tabs = openedSinceCommand;
    extra.note = `Opened new agent tab(s) ${openedSinceCommand.join(', ')}; pass tab to use them.`;
  }
  if (dialogsSinceCommand.length) extra.dialogs = dialogsSinceCommand;
  if (!Object.keys(extra).length) return result;
  return typeof result === 'string' ? `${result}\n${JSON.stringify(extra, null, 2)}` : { ...result, ...extra };
}
