/* Skype Archive — offline viewer for a converted Skype Classic main.db.
   Data lives only in this device's IndexedDB; nothing is sent anywhere. */
'use strict';

const $ = (sel) => document.querySelector(sel);
const DB_NAME = 'skype-archive';
const CHUNK = 160;          // messages rendered per load step
const MAX_RENDERED = 700;   // prune DOM beyond this many messages
const EDGE = 1600;          // px from an edge that triggers loading more
const GROUP_GAP = 300;      // seconds between messages that starts a new bubble group

/* ---------------- IndexedDB ---------------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      if (!d.objectStoreNames.contains('convs')) d.createObjectStore('convs');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function txDone(t) { return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Transaction aborted')); }); }
async function idbGet(store, key) { const d = await db(); return reqP(d.transaction(store).objectStore(store).get(key)); }
async function idbClear() {
  const d = await db(); const t = d.transaction(['meta', 'convs'], 'readwrite');
  t.objectStore('meta').clear(); t.objectStore('convs').clear(); return txDone(t);
}

/* ---------------- helpers ---------------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const fmtShort = new Intl.DateTimeFormat(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
const fmtMonth = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short' });
const fmtFull = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const dayKey = (ts) => { const d = new Date(ts * 1000); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate(); };
const isoDate = (ts) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const COLORS = ['#ff9f0a', '#30d158', '#64d2ff', '#bf5af2', '#ff375f', '#5e5ce6', '#ffd60a', '#ac8e68', '#0a84ff', '#ff6961', '#40c8e0', '#34c759'];
function initials(name) {
  const parts = String(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '#';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* Allow only the small set of tags the converter produces. */
const ALLOWED = new Set(['A', 'B', 'I', 'S', 'U', 'BLOCKQUOTE', 'DIV', 'SPAN', 'MARK']);
function sanitizeInto(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) {
        if (!ALLOWED.has(child.tagName)) { walk(child); child.replaceWith(...child.childNodes); continue; }
        for (const a of [...child.attributes]) {
          const ok = (a.name === 'class' || a.name === 'title') ||
            (child.tagName === 'A' && (a.name === 'href' ? /^(https?:|mailto:)/i.test(a.value) : a.name === 'target' || a.name === 'rel'));
          if (!ok) child.removeAttribute(a.name);
        }
        if (child.tagName === 'A') { child.target = '_blank'; child.rel = 'noopener noreferrer'; }
        walk(child);
      } else if (child.nodeType !== 3) child.remove();
    }
  };
  walk(tpl.content);
  el.appendChild(tpl.content);
}
function linkify(text) {
  return esc(text).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
}
function markText(root, q) {
  if (!q) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('.meta,.qh') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const f = fold(n.data);
    // Folding can change string length for some characters; only mark when it doesn't.
    if (f.length !== n.data.length) continue;
    let idx = f.indexOf(q); if (idx < 0) continue;
    const frag = document.createDocumentFragment(); let last = 0;
    while (idx >= 0) {
      frag.append(n.data.slice(last, idx));
      const m = document.createElement('mark'); m.textContent = n.data.slice(idx, idx + q.length); frag.append(m);
      last = idx + q.length; idx = f.indexOf(q, last);
    }
    frag.append(n.data.slice(last)); n.replaceWith(frag);
  }
}
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,12}$/u;

/* ---------------- state ---------------- */
const S = {
  meta: null,            // {me, meName, convs, total, created}
  convById: new Map(),
  cache: new Map(),      // conversation id -> record (small LRU)
  chat: null,
  listScroll: 0,
  globalQ: '',
};

/* ---------------- theme ---------------- */
function getTheme() { try { return localStorage.getItem('theme') || 'auto'; } catch { return 'auto'; } }
function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  for (const b of document.querySelectorAll('#theme-seg button')) b.classList.toggle('on', b.dataset.theme === t);
}
function setTheme(t) { try { localStorage.setItem('theme', t); } catch {} applyTheme(t); }

/* ---------------- views ---------------- */
function show(view) {
  for (const v of ['welcome', 'list', 'chat']) $('#view-' + v).hidden = v !== view;
}

/* ---------------- import ---------------- */
async function readArchive(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let text;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This iOS version is too old to unpack the archive (needs iOS 16.4 or newer).');
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder().decode(buf);
  }
  const data = JSON.parse(text);
  if (!data || data.v !== 1 || !Array.isArray(data.convs) || !data.msgs) throw new Error('This file is not a Skype Archive export.');
  return data;
}

async function importFile(file) {
  const prog = $('#import-progress'), bar = prog.querySelector('.bar'), label = prog.querySelector('.label');
  const err = $('#import-error');
  show('welcome'); $('#sheet').hidden = true;
  err.hidden = true; prog.hidden = false; bar.style.width = '3%'; label.textContent = 'Reading file…';
  try {
    const data = await readArchive(file);
    label.textContent = 'Saving to this device…'; bar.style.width = '10%';
    await idbClear();
    const d = await db();
    const ids = Object.keys(data.msgs);
    const BATCH = 60;
    for (let i = 0; i < ids.length; i += BATCH) {
      const t = d.transaction('convs', 'readwrite'); const st = t.objectStore('convs');
      for (const id of ids.slice(i, i + BATCH)) st.put(data.msgs[id], Number(id));
      await txDone(t);
      bar.style.width = (10 + 85 * Math.min(1, (i + BATCH) / ids.length)).toFixed(1) + '%';
    }
    const meta = { v: data.v, me: data.me, meName: data.meName, created: data.created, total: data.total, convs: data.convs, imported: Date.now() };
    const t = d.transaction('meta', 'readwrite'); t.objectStore('meta').put(meta, 'meta'); await txDone(t);
    bar.style.width = '100%'; label.textContent = 'Done';
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
    S.cache.clear();
    prog.hidden = true;
    await loadMeta();
    toast(`Imported ${meta.total.toLocaleString()} messages`);
    location.hash = '';
    route();
  } catch (e) {
    console.error(e);
    prog.hidden = true; err.textContent = 'Import failed: ' + (e && e.message || e); err.hidden = false;
  }
}

/* ---------------- conversation list ---------------- */
async function loadMeta() {
  S.meta = (await idbGet('meta', 'meta')) || null;
  S.convById.clear();
  if (!S.meta) return;
  for (const c of S.meta.convs) {
    S.convById.set(c.id, c);
    c._hay = fold([c.name, c.user, ...(c.members || []).flat()].join(' '));
  }
  renderList();
}

function avatarHTML(c) {
  const color = COLORS[Math.abs(c.id) % COLORS.length];
  const inner = c.group
    ? '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M9 11a4 4 0 110-8 4 4 0 010 8zm8 0a3 3 0 110-6 3 3 0 010 6zM1 20c0-3.3 3.6-6 8-6s8 2.7 8 6v1H1v-1zm17 1v-1c0-1.7-.6-3.2-1.7-4.4C20 15.3 23 17.3 23 20v1h-5z"/></svg>'
    : esc(initials(c.name));
  return `<div class="avatar" style="background:${color}">${inner}</div>`;
}

function renderList() {
  const ul = $('#conv-list');
  ul.innerHTML = S.meta.convs.map((c) => `
    <li class="conv" data-id="${c.id}">
      ${avatarHTML(c)}
      <div class="conv-main">
        <div class="conv-top"><span class="conv-name">${esc(c.name)}</span><span class="conv-date">${fmtShort.format(c.last * 1000)}</span></div>
        <div class="conv-user">${c.group ? `Group · ${(c.members || []).length + 1} people` : '@' + esc(c.user)} · ${c.n.toLocaleString()} msgs</div>
        <div class="conv-prev">${esc(c.preview || '')}</div>
      </div>
    </li>`).join('');
  $('#list-footer').textContent = `${S.meta.convs.length.toLocaleString()} conversations · ${S.meta.total.toLocaleString()} messages`;
  filterList();
}

function filterList() {
  const q = fold($('#list-search').value.trim());
  let shown = 0;
  for (const li of $('#conv-list').children) {
    const c = S.convById.get(Number(li.dataset.id));
    const ok = !q || c._hay.includes(q);
    li.hidden = !ok; if (ok) shown++;
    // Conversations whose own name or username matches rank above ones that only match a member.
    li.style.order = q && !fold(c.name + ' ' + c.user).includes(q) ? 1 : 0;
  }
  $('#list-empty').hidden = shown > 0 || !!q;
  const row = $('#global-search-row');
  row.hidden = !q;
  if (q) row.innerHTML = `<button id="btn-global">Search all messages for “${esc($('#list-search').value.trim())}”</button>`;
  if (!q) { $('#global-results').hidden = true; $('#conv-list').hidden = false; }
  $('#list-empty').hidden = !(q && shown === 0);
  $('#list-empty').textContent = 'No conversation names match. Try searching all messages.';
}

async function globalSearch(raw) {
  const q = fold(raw.trim()); if (!q) return;
  const box = $('#global-results');
  box.hidden = false; $('#conv-list').hidden = true; $('#list-empty').hidden = true;
  box.innerHTML = '<div class="result-count">Searching every conversation…</div>';
  await new Promise((r) => setTimeout(r, 30));
  const d = await db();
  const hits = []; let total = 0; const LIMIT = 500;
  // Walk conversations with a cursor so we never hold the whole archive in memory at once.
  await new Promise((resolve, reject) => {
    const req = d.transaction('convs').objectStore('convs').openCursor();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cur = req.result; if (!cur) return resolve();
      const id = cur.key, rec = cur.value, m = rec.m;
      for (let i = m.length - 1; i >= 0; i--) {
        if (fold(m[i][3]).includes(q)) { total++; if (hits.length < LIMIT) hits.push([id, i, m[i][0], rec.au[m[i][1]][1], m[i][3]]); }
      }
      cur.continue();
    };
  });
  hits.sort((a, b) => b[2] - a[2]);
  if (!total) { box.innerHTML = '<div class="result-count">No messages found.</div>'; return; }
  box.innerHTML = `<div class="result-count">${total.toLocaleString()} message${total === 1 ? '' : 's'} found${total > LIMIT ? ` · showing ${LIMIT} newest` : ''}</div>` +
    hits.map(([id, i, ts, who, text]) => {
      const c = S.convById.get(id);
      return `<div class="result" data-id="${id}" data-i="${i}">
        <div class="rh"><b>${esc(c ? c.name : id)}</b><span>${fmtShort.format(ts * 1000)}</span></div>
        <div class="rt">${esc(who)}: ${snippet(text, q)}</div></div>`;
    }).join('');
  S.globalQ = raw.trim();
}

function snippet(text, q) {
  const f = fold(text); let i = f.indexOf(q);
  if (f.length !== text.length || i < 0) return esc(text.slice(0, 160));
  const start = Math.max(0, i - 50);
  const pre = (start ? '…' : '') + text.slice(start, i);
  return esc(pre) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length, i + q.length + 110));
}

/* ---------------- chat view ---------------- */
async function loadConv(id) {
  if (S.cache.has(id)) { const r = S.cache.get(id); S.cache.delete(id); S.cache.set(id, r); return r; }
  const rec = await idbGet('convs', id);
  if (!rec) return null;
  S.cache.set(id, rec);
  while (S.cache.size > 3) S.cache.delete(S.cache.keys().next().value);
  return rec;
}

async function openChat(id, opts = {}) {
  const c = S.convById.get(id);
  if (!c) { location.hash = ''; return; }
  show('chat');
  if (!S.chat || S.chat.id !== id) {
    $('#chat-loading').hidden = false;
    $('#messages').innerHTML = '';
    $('#chat-name').textContent = c.name;
    $('#chat-sub').textContent = `${c.group ? 'Group' : '@' + c.user} · ${c.n.toLocaleString()} messages · ${fmtMonth.format(c.first * 1000)} – ${fmtMonth.format(c.last * 1000)}`;
    closeSearch(true);
    await new Promise((r) => setTimeout(r, 16));
    const rec = await loadConv(id);
    $('#chat-loading').hidden = true;
    if (!rec) { toast('Conversation not found'); return; }
    const me = S.meta.me;
    S.chat = {
      id, c, au: rec.au, m: rec.m, n: rec.m.length, start: 0, end: 0,
      outAuthor: rec.au.map((a) => a[0] === me), lower: null, q: '', hits: [], hitPos: -1, target: -1,
    };
    const di = $('#date-input');
    di.min = isoDate(c.first); di.max = isoDate(c.last); di.value = isoDate(c.last);
    if (opts.m == null) renderAround(S.chat.n - 1, 'bottom');
  }
  if (opts.q) { openSearch(false); $('#chat-search').value = opts.q; runSearch(opts.q, opts.m); }
  else if (opts.m != null) jumpTo(opts.m, { highlight: true });
}

function closeChat() {
  S.chat = null;
  $('#messages').innerHTML = '';
}

function startsGroup(ch, i) {
  if (i === 0) return true;
  const a = ch.m[i], b = ch.m[i - 1];
  return a[1] !== b[1] || b[2] === 1 || a[0] - b[0] > GROUP_GAP || dayKey(a[0]) !== dayKey(b[0]);
}

function buildItem(ch, i) {
  const [ts, ai, kind, text, html, flags] = ch.m[i];
  const item = document.createElement('div');
  item.className = 'item'; item.dataset.i = i;
  if (i === 0 || dayKey(ts) !== dayKey(ch.m[i - 1][0])) {
    const d = document.createElement('div'); d.className = 'day';
    d.innerHTML = `<span>${esc(fmtDay.format(ts * 1000))}</span>`; item.appendChild(d);
  }
  if (kind === 1) {
    const s = document.createElement('div'); s.className = 'sys';
    s.innerHTML = `${esc(text)} <span class="t">· ${esc(fmtTime.format(ts * 1000))}</span>`;
    if (ch.q && ch.lower && ch.lower[i].includes(ch.q)) markText(s, ch.q);
    if (i === ch.target) s.classList.add('hit');
    item.appendChild(s); return item;
  }
  const out = ch.outAuthor[ai];
  const first = startsGroup(ch, i);
  const tail = i === ch.n - 1 || startsGroup(ch, i + 1);
  const msg = document.createElement('div');
  msg.className = `msg ${out ? 'out' : 'in'}${first ? ' first' : ''}${tail ? ' tail' : ''}${kind === 2 ? ' deleted' : ''}${i === ch.target ? ' hit' : ''}`;
  if (first && !out && ch.c.group) {
    const s = document.createElement('div'); s.className = 'sender'; s.textContent = ch.au[ai][1] || ch.au[ai][0]; msg.appendChild(s);
  }
  const b = document.createElement('div'); b.className = 'bubble';
  if (html) sanitizeInto(b, html); else b.innerHTML = linkify(text);
  if (!html && text.length <= 24 && EMOJI_ONLY.test(text) && /\p{Extended_Pictographic}/u.test(text)) b.classList.add('jumbo');
  const meta = document.createElement('span'); meta.className = 'meta';
  meta.textContent = fmtTime.format(ts * 1000) + (flags & 1 ? ' · edited' : '');
  meta.title = fmtFull.format(ts * 1000);
  b.appendChild(meta);
  if (ch.q && ch.lower && ch.lower[i].includes(ch.q)) markText(b, ch.q);
  msg.appendChild(b); item.appendChild(msg);
  return item;
}

function buildRange(ch, from, to) {
  const frag = document.createDocumentFragment();
  for (let i = from; i < to; i++) frag.appendChild(buildItem(ch, i));
  return frag;
}

function updateTopNote() {
  const ch = S.chat; if (!ch) return;
  $('#chat-top-note').textContent = ch.start === 0 ? `Beginning of conversation · ${fmtDay.format(ch.c.first * 1000)}` : 'Loading earlier messages…';
}

/* Scroll position is never adjusted while the user is scrolling: iOS momentum scrolling
   ignores programmatic scrollTop changes mid-fling and the view lands somewhere random.
   Instead, an invisible spacer above the messages stands in for the messages that are not
   rendered. Adding or removing messages above the viewport changes the spacer by exactly the
   same height, so everything on screen stays put. The spacer is only resized "for real"
   (which needs a scrollTop change) once scrolling has fully stopped. */
const SPACER_MAX = 2000000;  // px of headroom above the rendered messages (an empty div costs nothing)
const SPACER_LOW = 400000;   // refill when headroom drops below this (only while idle)
let spacerH = 0;
let touching = false, idleTimer = 0;

function setSpacer(h) { spacerH = Math.max(0, h); $('#chat-spacer').style.height = spacerH + 'px'; }
function wantedSpacer(ch) {
  const box = $('#messages'), rendered = Math.max(1, ch.end - ch.start);
  const avg = Math.max(30, box.offsetHeight / rendered);
  return ch.start === 0 ? 0 : Math.min(SPACER_MAX, ch.start * avg);
}

function renderAround(idx, mode) {
  const ch = S.chat, sc = $('#chat-scroller'), box = $('#messages');
  idx = Math.max(0, Math.min(ch.n - 1, idx));
  if (mode === 'bottom') { ch.end = ch.n; ch.start = Math.max(0, ch.n - CHUNK); }
  else { ch.start = Math.max(0, idx - Math.floor(CHUNK / 2)); ch.end = Math.min(ch.n, idx + CHUNK); }
  box.innerHTML = '';
  box.appendChild(buildRange(ch, ch.start, ch.end));
  updateTopNote();
  setSpacer(wantedSpacer(ch));
  if (mode === 'bottom') sc.scrollTop = sc.scrollHeight;
  else {
    const el = box.querySelector(`.item[data-i="${idx}"]`);
    if (el) {
      const target = mode === 'top' ? el.offsetTop - 8 : el.offsetTop - (sc.clientHeight - el.offsetHeight) / 2;
      sc.scrollTop = Math.max(0, target);
    }
  }
  onChatScroll();
}

function jumpTo(idx, { highlight = false, mode = 'center' } = {}) {
  const ch = S.chat; if (!ch) return;
  ch.target = highlight ? idx : -1;
  renderAround(idx, mode);
  if (mode === 'top') {
    const day = $('#messages').querySelector(`.item[data-i="${idx}"] .day`);
    if (day) { day.classList.add('flash'); setTimeout(() => day.classList.remove('flash'), 1800); }
  }
}

function prependMore() {
  const ch = S.chat, box = $('#messages');
  const from = Math.max(0, ch.start - CHUNK); if (from === ch.start) return;
  const anchor = box.firstChild, before = anchor.getBoundingClientRect().top;
  box.insertBefore(buildRange(ch, from, ch.start), anchor);
  ch.start = from;
  updateTopNote();
  // The new messages pushed `anchor` down by their height; take that height out of the spacer.
  const grown = anchor.getBoundingClientRect().top - before;
  if (grown <= spacerH) setSpacer(spacerH - grown);
  else { const sc = $('#chat-scroller'); const top = sc.scrollTop; setSpacer(0); sc.scrollTop = top - (grown - spacerH); } // rare: ran out of headroom
  pruneBottom();
}

function appendMore() {
  const ch = S.chat, box = $('#messages');
  const to = Math.min(ch.n, ch.end + CHUNK); if (to === ch.end) return;
  box.appendChild(buildRange(ch, ch.end, to));
  ch.end = to;
  pruneTop();
}

function pruneTop() {
  const ch = S.chat, box = $('#messages');
  const extra = ch.end - ch.start - MAX_RENDERED; if (extra <= 0) return;
  const keep = box.children[extra]; if (!keep) return;
  const removed = keep.getBoundingClientRect().top - box.firstChild.getBoundingClientRect().top;
  for (let k = 0; k < extra; k++) box.firstChild.remove();
  ch.start += extra;
  updateTopNote();
  setSpacer(spacerH + removed);   // same total height above the viewport, so nothing moves
}

function pruneBottom() {
  const ch = S.chat, box = $('#messages');
  const extra = ch.end - ch.start - MAX_RENDERED; if (extra <= 0) return;
  for (let k = 0; k < extra; k++) box.lastChild.remove();
  ch.end -= extra;
}

// Runs once scrolling has completely stopped and no finger is down: safe to move scrollTop.
function onScrollIdle() {
  const ch = S.chat; if (!ch || touching) return;
  const sc = $('#chat-scroller');
  let delta = 0;
  if (ch.start === 0 && spacerH > 0) delta = -spacerH;
  else if (ch.start > 0 && spacerH < SPACER_LOW) delta = wantedSpacer(ch) - spacerH;
  else if (spacerH > SPACER_MAX * 2) delta = SPACER_MAX - spacerH;
  if (!delta) return;
  const top = sc.scrollTop;
  setSpacer(spacerH + delta);
  sc.scrollTop = top + delta;
}

// Browsers already deliver scroll events at most once per frame, so do the work directly.
function onChatScroll() {
  const ch = S.chat; if (!ch) return;
  const sc = $('#chat-scroller');
  const fromTop = sc.scrollTop - spacerH;   // distance into the rendered messages
  if (fromTop < EDGE && ch.start > 0) prependMore();
  else if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < EDGE && ch.end < ch.n) appendMore();
  const nearBottom = ch.end === ch.n && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 400;
  $('#btn-bottom').hidden = nearBottom;
  clearTimeout(idleTimer); idleTimer = setTimeout(onScrollIdle, 250);
}

/* ---------------- search inside a conversation ---------------- */
function openSearch(focus = true) {
  $('#chat-search-bar').hidden = false;
  if (focus) setTimeout(() => $('#chat-search').focus(), 30);
}
function closeSearch(silent) {
  $('#chat-search-bar').hidden = true; $('#search-results').hidden = true; $('#hit-nav').hidden = true;
  $('#chat-search').value = '';
  const ch = S.chat;
  if (ch && (ch.q || ch.target >= 0) && !silent) {
    ch.q = ''; ch.hits = []; ch.target = -1;
    // re-render the current window without highlights, keeping position
    const sc = $('#chat-scroller'); const top = sc.scrollTop;
    $('#messages').innerHTML = ''; $('#messages').appendChild(buildRange(ch, ch.start, ch.end)); sc.scrollTop = top;
  } else if (ch) { ch.q = ''; ch.hits = []; ch.target = -1; }
}

function runSearch(raw, preferIdx) {
  const ch = S.chat; if (!ch) return;
  const q = fold(raw.trim());
  const box = $('#search-results');
  if (!q) { box.hidden = true; $('#hit-nav').hidden = true; ch.q = ''; ch.hits = []; return; }
  if (!ch.lower) ch.lower = ch.m.map((x) => fold(x[3]));
  const hits = [];
  for (let i = 0; i < ch.n; i++) if (ch.lower[i].includes(q)) hits.push(i);
  ch.q = q; ch.hits = hits;
  if (preferIdx != null) {
    const pos = hits.indexOf(preferIdx);
    showHit(pos >= 0 ? pos : hits.length - 1);
    return;
  }
  box.hidden = false; $('#hit-nav').hidden = true;
  if (!hits.length) { box.innerHTML = `<div class="result-count">No messages contain “${esc(raw.trim())}”.</div>`; return; }
  const LIMIT = 800;
  const shown = hits.slice(-LIMIT).reverse();
  box.innerHTML = `<div class="result-count">${hits.length.toLocaleString()} match${hits.length === 1 ? '' : 'es'}${hits.length > LIMIT ? ` · showing ${LIMIT} newest (use ↑↓ to reach older ones)` : ''}</div>` +
    shown.map((i) => {
      const [ts, ai, , text] = ch.m[i];
      return `<div class="result" data-i="${i}"><div class="rh"><b>${esc(ch.outAuthor[ai] ? 'You' : ch.au[ai][1])}</b><span>${esc(fmtFull.format(ts * 1000))}</span></div><div class="rt">${snippet(text, q)}</div></div>`;
    }).join('');
  box.scrollTop = 0;
}

function showHit(pos) {
  const ch = S.chat; if (!ch || !ch.hits.length) return;
  pos = Math.max(0, Math.min(ch.hits.length - 1, pos));
  ch.hitPos = pos;
  $('#search-results').hidden = true;
  $('#hit-nav').hidden = false;
  $('#hit-pos').textContent = `${pos + 1} of ${ch.hits.length.toLocaleString()}`;
  $('#btn-hit-up').disabled = pos === 0;
  $('#btn-hit-down').disabled = pos === ch.hits.length - 1;
  $('#chat-search').blur();
  jumpTo(ch.hits[pos], { highlight: true });
}

/* ---------------- date jump ---------------- */
function jumpToDate(value) {
  const ch = S.chat; if (!ch || !value) return;
  const [y, mo, d] = value.split('-').map(Number);
  const ts = new Date(y, mo - 1, d).getTime() / 1000;
  let lo = 0, hi = ch.n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ch.m[mid][0] < ts) lo = mid + 1; else hi = mid; }
  const idx = Math.min(lo, ch.n - 1);
  const got = isoDate(ch.m[idx][0]);
  jumpTo(idx, { mode: 'top' });
  toast(got === value ? fmtDay.format(ts * 1000) : `No messages that day — showing ${fmtDay.format(ch.m[idx][0] * 1000)}`);
}

/* ---------------- settings ---------------- */
async function openSettings() {
  applyTheme(getTheme());
  const m = S.meta; let usage = '';
  try { const e = await navigator.storage.estimate(); usage = `${(e.usage / 1e6).toFixed(1)} MB`; } catch {}
  let persisted = '';
  try { persisted = (await navigator.storage.persisted()) ? 'Yes' : 'Not guaranteed'; } catch { persisted = 'Unknown'; }
  $('#stats').innerHTML = m ? `
    <div class="row"><span>Account</span><span class="v">${esc(m.meName)} (@${esc(m.me)})</span></div>
    <div class="row"><span>Conversations</span><span class="v">${m.convs.length.toLocaleString()}</span></div>
    <div class="row"><span>Messages</span><span class="v">${m.total.toLocaleString()}</span></div>
    <div class="row"><span>Storage used</span><span class="v">${usage || '—'}</span></div>
    <div class="row"><span>Protected from cleanup</span><span class="v">${persisted}</span></div>
    <div class="row"><span>Imported</span><span class="v">${new Date(m.imported).toLocaleDateString()}</span></div>` : '';
  $('#sheet').hidden = false;
}

/* ---------------- routing ---------------- */
function parseHash() {
  const h = location.hash.replace(/^#/, '');
  const m = h.match(/^\/c\/(-?\d+)(?:\?(.*))?$/);
  if (!m) return { view: 'list' };
  const p = new URLSearchParams(m[2] || '');
  return { view: 'chat', id: Number(m[1]), m: p.has('m') ? Number(p.get('m')) : null, q: p.get('q') || '' };
}
let navDepth = 0;
async function route() {
  if (!S.meta) { show('welcome'); return; }
  const r = parseHash();
  if (r.view === 'chat') {
    if ($('#view-list').hidden === false) S.listScroll = $('#list-scroller').scrollTop;
    await openChat(r.id, r);
  } else {
    closeChat();
    show('list');
    $('#list-scroller').scrollTop = S.listScroll;
  }
}
function goBack() {
  if (navDepth > 0) { navDepth--; history.back(); } else { location.hash = ''; }
}

/* ---------------- wiring ---------------- */
function wire() {
  for (const id of ['#file-input', '#file-input-2']) {
    $(id).addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
  }
  $('#list-search').addEventListener('input', debounce(filterList, 60));
  $('#list-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#list-search').blur(); globalSearch($('#list-search').value); } });
  $('#list-scroller').addEventListener('click', (e) => {
    if (e.target.closest('#btn-global')) { $('#list-search').blur(); globalSearch($('#list-search').value); return; }
    const res = e.target.closest('.result');
    if (res) { navDepth++; location.hash = `#/c/${res.dataset.id}?m=${res.dataset.i}&q=${encodeURIComponent(S.globalQ)}`; return; }
    const li = e.target.closest('.conv');
    if (li) { navDepth++; location.hash = `#/c/${li.dataset.id}`; }
  });
  $('#btn-back').addEventListener('click', goBack);
  $('#chat-scroller').addEventListener('scroll', onChatScroll, { passive: true });
  $('#chat-scroller').addEventListener('touchstart', () => { touching = true; }, { passive: true });
  $('#chat-scroller').addEventListener('touchend', () => { touching = false; clearTimeout(idleTimer); idleTimer = setTimeout(onScrollIdle, 250); }, { passive: true });
  $('#chat-scroller').addEventListener('touchcancel', () => { touching = false; }, { passive: true });
  $('#btn-bottom').addEventListener('click', () => { const ch = S.chat; if (!ch) return; ch.target = -1; renderAround(ch.n - 1, 'bottom'); });
  $('#btn-chat-search').addEventListener('click', () => { if ($('#chat-search-bar').hidden) openSearch(true); else closeSearch(); });
  $('#btn-search-cancel').addEventListener('click', () => closeSearch());
  $('#chat-search').addEventListener('input', debounce((e) => runSearch(e.target.value), 250));
  $('#chat-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(e.target.value); $('#chat-search').blur(); } });
  $('#search-results').addEventListener('click', (e) => {
    const r = e.target.closest('.result'); if (!r) return;
    showHit(S.chat.hits.indexOf(Number(r.dataset.i)));
  });
  $('#btn-hit-list').addEventListener('click', () => runSearch($('#chat-search').value));
  $('#btn-hit-up').addEventListener('click', () => showHit(S.chat.hitPos - 1));
  $('#btn-hit-down').addEventListener('click', () => showHit(S.chat.hitPos + 1));
  let lastDate = '';
  const onDate = (e) => { if (e.target.value && e.target.value !== lastDate) { lastDate = e.target.value; jumpToDate(e.target.value); } };
  $('#date-input').addEventListener('change', onDate);
  $('#date-input').addEventListener('focus', () => { lastDate = ''; });
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-sheet-close').addEventListener('click', () => { $('#sheet').hidden = true; });
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('#sheet').hidden = true; });
  $('#theme-seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTheme(b.dataset.theme); });
  $('#btn-delete').addEventListener('click', async () => {
    if (!confirm('Delete the archive from this device? You can import the file again later.')) return;
    await idbClear(); S.meta = null; S.cache.clear(); $('#sheet').hidden = true; location.hash = ''; show('welcome');
  });
  window.addEventListener('hashchange', route);

  // Swipe from the left edge to go back (Home Screen apps have no browser back gesture).
  let sx = null, sy = 0;
  $('#view-chat').addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX < 28 ? t.clientX : null; sy = t.clientY; }, { passive: true });
  $('#view-chat').addEventListener('touchend', (e) => {
    if (sx == null) return; const t = e.changedTouches[0];
    if (t.clientX - sx > 80 && Math.abs(t.clientY - sy) < 60) goBack(); sx = null;
  }, { passive: true });
}

async function main() {
  applyTheme(getTheme());
  wire();
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('#install-hint').hidden = !(ios && !standalone);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  try { await loadMeta(); } catch (e) { console.error(e); }
  // Test hook: only on a local dev server, never on the hosted app.
  const params = new URLSearchParams(location.search);
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if (local && params.has('devreset')) { await idbClear(); S.meta = null; document.title = 'reset done'; show('welcome'); return; }
  const dev = params.get('devimport');
  if (dev && local && !S.meta) {
    const blob = await (await fetch(dev)).blob();
    await importFile(new File([blob], 'dev.skypearchive'));
    return;
  }
  route();
}
main();
