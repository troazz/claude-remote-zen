// Injected into agent tabs only (see background.js). Draws the overlay, Claude's
// cursor and the Take over bar, blocks the user's real input while Claude has
// control, and performs page commands with synthetic events.
(() => {
  'use strict';
  if (window.__zenClaude) return;
  window.__zenClaude = true;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- overlay UI ----------
  const CSS = `
    :host { all: initial; }
    .shield { position: fixed; inset: 0; pointer-events: auto; background: transparent; }
    .frame { position: fixed; inset: 0; pointer-events: none;
      box-shadow: inset 0 0 0 3px #d97757, inset 0 0 28px rgba(217, 119, 87, .4); }
    .bar { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      display: flex; align-items: center; gap: 12px; padding: 7px 7px 7px 16px;
      border-radius: 999px; background: #1f1e1d; color: #faf9f5;
      font: 500 13px/1.3 system-ui, sans-serif; max-width: min(720px, 92vw);
      box-shadow: 0 6px 24px rgba(0, 0, 0, .35); pointer-events: auto; }
    .bar.nudge { animation: nudge .35s ease; }
    .label { flex: 0 1 auto; }
    .reply { display: none; flex: 1 1 220px; min-width: 160px; padding: 7px 12px; border: 1px solid #4a4845;
      border-radius: 999px; background: #2b2a28; color: #faf9f5; font: 400 13px/1.2 system-ui, sans-serif; outline: none; }
    .reply::placeholder { color: #a8a49c; }
    .reply:focus-visible { border-color: #d97757; }
    :host([data-control="user"]) .reply, :host([data-asking]) .reply { display: block; }
    :host([data-asking]) .bar, :host([data-note]) .bar { flex-wrap: wrap; row-gap: 10px; width: min(560px, 92vw); box-sizing: border-box;
      padding: 14px 14px 12px 18px; border-radius: 16px; }
    :host([data-asking]) .label, :host([data-note]) .label { flex: 1 1 calc(100% - 20px); font-size: 14px; line-height: 1.45; }
    :host([data-asking]) .choices { display: flex; flex-wrap: wrap; gap: 8px; flex-basis: 100%; }
    :host([data-asking]) .choices:empty { display: none; }
    :host([data-asking]) .reply, :host([data-note]) .reply { flex: 1 1 auto; }
    .choices { display: none; }
    .choices button { background: #3a3835; color: #faf9f5; }
    .choices button:hover { background: #4a4845; }
    :host([data-control="user"]) .bar { border-radius: 18px; }
    button { flex: none; white-space: nowrap; }
    .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #d97757; animation: pulse 1.4s ease-in-out infinite; }
    button { all: unset; cursor: pointer; padding: 7px 14px; border-radius: 999px;
      background: #faf9f5; color: #1f1e1d; font: 600 13px/1.2 system-ui, sans-serif; }
    button:hover { background: #fff; }
    button:focus-visible { outline: 2px solid #d97757; outline-offset: 2px; }
    .cursor { position: fixed; left: 0; top: 0; pointer-events: none; display: flex; align-items: flex-start;
      transform: translate(-200px, -200px);
      transition: transform var(--d, 400ms) cubic-bezier(.4, 0, .2, 1); }
    .cursor svg { width: 24px; height: 24px; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .45)); }
    .cursor span { margin: 18px 0 0 -4px; padding: 2px 7px; border-radius: 6px; background: #d97757;
      color: #fff; font: 600 11px/1.4 system-ui, sans-serif; }
    .ripple { position: fixed; width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 50%;
      border: 2px solid #d97757; pointer-events: none; animation: ripple .45s ease-out forwards; }
    @keyframes ripple { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.5); opacity: 0; } }
    @keyframes pulse { 50% { opacity: .35; } }
    @keyframes nudge { 25% { transform: translateX(calc(-50% - 6px)); } 75% { transform: translateX(calc(-50% + 6px)); } }
    :host([data-control="user"]) .shield, :host([data-control="user"]) .cursor { display: none; }
    :host([data-control="user"]) .frame { box-shadow: inset 0 0 0 3px #5f8f6a; }
    :host([data-control="user"]) .dot { background: #7fb98a; animation: none; }
    @media (prefers-reduced-motion: reduce) {
      .cursor { transition: none; } .dot, .bar.nudge { animation: none; } .ripple { animation-duration: .01s; }
    }`;

  const host = document.createElement('zen-claude-ui');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; display: block;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <div class="shield"></div>
    <div class="frame"></div>
    <div class="cursor"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 8.2-6.3 1.5L9.4 19z" fill="#d97757" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span>Claude</span></div>
    <div class="bar" role="status" aria-live="polite"><span class="dot"></span><span class="label"></span><span class="choices"></span><input class="reply" type="text" aria-label="Message for Claude" placeholder="Message for Claude (optional)"><button type="button"></button></div>`;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = CSS;
    root.prepend(style);
  }
  const $ = s => root.querySelector(s);
  const bar = $('.bar'), label = $('.label'), button = $('.bar > button'), reply = $('.reply'), choicesEl = $('.choices'), cursorEl = $('.cursor');

  let control = 'agent';
  // note: Claude's message when it handed the tab over (e.g. "Draft ready, please review").
  // ask: a question Claude is waiting on ({ question, choices }); Claude keeps control.
  let asking = null;
  function setControl(c, note = null, ask = null) {
    if (control === 'released') return;
    control = c;
    asking = c === 'agent' ? ask : null;
    host.dataset.control = c;
    host.toggleAttribute('data-asking', !!asking);
    host.toggleAttribute('data-note', c === 'user' && !!note);
    label.textContent = asking ? `Claude asks: ${asking.question}`
      : c === 'agent' ? 'Claude is working in this tab' : note ? `Claude: ${note}` : 'You have control';
    button.textContent = asking ? 'Send' : c === 'agent' ? 'Take over' : 'Hand back to Claude';
    reply.placeholder = asking ? 'Your answer' : 'Message for Claude (optional)';
    choicesEl.replaceChildren(...(asking?.choices || []).map(text => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.addEventListener('click', () => sendAnswer(text));
      return b;
    }));
  }
  function sendAnswer(text) {
    browser.runtime.sendMessage({ type: 'answer', text });
    reply.value = '';
    setControl('agent');
  }
  setControl('agent');
  button.addEventListener('click', async () => {
    if (asking) {
      if (reply.value.trim()) sendAnswer(reply.value.trim()); else reply.focus();
      return;
    }
    const next = control === 'agent' ? 'user' : 'agent';
    const msg = { type: 'setControl', control: next };
    if (next === 'agent') { msg.reply = reply.value; reply.value = ''; }
    const r = await browser.runtime.sendMessage(msg);
    setControl(r?.control ?? next, r?.note);
  });
  reply.addEventListener('keydown', e => { if (e.key === 'Enter') button.click(); });
  browser.runtime.sendMessage({ type: 'getControl' }).then(r => r && setControl(r.control, r.note, r.ask), () => {});

  // Mount as soon as <html> exists and re-mount if the page removes us.
  function mount() {
    if (!document.documentElement || control === 'released') return;
    if (!host.isConnected) document.documentElement.appendChild(host);
  }
  mount();
  new MutationObserver(mount).observe(document, { childList: true, subtree: false });
  document.addEventListener('DOMContentLoaded', () => {
    mount();
    new MutationObserver(mount).observe(document.documentElement, { childList: true });
  });

  // Block the user's real input while Claude has control. Synthetic events from this
  // script are untrusted, so they pass; anything aimed at the bar passes too.
  // Only the status bar is exempt; the shield is inside the same shadow root but must block.
  function onBar(e) {
    if (e.type.startsWith('key')) return !!root.activeElement && bar.contains(root.activeElement);
    const p = e.touches?.[0] ?? e;
    if (p.clientX == null) return false;
    const r = bar.getBoundingClientRect();
    return p.clientX >= r.left && p.clientX <= r.right && p.clientY >= r.top && p.clientY <= r.bottom;
  }
  function nudge() {
    bar.classList.remove('nudge');
    void bar.offsetWidth;
    bar.classList.add('nudge');
  }
  function guard(e) {
    if (control !== 'agent' || !e.isTrusted || onBar(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'mousedown') nudge();
    if (e.type === 'keydown') { nudge(); (asking ? reply : button).focus(); } // keyboard users land on the bar
  }
  const GUARDED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick',
    'contextmenu', 'wheel', 'touchstart', 'touchmove', 'keydown', 'keypress', 'keyup'];
  for (const type of GUARDED) window.addEventListener(type, guard, { capture: true, passive: false });

  // If the extension is reloaded, updated or removed, give the page back to the user.
  browser.runtime.connect({ name: 'agent-ui' }).onDisconnect.addListener(() => {
    for (const type of GUARDED) window.removeEventListener(type, guard, { capture: true });
    control = 'released';
    restoreDialogs();
    host.remove();
  });

  // ---------- cursor ----------
  let cur = null;
  async function moveCursor(x, y) {
    if (!cur) { cur = { x: innerWidth / 2, y: innerHeight / 2 }; cursorEl.style.setProperty('--d', '0ms'); cursorEl.style.transform = `translate(${cur.x}px, ${cur.y}px)`; void cursorEl.offsetWidth; }
    const d = document.hidden || reducedMotion ? 0 : Math.round(Math.min(700, 220 + Math.hypot(x - cur.x, y - cur.y) * 0.4));
    cursorEl.style.setProperty('--d', `${d}ms`);
    cursorEl.style.transform = `translate(${x - 5}px, ${y - 3}px)`;
    cur = { x, y };
    if (d) await sleep(d + 40);
  }
  function ripple(x, y) {
    const r = document.createElement('div');
    r.className = 'ripple';
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    root.appendChild(r);
    setTimeout(() => r.remove(), 500);
  }

  // ---------- snapshot ----------
  let refs = new Map();
  let seq = 0;
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'svg', 'math', 'canvas']);
  const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton|treeitem)$/;

  function kind(el, st, parentSt) {
    const tag = el.localName, role = el.getAttribute('role');
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'hidden') return null;
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'range') return 'slider';
      if (t === 'file') return 'file';
      return 'textbox';
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'select';
    if (role && ROLES.test(role)) return role;
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    if (el.getAttribute('draggable') === 'true' || ((st.cursor === 'grab' || st.cursor === 'move') && parentSt?.cursor !== st.cursor)) return 'draggable';
    if (el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0') return 'clickable';
    if (st.cursor === 'pointer' && parentSt?.cursor !== 'pointer') return 'clickable';
    return null;
  }

  // A <label> that wraps its control would otherwise include the control's text (e.g. every <option>).
  function labelText(label) {
    const copy = label.cloneNode(true);
    copy.querySelectorAll('select, textarea, input, button').forEach(c => c.remove());
    return copy.textContent;
  }

  function nameOf(el) {
    let n = el.getAttribute('aria-label');
    if (!n && el.hasAttribute('aria-labelledby')) {
      n = el.getAttribute('aria-labelledby').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
    }
    if (!n && el.labels?.length) n = [...el.labels].map(labelText).join(' ');
    const isField = ['input', 'textarea', 'select'].includes(el.localName);
    if (!n && el.localName === 'input' && ['button', 'submit', 'reset'].includes(el.type)) n = el.value || el.type;
    if (!n && !isField) n = el.innerText;
    if (!n) n = el.getAttribute('title') || el.getAttribute('placeholder') || el.querySelector?.('img[alt]')?.alt || el.getAttribute('alt') || '';
    return clip(norm(n), 80);
  }

  function describe(el, k) {
    k = k || kind(el, getComputedStyle(el)) || el.localName;
    return `${k} "${nameOf(el)}"`;
  }

  function line(el, k, ref) {
    const parts = [`[${ref}] ${k}`];
    const name = nameOf(el);
    if (name) parts.push(`"${name}"`);
    if (k === 'link') {
      const href = el.getAttribute('href');
      if (href && !href.startsWith('javascript:')) parts.push(`-> ${clip(href, 80)}`);
    }
    if (el.localName === 'input' || el.localName === 'textarea') {
      const t = (el.type || 'text').toLowerCase();
      if (k === 'textbox' && t !== 'text' && el.localName === 'input') parts.push(`type=${t}`);
      if (k === 'textbox') parts.push(t === 'password' ? `value=${el.value ? '"••••"' : '""'}` : `value="${clip(el.value, 60)}"`);
      if (el.placeholder && el.placeholder !== name) parts.push(`placeholder="${clip(el.placeholder, 40)}"`);
      if (el.required) parts.push('required');
    }
    if (k === 'checkbox' || k === 'radio') parts.push(el.checked ? 'checked' : 'unchecked');
    if (el.getAttribute('aria-checked')) parts.push(`aria-checked=${el.getAttribute('aria-checked')}`);
    if (el.getAttribute('aria-expanded')) parts.push(`expanded=${el.getAttribute('aria-expanded')}`);
    if (k === 'select') {
      const opts = [...el.options];
      parts.push(`= "${clip(norm(el.selectedOptions[0]?.text), 40)}"`);
      parts.push(`(options: ${opts.slice(0, 12).map(o => clip(norm(o.text), 30)).join(' | ')}${opts.length > 12 ? ` | …${opts.length - 12} more` : ''})`);
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('disabled');
    return parts.join(' ');
  }

  function snapshot(max) {
    refs = new Map();
    seq = 0;
    const out = [`url: ${location.href}`, `title: ${document.title}`];
    let size = 0, truncated = false, textRun = false;
    const push = (s, isText = false) => {
      if (truncated) return;
      if (isText && textRun) out[out.length - 1] += ' ' + s;
      else out.push(s);
      textRun = isText;
      size += s.length + 1;
      if (size > max) truncated = true;
    };
    const walk = (node, parentSt, skipText) => {
      for (const child of node.childNodes) {
        if (truncated) return;
        if (child.nodeType === Node.TEXT_NODE) {
          const s = norm(child.data);
          if (!skipText && s.length > 1) push(clip(s, 200), true);
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE || child === host) continue;
        const el = child, tag = el.localName;
        if (SKIP.has(tag) || el.getAttribute('aria-hidden') === 'true') continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') continue;
        const k = skipText === 'control' ? null : kind(el, st, parentSt);
        if (k) {
          const ref = `e${++seq}`;
          refs.set(ref, el);
          push(line(el, k, ref));
          // Real controls are named by their text; a pointer-cursor container may hold more controls.
          walk(el, st, k === 'clickable' ? true : 'control');
        } else if (/^h[1-6]$/.test(tag)) {
          push(`${tag} "${clip(norm(el.innerText), 120)}"`);
          walk(el, st, true);
        } else if (tag === 'img') {
          if (el.alt) push(`img "${clip(norm(el.alt), 80)}"`);
        } else if (tag === 'iframe') {
          push(`iframe${el.src ? ` -> ${clip(el.src, 80)}` : ''} (contents not included)`);
        } else {
          walk(el, st, skipText);
        }
        if (el.shadowRoot) walk(el.shadowRoot, st, skipText);
      }
    };
    if (document.body) walk(document.body, null, false);
    const se = document.scrollingElement;
    if (se) out.splice(2, 0, `scroll: ${Math.round(se.scrollTop)} of ${Math.max(0, se.scrollHeight - se.clientHeight)}px`);
    if (truncated) out.push(`… truncated at ${max} chars; scroll or raise max_chars for more`);
    return { text: out.join('\n') };
  }

  function getRef(ref) {
    const el = refs.get(ref);
    if (!el || !el.isConnected) throw new Error(`Unknown or stale ref ${ref}. Take a new snapshot (refs reset after each snapshot and navigation).`);
    return el;
  }

  // ---------- actions ----------
  function center(el) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }

  function hitTest(x, y) {
    host.style.visibility = 'hidden';
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    host.style.visibility = '';
    return el;
  }

  const mouse = (type, x, y, extra = {}) => {
    const bubbles = !/enter|leave/.test(type);
    const init = { bubbles, cancelable: bubbles, composed: true, clientX: x, clientY: y, button: 0, ...extra };
    return type.startsWith('pointer') ? new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init }) : new MouseEvent(type, init);
  };

  async function pointAt(el) {
    const { x, y } = center(el);
    await moveCursor(x, y);
    const hit = hitTest(x, y);
    const covered = hit && hit !== el && !el.contains(hit) && !hit.contains(el) ? hit : null;
    return { x, y, target: covered ? el : hit && el.contains(hit) ? hit : el, covered };
  }

  async function click(ref) {
    return clickEl(getRef(ref), ref);
  }

  async function clickEl(el, ref) {
    const { x, y, target, covered } = await pointAt(el);
    ripple(x, y);
    for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) target.dispatchEvent(mouse(t, x, y));
    target.dispatchEvent(mouse('pointerdown', x, y, { buttons: 1 }));
    target.dispatchEvent(mouse('mousedown', x, y, { buttons: 1 }));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    target.dispatchEvent(mouse('pointerup', x, y));
    target.dispatchEvent(mouse('mouseup', x, y));
    target.click(); // HTMLElement.click() runs activation: links, submit buttons, checkboxes
    return {
      clicked: `${ref ? ref + ' ' : ''}${describe(el)}`,
      ...(covered ? { warning: `It was covered by ${describe(covered)} at that point (a dialog or banner?); clicked the element directly.` } : {}),
    };
  }

  function submitFrom(el) {
    const form = el.form || el.closest?.('form');
    if (form) { form.requestSubmit ? form.requestSubmit() : form.submit(); return 'form submitted'; }
    pressKey('Enter', el);
    return 'no form; pressed Enter';
  }

  async function fill(ref, value, submit) {
    const el = getRef(ref);
    const { x, y } = await pointAt(el);
    ripple(x, y);
    const tag = el.localName, type = (el.type || '').toLowerCase();
    let result;
    if (tag === 'select') {
      const v = norm(value).toLowerCase();
      const opts = [...el.options];
      const opt = opts.find(o => o.value === value) || opts.find(o => norm(o.text).toLowerCase() === v) || opts.find(o => norm(o.text).toLowerCase().includes(v));
      if (!opt) throw new Error(`No option matching "${value}" in ${ref}. Options: ${opts.map(o => norm(o.text)).join(' | ')}`);
      el.focus({ preventScroll: true });
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      result = `selected "${norm(opt.text)}"`;
    } else if (type === 'checkbox' || type === 'radio') {
      const want = /^(true|1|yes|on|checked)$/i.test(value.trim());
      if (el.checked !== want) el.click();
      result = el.checked ? 'checked' : 'unchecked';
    } else if (tag === 'input' || tag === 'textarea' || el.isContentEditable) {
      el.focus({ preventScroll: true });
      if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        try { el.select(); } catch {}
      }
      let ok = false;
      try { ok = document.execCommand(value ? 'insertText' : 'delete', false, value); } catch {}
      const now = el.isContentEditable ? el.innerText : el.value;
      if (!ok || norm(now) !== norm(value)) {
        // From the extension's isolated world this assignment hits the native setter,
        // so frameworks that track the value (React) still see a change on 'input'.
        if (el.isContentEditable) el.textContent = value; else el.value = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      result = type === 'password' ? 'filled (password hidden)' : `filled "${clip(value, 60)}"`;
    } else {
      throw new Error(`${ref} (${describe(el)}) is not a field. Use click.`);
    }
    const out = { [ref]: result };
    if (submit) out.submit = submitFrom(el);
    return out;
  }

  function tabbables() {
    return [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]')]
      .filter(e => e.tabIndex >= 0 && !e.disabled && e.type !== 'hidden' && e.checkVisibility?.() !== false);
  }

  function pressKey(key, target) {
    const t = target || document.activeElement || document.body;
    const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, composed: true };
    const down = new KeyboardEvent('keydown', init);
    const proceed = t.dispatchEvent(down);
    if (key.length === 1) t.dispatchEvent(new KeyboardEvent('keypress', init));
    if (proceed) {
      if (key === 'Enter') {
        if (t.localName === 'input' && t.form) t.form.requestSubmit ? t.form.requestSubmit() : t.form.submit();
        else if (t.localName === 'a' || t.localName === 'button' || t.getAttribute?.('role') === 'button') t.click();
      } else if (key === 'Tab') {
        const list = tabbables();
        const i = list.indexOf(t);
        list[(i + 1) % list.length]?.focus();
      } else if (key === ' ' && (t.localName === 'button' || t.type === 'checkbox')) {
        t.click();
      } else if (key.length === 1 && (t.localName === 'input' || t.localName === 'textarea' || t.isContentEditable)) {
        document.execCommand('insertText', false, key);
      }
    }
    t.dispatchEvent(new KeyboardEvent('keyup', init));
    return `pressed ${key} on ${t === document.body ? 'page' : describe(t)}`;
  }

  async function pressKeyCmd(key, ref) {
    let t;
    if (ref) {
      t = getRef(ref);
      const { x, y } = await pointAt(t);
      ripple(x, y);
      t.focus?.({ preventScroll: true });
    }
    return { result: pressKey(key, t) };
  }

  // The element that actually scrolls: the document, or the main scroll container of app layouts.
  function scroller() {
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollHeight > se.clientHeight + 1) return se;
    host.style.visibility = 'hidden';
    let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    host.style.visibility = '';
    for (; el && el !== document.body; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
    }
    return se;
  }

  async function scroll(direction, ref) {
    if (ref) {
      const { x, y } = center(getRef(ref));
      await moveCursor(x, y);
      return { result: `scrolled ${ref} into view` };
    }
    const s = scroller();
    const page = s.clientHeight * 0.85;
    const top = { down: s.scrollTop + page, up: s.scrollTop - page, top: 0, bottom: s.scrollHeight }[direction];
    s.scrollTo({ top, behavior: 'instant' });
    await sleep(150);
    return { scroll: `${Math.round(s.scrollTop)} of ${Math.max(0, s.scrollHeight - s.clientHeight)}px` };
  }

  async function waitFor({ text, selector, gone, timeout }) {
    const start = Date.now();
    const present = () => (selector ? !!document.querySelector(selector) : (document.body?.innerText || '').includes(text));
    while (Date.now() - start < timeout) {
      if (present() !== gone) return { waited_ms: Date.now() - start };
      await sleep(150);
    }
    throw new Error(`Timed out after ${timeout}ms waiting for ${selector ? `selector ${selector}` : `"${text}"`} to ${gone ? 'disappear' : 'appear'}.`);
  }

  async function setUiVisible(visible) {
    host.style.visibility = visible ? '' : 'hidden';
    if (!visible && !document.hidden) await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const se = document.scrollingElement || document.documentElement;
    return { scrollWidth: se.scrollWidth, scrollHeight: se.scrollHeight, innerWidth, innerHeight };
  }

  // ---------- hover & drag ----------
  let hovered = null;
  async function hover(ref) {
    const el = getRef(ref);
    const { x, y, target } = await pointAt(el);
    // Like a real pointer: out/over bubble once; leave/enter go to each ancestor exited/entered.
    const chain = n => { const a = []; for (; n; n = n.parentElement) a.push(n); return a; };
    const prev = hovered?.isConnected ? hovered : null;
    const oldChain = prev ? chain(prev) : [], newChain = chain(target);
    if (prev && prev !== target) {
      prev.dispatchEvent(mouse('pointerout', x, y));
      prev.dispatchEvent(mouse('mouseout', x, y));
      for (const n of oldChain.filter(n => !newChain.includes(n))) { n.dispatchEvent(mouse('pointerleave', x, y)); n.dispatchEvent(mouse('mouseleave', x, y)); }
    }
    if (prev !== target) {
      target.dispatchEvent(mouse('pointerover', x, y));
      target.dispatchEvent(mouse('mouseover', x, y));
      for (const n of newChain.filter(n => !oldChain.includes(n)).reverse()) { n.dispatchEvent(mouse('pointerenter', x, y)); n.dispatchEvent(mouse('mouseenter', x, y)); }
    }
    target.dispatchEvent(mouse('pointermove', x, y));
    target.dispatchEvent(mouse('mousemove', x, y));
    hovered = target;
    return { hovered: `${ref} ${describe(el)}`, note: 'Menus opened only by CSS :hover do not react to synthetic hover; click them instead.' };
  }

  function placeCursor(x, y, ms) {
    cursorEl.style.setProperty('--d', `${document.hidden || reducedMotion ? 0 : ms}ms`);
    cursorEl.style.transform = `translate(${x - 5}px, ${y - 3}px)`;
    cur = { x, y };
  }

  function refOrSelector(ref, selector, what) {
    if (ref) return getRef(ref);
    const el = selector && document.querySelector(selector);
    if (!el) throw new Error(`No ${what} element: give a ref from the snapshot or a CSS selector that matches.`);
    return el;
  }

  async function drag(fromRef, toRef, fromSel, toSel) {
    const src = refOrSelector(fromRef, fromSel, 'source'), dst = refOrSelector(toRef, toSel, 'target');
    fromRef = fromRef || fromSel;
    toRef = toRef || toSel;
    const a = center(src);
    await moveCursor(a.x, a.y);
    ripple(a.x, a.y);
    const dragSrc = src.closest('[draggable="true"]') || (src.draggable ? src : null);
    const opts = (x, y, extra) => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, ...extra });
    src.dispatchEvent(mouse('pointerdown', a.x, a.y, { buttons: 1 }));
    src.dispatchEvent(mouse('mousedown', a.x, a.y, { buttons: 1 }));
    const dt = dragSrc ? new DataTransfer() : null;
    if (dragSrc) dragSrc.dispatchEvent(new DragEvent('dragstart', opts(a.x, a.y, { dataTransfer: dt })));
    dst.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = dst.getBoundingClientRect();
    const b = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    const steps = 14;
    let over = null;
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(a.x + (b.x - a.x) * i / steps), y = Math.round(a.y + (b.y - a.y) * i / steps);
      placeCursor(x, y, 30);
      const under = hitTest(x, y) || document.body;
      if (dragSrc) {
        if (under !== over) {
          over?.dispatchEvent(new DragEvent('dragleave', opts(x, y, { dataTransfer: dt })));
          under.dispatchEvent(new DragEvent('dragenter', opts(x, y, { dataTransfer: dt })));
          over = under;
        }
        under.dispatchEvent(new DragEvent('dragover', opts(x, y, { dataTransfer: dt })));
      } else {
        under.dispatchEvent(mouse('pointermove', x, y, { buttons: 1 }));
        under.dispatchEvent(mouse('mousemove', x, y, { buttons: 1 }));
      }
      if (!document.hidden) await sleep(30);
    }
    const end = hitTest(b.x, b.y) || dst;
    if (dragSrc) {
      end.dispatchEvent(new DragEvent('drop', opts(b.x, b.y, { dataTransfer: dt })));
      dragSrc.dispatchEvent(new DragEvent('dragend', opts(b.x, b.y, { dataTransfer: dt })));
    }
    end.dispatchEvent(mouse('pointerup', b.x, b.y));
    end.dispatchEvent(mouse('mouseup', b.x, b.y));
    ripple(b.x, b.y);
    return { dragged: `${fromRef} ${describe(src)} → ${toRef} ${describe(dst)}`, mode: dragSrc ? 'html5 drag-and-drop' : 'pointer moves' };
  }

  // ---------- native dialogs ----------
  // alert/confirm/prompt would freeze the tab until dismissed by hand. While Claude has
  // control they are answered instead: alert is acknowledged; confirm/prompt take the
  // one-shot answer set with the dialog tool, else they are dismissed (never accepted
  // by default). Each dialog is reported to Claude. The user gets real dialogs.
  const dialogLog = [];
  let nextAnswer = null; // { accept, text }
  const pageWin = window.wrappedJSObject;
  const nativeDialogs = { alert: pageWin.alert, confirm: pageWin.confirm, prompt: pageWin.prompt };
  function answerDialog(type, message, defaultValue) {
    if (control !== 'agent') return nativeDialogs[type].call(pageWin, message, defaultValue);
    const a = nextAnswer;
    nextAnswer = null;
    const accept = type === 'alert' || !!a?.accept;
    const value = type === 'confirm' ? accept : type === 'prompt' ? (accept ? String(a?.text ?? defaultValue ?? '') : null) : undefined;
    dialogLog.push({
      type,
      message: clip(String(message ?? ''), 300),
      answer: type === 'alert' ? 'OK' : accept ? (type === 'prompt' ? `accepted with "${value}"` : 'accepted') : a ? 'dismissed' : 'dismissed (no answer was set; call dialog first to accept)',
    });
    return value;
  }
  for (const type of ['alert', 'confirm', 'prompt']) exportFunction((m, d) => answerDialog(type, m, d), window, { defineAs: type });
  function restoreDialogs() {
    for (const type of ['alert', 'confirm', 'prompt']) pageWin[type] = nativeDialogs[type];
  }
  function setDialogAnswer(accept, text) {
    nextAnswer = { accept: !!accept, text };
    return { next_dialog: accept ? `accept${text != null ? ` with "${text}"` : ''}` : 'dismiss' };
  }

  // ---------- page text ----------
  function pageText(selector, max) {
    const el = selector ? document.querySelector(selector) : document.body;
    if (!el) throw new Error(`No element matches ${selector}.`);
    let t = (el.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    if (t.length > max) t = `${t.slice(0, max)}\n… truncated at ${max} chars; pass a selector or raise max_chars`;
    return { text: `url: ${location.href}\ntitle: ${document.title}\n\n${t}` };
  }

  // ---------- custom dropdowns ----------
  const OPTION_SEL = '[role="option"], .select2-results__option, .dropdown-item, [role="menuitem"], .ts-dropdown .option, .choices__item--choice, .chosen-results li';
  const visibleOptions = () => [...document.querySelectorAll(OPTION_SEL)]
    .filter(o => o.getBoundingClientRect().height > 0 && o.checkVisibility?.() !== false);
  function matchOption(opts, wanted) {
    const w = norm(wanted).toLowerCase();
    return opts.find(o => norm(o.innerText).toLowerCase() === w) || opts.find(o => norm(o.innerText).toLowerCase().includes(w));
  }
  async function choose(ref, option) {
    const el = getRef(ref);
    if (el.localName === 'select') return fill(ref, option, false);
    await clickEl(el, ref);
    let found;
    for (let i = 0; i < 20 && !(found = matchOption(visibleOptions(), option)); i++) {
      if (i === 3) {
        // Searchable lists (Select2, Tom Select…) may only render matches after typing.
        const a = document.activeElement;
        const search = a?.matches?.('input:not([type=hidden]), textarea') ? a
          : document.querySelector('.select2-container--open .select2-search__field, input[aria-expanded="true"]');
        if (search) {
          search.focus();
          if (!document.execCommand('insertText', false, option)) {
            search.value = option;
            search.dispatchEvent(new InputEvent('input', { bubbles: true, data: option, inputType: 'insertText' }));
          }
          search.dispatchEvent(new KeyboardEvent('keyup', { key: option.slice(-1), bubbles: true }));
        }
      }
      await sleep(150);
    }
    if (!found) {
      const names = visibleOptions().slice(0, 25).map(o => norm(o.innerText)).filter(Boolean);
      throw new Error(`No option matching "${option}". Visible options: ${names.join(' | ') || 'none (the list did not open; try click then snapshot)'}`);
    }
    await clickEl(found);
    return { chosen: norm(found.innerText) };
  }

  // ---------- file upload ----------
  async function upload(ref, selector, files) {
    let input;
    if (ref) {
      const el = getRef(ref);
      input = el.matches('input[type=file]') ? el
        : el.querySelector?.('input[type=file]') || el.control || (el.htmlFor && document.getElementById(el.htmlFor));
    } else if (selector) {
      input = document.querySelector(selector);
    } else {
      const all = document.querySelectorAll('input[type=file]');
      if (all.length !== 1) throw new Error(`${all.length} file inputs on the page; pass ref or selector.`);
      input = all[0];
    }
    if (!input?.matches?.('input[type=file]')) throw new Error('That is not a file input (or a label/button containing one).');
    if (files.length > 1 && !input.multiple) throw new Error('This file input accepts one file.');
    if (input.getBoundingClientRect().width > 0 && input.checkVisibility?.() !== false) {
      const { x, y } = await pointAt(input);
      ripple(x, y);
    }
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.type }));
    }
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { uploaded: files.map(f => f.name), to: describe(input) };
  }

  // ---------- command dispatch ----------
  const handlers = {
    ping: () => ({ ok: true }),
    state: m => { setControl(m.control, m.note, m.ask); if ((m.control === 'user' && m.note) || m.ask) reply.focus(); return { ok: true }; },
    snapshot: m => snapshot(m.max),
    click: m => click(m.ref),
    fill: m => fill(m.ref, m.value, m.submit),
    press_key: m => pressKeyCmd(m.key, m.ref),
    scroll: m => scroll(m.direction, m.ref),
    wait_for: m => waitFor(m),
    ui: m => setUiVisible(m.visible),
    text: m => pageText(m.selector, m.max),
    choose: m => choose(m.ref, m.option),
    upload: m => upload(m.ref, m.selector, m.files),
    dialog: m => setDialogAnswer(m.accept, m.text),
    hover: m => hover(m.ref),
    drag: m => drag(m.from_ref, m.to_ref, m.from_selector, m.to_selector),
  };
  const QUIET = new Set(['ping', 'state']);
  browser.runtime.onMessage.addListener(msg => {
    const fn = handlers[msg?.cmd];
    if (!fn) return;
    return Promise.resolve().then(() => fn(msg))
      .catch(e => ({ error: e?.message || String(e) }))
      .then(r => {
        // Report dialogs the page raised since the last command along with this reply.
        if (dialogLog.length && !QUIET.has(msg.cmd) && r && typeof r === 'object') r.dialogs = dialogLog.splice(0);
        return r;
      });
  });
})();
