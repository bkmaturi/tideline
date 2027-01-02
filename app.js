/* Tideline — private, offline planner. All data stays on this device (IndexedDB). */
'use strict';
const { ymd, parseYmd, addDays, pad, buildIcs } = self.Shared;
const Sync = self.TidelineSync;

/* ---------------------------------------------------------------- storage */
const DB_NAME = 'tideline', STORE = 'kv';
let dbPromise;
function openDb() {
  dbPromise = dbPromise || new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbPromise;
}
async function loadState() {
  const db = await openDb();
  return new Promise((res, rej) => {
    const q = db.transaction(STORE).objectStore(STORE).get('state');
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
let saveTimer = null;
let shadow = new Map(); // snapshot of the last saved tasks, to detect what changed
/** Record "last edited" times for everything changed since the last save. */
function stampNow() { shadow = Sync.stampChanges(state, shadow); }
/** After a merge or restore: accept the current tasks as-is, with their own times. */
function resetShadow() { Sync.observeState(state); shadow = Sync.snapshot(state); }

let dbHandle = null;
openDb().then((db) => { dbHandle = db; }).catch(() => {});
function writeState() {
  stampNow();
  // Start the write synchronously when possible, so it still happens if the app is closing.
  if (!dbHandle) return openDb().then((db) => { dbHandle = db; return writeState(); });
  const db = dbHandle;
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(state, 'state');
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; writeState().catch(storageError); }, 150);
}
async function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  await writeState();
}
function storageError(e) {
  console.error(e);
  toast('Could not save', 'Your device storage may be full. Export a backup in Settings.');
}
function saveOnExit() {
  if (!saveTimer) return;
  clearTimeout(saveTimer); saveTimer = null;
  writeState().catch(() => {});
}
window.addEventListener('pagehide', saveOnExit);
window.addEventListener('beforeunload', saveOnExit);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnExit(); });

/* ------------------------------------------------------------------ model */
const STATUSES = { planned: 'Planned', progress: 'In progress', done: 'Done' };
const REPEATS = { '': 'Does not repeat', daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', monthly: 'Every month' };
const REMINDS = [['', 'No reminder'], ['0', 'At time of task'], ['5', '5 minutes before'], ['10', '10 minutes before'],
  ['15', '15 minutes before'], ['30', '30 minutes before'], ['60', '1 hour before'], ['120', '2 hours before'], ['1440', '1 day before']];
const PRIOS = { 0: 'No priority', 1: 'P1 · High', 2: 'P2 · Medium', 3: 'P3 · Low' };

const DEFAULT_SETTINGS = { theme: 'auto', weekStart: 1, defaultRemind: 15, installHintHidden: false, sidebar: 'open', openCal: 'all', currency: 'auto' };

/* Calendars (categories). Starters use fixed ids and times so every device agrees on them. */
const CAL_COLORS = ['#0F766E', '#2563EB', '#DB2777', '#D97706', '#7C3AED', '#16A34A', '#DC2626', '#475569'];
const CAL_ICONS = ['🏠', '💼', '💳', '🏖️', '🎓', '💪', '❤️', '🛒', '✈️', '🎉', '📚', '🧘', '🐾', '🚗', '🏥', '⭐', '🎯', '🌱', '👶', '🎵'];
const STARTER_CALS = [
  { id: 'personal', name: 'Personal', icon: '🏠', color: '#0F766E', amounts: false, created: 1 },
  { id: 'work', name: 'Work', icon: '💼', color: '#2563EB', amounts: false, created: 2 },
  { id: 'bills', name: 'Bills', icon: '💳', color: '#DB2777', amounts: true, created: 3 },
  { id: 'vacation', name: 'Vacation', icon: '🏖️', color: '#D97706', amounts: false, created: 4 },
];
let state = { version: 3, tasks: [], deleted: {}, calendars: [], calDeleted: {}, settings: { ...DEFAULT_SETTINGS } };
const ui = { view: 'today', calMode: 'month', calCursor: new Date(), selDay: ymd(new Date()), tag: null,
  status: 'open', search: '', openId: null, quickDate: null, cal: 'all' };

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isHm = (s) => typeof s === 'string' && /^\d{2}:\d{2}$/.test(s);
const str = (s, max = 10000) => (typeof s === 'string' ? s : s == null ? '' : String(s)).slice(0, max);

/** Coerce any object (e.g. from an imported backup) into a safe, well-formed task. */
const safeId = (id) => (typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : uid());
const posNum = (n) => (typeof n === 'number' && isFinite(n) && n > 0 ? n : 0);
function uniqById(list) { const seen = new Set(); return list.filter((x) => !seen.has(x.id) && seen.add(x.id)); }
/** A { id: time } map with only sane entries (tombstones). */
function normMap(m) {
  const out = {};
  if (m && typeof m === 'object') for (const [k, v] of Object.entries(m).slice(0, 50000)) if (/^[\w-]{1,64}$/.test(k) && posNum(v)) out[k] = v;
  return out;
}
/** Per-detail "last edited" times; older data without them counts as edited when created. */
function normStamps(m, fallback) {
  const out = { $: fallback };
  const src = m && typeof m === 'object' ? m : {};
  for (const k of [...Sync.FIELDS, '$']) out[k] = posNum(src[k]) || fallback;
  return out;
}

function normCal(c) {
  c = c && typeof c === 'object' ? c : {};
  const created = posNum(c.created) || Date.now();
  const mt = { $: posNum(c.mt && c.mt.$) || created };
  for (const k of Sync.CAL_FIELDS) mt[k] = posNum(c.mt && c.mt[k]) || created;
  return {
    id: safeId(c.id),
    name: str(c.name, 40).trim() || 'Calendar',
    icon: str(c.icon, 16).trim() || '📅',
    color: /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : CAL_COLORS[0],
    amounts: !!c.amounts,
    created, mt,
  };
}
const starterCals = () => STARTER_CALS.map(normCal);
const calById = (id) => state.calendars.find((c) => c.id === id);
/** The calendar a task shows in (tasks whose calendar was deleted elsewhere fall back to the first one). */
const calOf = (t) => calById(t.cal) || state.calendars[0];
function defaultCalId() {
  if (ui.cal !== 'all' && calById(ui.cal)) return ui.cal;
  if (state.settings.openCal !== 'all' && calById(state.settings.openCal)) return state.settings.openCal;
  return state.calendars[0].id;
}
const inCal = (t) => ui.cal === 'all' || calOf(t).id === ui.cal;

/* money */
const EUR = ['DE', 'FR', 'ES', 'IT', 'NL', 'BE', 'AT', 'IE', 'PT', 'FI', 'GR', 'SK', 'SI', 'LT', 'LV', 'EE', 'LU', 'MT', 'CY', 'HR'];
const REGION_CUR = { US: 'USD', IN: 'INR', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', JP: 'JPY', CN: 'CNY', SG: 'SGD', AE: 'AED',
  CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', MX: 'MXN', BR: 'BRL', ZA: 'ZAR', KR: 'KRW', HK: 'HKD', SA: 'SAR', MY: 'MYR', PH: 'PHP' };
EUR.forEach((r) => { REGION_CUR[r] = 'EUR'; });
const CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'SGD', 'AED', 'JPY', 'CNY', 'CHF', 'MXN', 'BRL', 'ZAR', 'SAR', 'MYR', 'PHP', 'KRW', 'HKD', 'SEK', 'NOK', 'DKK'];
function localeCurrency() {
  const m = String(navigator.language || 'en-US').match(/-([A-Za-z]{2})\b/);
  return REGION_CUR[m ? m[1].toUpperCase() : 'US'] || 'USD';
}
const currency = () => (CURRENCIES.includes(state.settings.currency) ? state.settings.currency : localeCurrency());
function fmtMoney(n) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency(), maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
  } catch { return currency() + ' ' + n; }
}

function normTask(t) {
  t = t && typeof t === 'object' ? t : {};
  return {
    id: /^[\w-]{1,64}$/.test(t.id) ? t.id : uid(),
    title: str(t.title, 500),
    notes: str(t.notes),
    status: STATUSES[t.status] ? t.status : 'planned',
    priority: [0, 1, 2, 3].includes(Number(t.priority)) ? Number(t.priority) : 0,
    due: isYmd(t.due) ? t.due : null,
    time: isYmd(t.due) && isHm(t.time) ? t.time : null,
    remind: t.remind === null || t.remind === undefined || t.remind === '' || isNaN(Number(t.remind)) ? null : Math.max(0, Number(t.remind)),
    repeat: REPEATS[t.repeat] && t.repeat ? t.repeat : null,
    tags: Array.isArray(t.tags) ? [...new Set(t.tags.map((x) => str(x, 40).toLowerCase().replace(/[^\w-]/g, '')).filter(Boolean))] : [],
    subtasks: uniqById(Array.isArray(t.subtasks) ? t.subtasks.filter((x) => x && typeof x === 'object').map((x) => ({
      id: safeId(x.id), title: str(x.title, 300), done: !!x.done, t: posNum(x.t), c: posNum(x.c) })) : []),
    updates: uniqById(Array.isArray(t.updates) ? t.updates.filter((u) => u && typeof u === 'object').map((u) => ({
      id: safeId(u.id), at: posNum(u.at) || Date.now(), text: str(u.text, 5000), auto: !!u.auto })) : []),
    cal: typeof t.cal === 'string' && /^[\w-]{1,64}$/.test(t.cal) ? t.cal : 'personal',
    amount: typeof t.amount === 'number' && isFinite(t.amount) && t.amount >= 0 ? Math.round(t.amount * 100) / 100 : null,
    created: posNum(t.created) || Date.now(),
    mt: normStamps(t.mt, posNum(t.created) || Date.now()),
    gone: normMap(t.gone),
    completed: Number(t.completed) || null,
    remindedKey: typeof t.remindedKey === 'string' ? t.remindedKey : null,
    snooze: Number(t.snooze) || null,
  };
}

const findTask = (id) => state.tasks.find((t) => t.id === id);
const today = () => ymd(new Date());

function dueAt(t) {
  if (!t.due) return null;
  const d = parseYmd(t.due);
  if (t.time) { const [h, m] = t.time.split(':').map(Number); d.setHours(h, m); } else d.setHours(9, 0);
  return d;
}
const isOverdue = (t) => t.status !== 'done' && !!t.due && t.due < today();
const isLateToday = (t) => t.status !== 'done' && t.due === today() && t.time && dueAt(t) < new Date();

function logUpdate(t, text, auto = false) {
  t.updates.unshift({ id: uid(), at: Date.now(), text, auto });
}

function addTask(p) {
  const t = normTask({ id: uid(), created: Date.now(), ...p });
  if (t.time && p.remind === undefined) t.remind = state.settings.defaultRemind;
  state.tasks.push(t);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  commit();
  return t;
}

function nextDue(t) {
  const base = parseYmd(t.due);
  const step = (d) => {
    if (t.repeat === 'daily') return addDays(d, 1);
    if (t.repeat === 'weekly') return addDays(d, 7);
    if (t.repeat === 'weekdays') { let x = addDays(d, 1); while (x.getDay() === 0 || x.getDay() === 6) x = addDays(x, 1); return x; }
    if (t.repeat === 'monthly') {
      const day = base.getDate();
      const x = new Date(d.getFullYear(), d.getMonth() + 1, 1);
      const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
      x.setDate(Math.min(day, last));
      return x;
    }
    return addDays(d, 1);
  };
  let d = step(base);
  while (ymd(d) < today()) d = step(d);
  return ymd(d);
}

function setStatus(t, status) {
  if (t.status === status) return;
  const prev = t.status;
  t.status = status;
  logUpdate(t, `Status: ${STATUSES[prev]} → ${STATUSES[status]}`, true);
  if (status === 'done') {
    t.completed = Date.now();
    if (t.repeat && t.due) {
      const next = normTask({ ...t, id: uid(), due: nextDue(t), status: 'planned', completed: null, created: Date.now(),
        subtasks: t.subtasks.map((s) => ({ ...s, done: false })), updates: [], remindedKey: null, snooze: null });
      logUpdate(next, `Repeats ${REPEATS[t.repeat].toLowerCase()} — continued from ${fmtDate(t.due)}`, true);
      state.tasks.push(next);
      t.repeat = null; // the finished occurrence no longer repeats; the new one carries on
      toast('Nice work!', `Next one scheduled for ${fmtDate(next.due)}.`);
    }
  } else {
    t.completed = null;
  }
  commit();
}

function moveTask(t, day) {
  if (t.due === day) return;
  logUpdate(t, `Rescheduled: ${t.due ? fmtDate(t.due) : 'no date'} → ${fmtDate(day)}`, true);
  t.due = day; t.remindedKey = null;
  commit();
}

function deleteTask(id) {
  const i = state.tasks.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [removed] = state.tasks.splice(i, 1);
  closeSheet();
  commit();
  toast('Task deleted', removed.title, [['Undo', () => { state.tasks.splice(i, 0, removed); commit(); }]], 6000);
}

function commit() { save(); render(); }

/* -------------------------------------------------------------- quick add */
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
/** Make dictated text parseable: "3 p.m." → "3pm", "hashtag work" → "#work", "priority high" → "!p1". */
function normalizeSpoken(text) {
  return String(text)
    .replace(/\b([ap])\.\s?m\.?(?=\s|$|[,.!?])/gi, (_, x) => x.toLowerCase() + 'm')
    .replace(/\b(\d{1,2})\s?o'?\s?clock\b/gi, '$1:00')
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=\s?(?:am|pm)\b)/gi, (w) => NUM_WORDS[w.toLowerCase()])
    .replace(/\b(?:hashtag|hash tag)\s+([\w-]+)/gi, '#$1')
    .replace(/\bpriority\s+(one|1|high|urgent)\b/gi, '!p1')
    .replace(/\bpriority\s+(two|2|medium)\b/gi, '!p2')
    .replace(/\bpriority\s+(three|3|low)\b/gi, '!p3')
    .replace(/\b(high priority|urgent)\b/gi, '!p1')
    .replace(/\b(medium priority)\b/gi, '!p2')
    .replace(/\b(low priority)\b/gi, '!p3')
    .replace(/\b(?:in|on|to|for|under) (?:the |my )?([\w-]+) calendar\b/gi, '@$1')
    .replace(/[.!?]+\s*$/, '');
}

/** Turn "Review report fri 3pm #work !p1" into structured fields. */
function parseQuick(text, now = new Date()) {
  const out = { title: '', tags: [], priority: 0, due: null, time: null, repeat: null, calName: null, amount: null };
  let s = ' ' + normalizeSpoken(text) + ' ';
  const take = (re, fn) => { s = s.replace(re, (...m) => { fn(...m); return ' '; }); };
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  take(/\s#([\w-]+)(?=\s)/g, (_, g) => out.tags.push(g.toLowerCase()));
  take(/\s!p?([1-3])(?=\s)/gi, (_, g) => { out.priority = Number(g); });
  take(/\s@([\w-]+)(?=\s)/, (_, g) => { out.calName = g.toLowerCase(); });
  take(/\s[$₹€£¥]\s?(\d[\d,]*(?:\.\d{1,2})?)(?=\s)/, (_, n) => { out.amount = Number(n.replace(/,/g, '')); });
  if (out.amount == null) {
    take(/\s(\d[\d,]*(?:\.\d{1,2})?)\s?(?:dollars?|bucks|rupees?|rs\.?|inr|usd|euros?|eur|pounds?|gbp)(?=\s)/i, (_, n) => { out.amount = Number(n.replace(/,/g, '')); });
  }

  take(/\s(every\s+day|daily|every\s+weekday|weekdays|every\s+week|weekly|every\s+month|monthly)(?=\s)/i, (_, g) => {
    g = g.toLowerCase();
    out.repeat = /day$|daily/.test(g) && !/weekday/.test(g) ? 'daily' : /weekday/.test(g) ? 'weekdays' : /week/.test(g) ? 'weekly' : 'monthly';
  });

  // time: 3pm, 3:30 pm, at 9am, 15:00, noon
  take(/\s(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s?(am|pm)(?=\s)/i, (_, h, m, ap) => {
    h = Number(h) % 12 + (ap.toLowerCase() === 'pm' ? 12 : 0);
    out.time = pad(h) + ':' + (m || '00');
  });
  if (!out.time) take(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/, (_, h, m) => { out.time = pad(Number(h)) + ':' + m; });
  if (!out.time) take(/\s(?:at\s+)?(noon|midday)(?=\s)/i, () => { out.time = '12:00'; });

  // dates
  const setD = (d) => { out.due = ymd(d); };
  take(/\s(today|tod|tonight)(?=\s)/i, (_, g) => { setD(base); if (/tonight/i.test(g) && !out.time) out.time = '20:00'; });
  if (!out.due) take(/\s(tomorrow|tmrw?|tmr)(?=\s)/i, () => setD(addDays(base, 1)));
  if (!out.due) take(/\sin\s+(\d{1,3})\s+(day|days|week|weeks|month|months)(?=\s)/i, (_, n, u) => {
    n = Number(n);
    if (/day/i.test(u)) setD(addDays(base, n));
    else if (/week/i.test(u)) setD(addDays(base, n * 7));
    else setD(new Date(base.getFullYear(), base.getMonth() + n, base.getDate()));
  });
  if (!out.due) take(/\snext\s+week(?=\s)/i, () => {
    const d = addDays(base, ((8 - base.getDay()) % 7) || 7); setD(d); // next Monday
  });
  if (!out.due) take(/\s(next\s+|this\s+|on\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday)?(?=\s)/i, (_, mod, d) => {
    const target = DOW.indexOf(d.slice(0, 3).toLowerCase());
    if (mod && /next/i.test(mod)) {
      // "next fri" = that day in the following week
      const ws = state.settings.weekStart;
      const nextWeek = addDays(base, 7 - ((base.getDay() - ws + 7) % 7));
      setD(addDays(nextWeek, (target - ws + 7) % 7));
    } else {
      setD(addDays(base, (target - base.getDay() + 7) % 7));
    }
  });
  const mIdx = (m) => MONTHS.indexOf(m.slice(0, 3).toLowerCase());
  const fixYear = (m, d, y) => {
    let dt = new Date(y || base.getFullYear(), m, d);
    if (!y && dt < base) dt = new Date(base.getFullYear() + 1, m, d);
    return dt;
  };
  const MON_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
  if (!out.due) take(new RegExp('\\s(?:on\\s+)?' + MON_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?=\\s)', 'i'),
    (_, m, d, y) => setD(fixYear(mIdx(m), Number(d), y && Number(y))));
  if (!out.due) take(new RegExp('\\s(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MON_RE + '(?:\\s+(\\d{4}))?(?=\\s)', 'i'),
    (_, d, m, y) => setD(fixYear(mIdx(m), Number(d), y && Number(y))));
  if (!out.due) take(/\s(?:on\s+)?(\d{4})-(\d{2})-(\d{2})(?=\s)/, (_, y, m, d) => setD(new Date(Number(y), Number(m) - 1, Number(d))));
  if (!out.due) take(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/, (_, m, d, y) => {
    if (y && y.length === 2) y = '20' + y;
    setD(fixYear(Number(m) - 1, Number(d), y && Number(y)));
  });

  if ((out.time || out.repeat) && !out.due) {
    // a time with no date means today (or tomorrow if that time already passed)
    let d = base;
    if (out.time && !out.repeat) {
      const [h, m] = out.time.split(':').map(Number);
      const at = new Date(base); at.setHours(h, m);
      if (at < now) d = addDays(base, 1);
    }
    setD(d);
  }
  if (out.repeat === 'weekdays' && out.due) {
    let d = parseYmd(out.due);
    while (d.getDay() === 0 || d.getDay() === 6) d = addDays(d, 1);
    out.due = ymd(d);
  }
  out.title = s.replace(/\s+/g, ' ').trim();
  return out;
}

/* --------------------------------------------------------------- dom util */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') value = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (value !== undefined) el.value = value;
  return el;
}

/** replaceChildren that accepts nested arrays and skips null/false. */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const ICONS = {
  today: 'M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  upcoming: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 14v3l2 1',
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  check: 'M20 6 9 17l-5-5',
  repeat: 'M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  subtasks: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  note: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  left: 'M15 18l-6-6 6-6', right: 'M9 18l6-6-6-6', x: 'M18 6 6 18M6 6l12 12',
  trash: 'M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  copy: 'M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  plus: 'M12 5v14M5 12h14',
  sidebar: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 3v18',
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]); svg.append(p);
  return svg;
}

/* ------------------------------------------------------------- formatting */
function fmtDate(s, long = false) {
  if (!s) return 'No date';
  const d = parseYmd(s), now = new Date();
  if (s === today()) return 'Today';
  if (s === ymd(addDays(now, 1))) return 'Tomorrow';
  if (s === ymd(addDays(now, -1))) return 'Yesterday';
  const opts = { weekday: long ? 'long' : 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
function fmtTime(hm) {
  const [hh, mm] = hm.split(':').map(Number);
  const d = new Date(); d.setHours(hh, mm);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function fmtStamp(ms) {
  const d = new Date(ms);
  return fmtDate(ymd(d)) + ', ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* ----------------------------------------------------------------- toasts */
function toast(title, msg, actions = [], timeout = 4000) {
  const el = h('div', { class: 'toast', role: 'status' },
    h('div', { class: 'msg' }, h('b', null, title), msg || null),
    actions.map(([label, fn]) => h('button', { type: 'button', onclick: () => { fn(); el.remove(); } }, label)),
    h('button', { type: 'button', 'aria-label': 'Dismiss', onclick: () => el.remove() }, '✕'));
  document.getElementById('toasts').append(el);
  if (timeout) setTimeout(() => el.remove(), timeout);
}

/* -------------------------------------------------------------- rendering */
const NAV = [['today', 'Today', 'today'], ['upcoming', 'Upcoming', 'upcoming'], ['calendar', 'Calendar', 'calendar'],
  ['all', 'All tasks', 'list'], ['settings', 'Settings', 'settings']];

function go(view, extra = {}) {
  Object.assign(ui, { view }, extra);
  render();
  window.scrollTo(0, 0);
}

function counts() {
  const t = today();
  const open = state.tasks.filter((x) => x.status !== 'done');
  return {
    today: open.filter((x) => x.due && x.due <= t).length,
    upcoming: open.filter((x) => x.due && x.due > t).length,
    all: open.length,
  };
}

function allTags() {
  const m = new Map();
  for (const t of state.tasks) if (t.status !== 'done') for (const g of t.tags) m.set(g, (m.get(g) || 0) + 1);
  for (const t of state.tasks) for (const g of t.tags) if (!m.has(g)) m.set(g, 0);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function renderNav() {
  const c = counts();
  const btn = (id, label, ic) => h('button', {
    class: 'nav-btn' + (ui.view === id && !(id === 'all' && ui.tag) ? ' active' : ''), type: 'button',
    onclick: () => go(id, id === 'all' ? { tag: null } : {}),
  }, icon(ic), h('span', null, label), c[id] ? h('span', { class: 'count' }, c[id]) : null);

  const side = document.getElementById('sidebar');
  const tags = allTags();
  fill(side, 
    h('div', { class: 'brand' }, h('img', { src: 'icons/icon.svg?v=2', alt: '' }), 'Tideline',
      h('button', { class: 'icon-btn collapse', type: 'button', 'aria-label': 'Hide sidebar', title: 'Hide sidebar ( [ )', onclick: () => setSidebar('closed') }, icon('sidebar'))),
    NAV.slice(0, 4).map((n) => btn(...n)),
    tags.length ? h('div', { class: 'nav-label' }, 'Tags') : null,
    tags.map(([g, n]) => h('button', {
      class: 'nav-btn' + (ui.view === 'all' && ui.tag === g ? ' active' : ''), type: 'button',
      onclick: () => go('all', { tag: g, status: 'open' }),
    }, h('span', { class: 'hash' }, '#'), h('span', null, g), n ? h('span', { class: 'count' }, n) : null)),
    h('div', { class: 'nav-label' }, ' '),
    btn(...NAV[4]),
  );
  fill(document.getElementById('tabbar'), ...NAV.map((n) => btn(...n)));
}

function taskRow(t, { showDate = true } = {}) {
  const subsDone = t.subtasks.filter((s) => s.done).length;
  const last = t.updates.find((u) => !u.auto);
  const late = isOverdue(t) || isLateToday(t);
  return h('div', {
    class: `task p${t.priority}` + (t.status === 'done' ? ' done' : ''), role: 'button', tabindex: '0',
    onclick: () => openSheet(t.id), onkeydown: (e) => { if (e.key === 'Enter') openSheet(t.id); },
  },
  h('button', {
    class: 'check s-' + t.status, type: 'button',
    'aria-label': t.status === 'done' ? 'Mark as not done' : 'Mark as done',
    onclick: (e) => { e.stopPropagation(); setStatus(t, t.status === 'done' ? 'planned' : 'done'); },
  }, t.status === 'done' ? icon('check') : null),
  h('div', { class: 'body' },
    h('div', { class: 'title' }, t.title || 'Untitled task'),
    h('div', { class: 'meta' },
      h('span', { class: 'calname', style: { '--cc': calOf(t).color } }, calOf(t).icon + ' ' + calOf(t).name),
      t.amount != null ? h('span', { class: 'amt' }, fmtMoney(t.amount)) : null,
      t.status === 'progress' ? h('span', { class: 'chip', style: { color: 'var(--progress)' } }, 'In progress') : null,
      showDate && t.due ? h('span', { class: late ? 'late' : '' }, fmtDate(t.due)) : null,
      t.time ? h('span', { class: late ? 'late' : '' }, icon('clock'), fmtTime(t.time)) : null,
      t.remind != null && t.due && t.status !== 'done' ? h('span', { title: 'Reminder set' }, icon('bell')) : null,
      t.repeat ? h('span', { title: REPEATS[t.repeat] }, icon('repeat'), REPEATS[t.repeat].replace('Every ', '')) : null,
      t.subtasks.length ? h('span', null, icon('subtasks'), `${subsDone}/${t.subtasks.length}`) : null,
      t.updates.some((u) => !u.auto) ? h('span', null, icon('note'), t.updates.filter((u) => !u.auto).length) : null,
      t.tags.map((g) => h('span', { class: 'chip' }, '#' + g)),
    ),
    last ? h('div', { class: 'last-update' }, '↳ ' + last.text) : null,
  ));
}

const byWhen = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') ||
  (a.time || '99').localeCompare(b.time || '99') || (a.priority || 9) - (b.priority || 9) || a.created - b.created;

function section(title, tasks, opts = {}) {
  if (!tasks.length) return null;
  return h('div', null,
    h('div', { class: 'section-title' + (opts.overdue ? ' overdue' : '') }, title, h('span', { class: 'n' }, '· ' + tasks.length)),
    h('div', { class: 'list' }, tasks.map((t) => taskRow(t, opts))));
}

function emptyState(title, text, withExamples) {
  return h('div', { class: 'empty' },
    h('div', { style: { fontSize: '36px' } }, '🌊'),
    h('h3', null, title), h('div', null, text),
    withExamples ? [
      h('div', { class: 'examples' },
        h('code', null, 'Call dentist tomorrow 10am'),
        h('code', null, 'Finish project draft fri #work !p1'),
        h('code', null, 'Water plants every week #home'),
        h('code', null, 'Pay rent dec 31 9am')),
      h('div', null, h('button', { class: 'btn', type: 'button', onclick: addSamples }, 'Add a few sample tasks')),
    ] : null);
}

function addSamples() {
  const t = today(), tm = ymd(addDays(new Date(), 1)), nx = ymd(addDays(new Date(), 4));
  const a = addTask({ title: 'Plan the week', due: t, time: '09:00', priority: 2, tags: ['weekly'], status: 'progress', cal: 'work',
    subtasks: [{ title: 'Review calendar', done: true }, { title: 'Pick top 3 goals' }, { title: 'Block focus time' }] });
  logUpdate(a, 'Calendar reviewed — two meetings can move to Thursday.');
  addTask({ title: 'Send project update', due: tm, time: '15:00', priority: 1, tags: ['report'], cal: 'work' });
  addTask({ title: 'Water the plants', due: t, repeat: 'weekly', tags: ['home'] });
  addTask({ title: 'Book dentist appointment', due: nx, priority: 3, tags: ['health'] });
  addTask({ title: 'Read a chapter', tags: ['personal'] });
  addTask({ title: 'Phone bill', due: ymd(addDays(new Date(), 3)), cal: 'bills', amount: 45, repeat: 'monthly' });
  addTask({ title: 'Credit card payment', due: ymd(addDays(new Date(), 6)), cal: 'bills', amount: 260, priority: 1 });
  addTask({ title: 'Book flights', due: ymd(addDays(new Date(), 10)), cal: 'vacation', subtasks: [{ title: 'Compare prices' }, { title: 'Pick seats' }] });
  commit();
}

function renderToday(view) {
  const t = today();
  const open = state.tasks.filter((x) => x.status !== 'done');
  const overdue = open.filter((x) => x.due && x.due < t).sort(byWhen);
  const dueToday = open.filter((x) => x.due === t).sort(byWhen);
  const progress = open.filter((x) => x.status === 'progress' && x.due !== t && !(x.due && x.due < t)).sort(byWhen);
  const doneToday = state.tasks.filter((x) => x.status === 'done' && x.completed && ymd(new Date(x.completed)) === t);
  const total = dueToday.length + overdue.length + doneToday.length;
  const pct = total ? Math.round((doneToday.length / total) * 100) : 0;

  const weekStart = addDays(new Date(), -((new Date().getDay() - state.settings.weekStart + 7) % 7));
  const doneWeek = state.tasks.filter((x) => x.completed && ymd(new Date(x.completed)) >= ymd(weekStart)).length;

  view.append(
    h('div', { class: 'page-head' },
      h('div', null, h('h1', null, 'Today'),
        h('div', { class: 'sub' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
          ` · ${plural(doneWeek, 'task')} done this week`)),
      total ? h('div', { class: 'stat' }, h('div', { class: 'bar' }, h('span', { style: { width: pct + '%' } })),
        h('span', { class: 'lbl' }, `${doneToday.length} of ${total} done`)) : null),
  );
  if (!state.tasks.length) { view.append(emptyState('Nothing planned yet', 'Type a task in the bar above. Dates, times, #tags and !priority are picked up automatically:', true)); return; }
  const parts = [section('Overdue', overdue, { overdue: true }), section('Today', dueToday, { showDate: false }),
    section('In progress', progress), section('Completed today', doneToday, { showDate: false })].filter(Boolean);
  if (!parts.length) view.append(emptyState('All clear for today', 'Enjoy the calm, or plan something from Upcoming.'));
  view.append(...parts);
}

function renderUpcoming(view) {
  const t = today();
  const open = state.tasks.filter((x) => x.status !== 'done');
  view.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Upcoming'), h('div', { class: 'sub' }, 'The next two weeks and beyond'))));
  const groups = new Map();
  for (let i = 1; i <= 14; i++) groups.set(ymd(addDays(new Date(), i)), []);
  const later = [], nodate = [];
  for (const x of open.sort(byWhen)) {
    if (!x.due) nodate.push(x);
    else if (groups.has(x.due)) groups.get(x.due).push(x);
    else if (x.due > t) later.push(x);
  }
  let any = false;
  for (const [d, list] of groups) if (list.length) { any = true; view.append(section(fmtDate(d, true), list, { showDate: false })); }
  if (later.length) { any = true; view.append(section('Later', later)); }
  if (nodate.length) { any = true; view.append(section('Someday · no date', nodate)); }
  if (!any) view.append(emptyState('Nothing upcoming', 'Add a task with a date, like “Team sync next week 10am”.'));
}

function renderAll(view) {
  view.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, ui.tag ? '#' + ui.tag : 'All tasks'),
    h('div', { class: 'sub' }, 'Search and filter everything'))));
  const statusChip = (id, label) => h('button', { type: 'button', class: 'chip btnchip' + (ui.status === id ? ' on' : ''),
    onclick: () => { ui.status = id; render(); } }, label);
  const search = h('input', { class: 'search', type: 'search', placeholder: 'Search tasks, notes and updates…', value: ui.search,
    oninput: (e) => { ui.search = e.target.value; renderList(); } });
  const tags = allTags();
  view.append(
    h('div', { class: 'filters' }, search),
    h('div', { class: 'filters' },
      [{ id: 'all', icon: '🌊', name: 'All calendars' }, ...state.calendars].map((c) => h('button', {
        type: 'button', class: 'chip btnchip calchip' + (ui.cal === c.id ? ' on' : ''), style: c.color ? { '--cc': c.color } : {},
        onclick: () => { ui.cal = c.id; render(); } }, c.icon + ' ' + c.name))),
    h('div', { class: 'filters' }, statusChip('open', 'Open'), statusChip('progress', 'In progress'), statusChip('done', 'Done'), statusChip('any', 'All'),
      tags.length ? h('span', { style: { width: '8px' } }) : null,
      tags.map(([g]) => h('button', { type: 'button', class: 'chip btnchip' + (ui.tag === g ? ' on' : ''),
        onclick: () => { ui.tag = ui.tag === g ? null : g; render(); } }, '#' + g))));
  const holder = h('div');
  view.append(holder);
  function renderList() {
    const q = ui.search.trim().toLowerCase();
    const list = state.tasks.filter((t) =>
      inCal(t) && (ui.status === 'any' || (ui.status === 'open' ? t.status !== 'done' : t.status === ui.status)) &&
      (!ui.tag || t.tags.includes(ui.tag)) &&
      (!q || [t.title, t.notes, ...t.tags, ...t.subtasks.map((s) => s.title), ...t.updates.map((u) => u.text)].join(' ').toLowerCase().includes(q)),
    ).sort(ui.status === 'done' ? (a, b) => (b.completed || 0) - (a.completed || 0) : byWhen);
    fill(holder, list.length ? h('div', { class: 'list' }, list.map((t) => taskRow(t)))
      : emptyState('No matching tasks', q ? 'Try a different search.' : 'Nothing here yet.'));
  }
  renderList();
}

/* calendar */
let dragEndedAt = 0;
function calChip(t) {
  const chip = h('div', {
    class: 'cchip s-' + t.status + (isOverdue(t) ? ' late' : ''), title: calOf(t).name + ': ' + t.title,
    style: { '--cc': calOf(t).color },
    onclick: (e) => { e.stopPropagation(); if (Date.now() - dragEndedAt > 350) openSheet(t.id); },
  }, t.time ? h('span', { class: 't' }, fmtTime(t.time)) : null, t.title || 'Untitled',
  t.amount != null ? h('span', { class: 'camt' }, fmtMoney(t.amount)) : null);
  enableDrag(chip, t);
  return chip;
}

function enableDrag(chip, t) {
  chip.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const sx = e.clientX, sy = e.clientY;
    let ghost = null, over = null;
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;
        ghost = chip.cloneNode(true); ghost.classList.add('ghost'); document.body.append(ghost);
        chip.classList.add('dragging');
      }
      ev.preventDefault();
      ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px';
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const day = el && el.closest('[data-day]');
      if (day !== over) { if (over) over.classList.remove('drop'); over = day; if (over) over.classList.add('drop'); }
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!ghost) return;
      ghost.remove(); chip.classList.remove('dragging'); dragEndedAt = Date.now();
      if (over) over.classList.remove('drop');
      if (over && ev.type === 'pointerup') { ui.selDay = over.dataset.day; moveTask(t, over.dataset.day); }
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
}

/* Wallet of calendar cards */
function monthBounds() {
  const n = new Date();
  return [ymd(new Date(n.getFullYear(), n.getMonth(), 1)), ymd(new Date(n.getFullYear(), n.getMonth() + 1, 0))];
}
function walletCard(cal) {
  const id = cal ? cal.id : 'all';
  const tasks = state.tasks.filter((t) => !cal || calOf(t).id === id);
  const open = tasks.filter((t) => t.status !== 'done');
  const [m0, m1] = monthBounds();
  const month = tasks.filter((t) => t.due && t.due >= m0 && t.due <= m1);
  const next = open.filter((t) => t.due && t.due >= today()).sort(byWhen)[0];
  const nextTxt = next ? `Next: ${next.title || 'Untitled'} · ${fmtDate(next.due)}` : open.length ? `${plural(open.length, 'task')}, no dates` : 'All clear';
  let big, sub, pct;
  if (cal && cal.amounts) {
    const total = month.reduce((a, t) => a + (t.amount || 0), 0);
    const unpaid = month.filter((t) => t.status !== 'done').reduce((a, t) => a + (t.amount || 0), 0);
    big = fmtMoney(unpaid); sub = nextTxt; pct = total ? (total - unpaid) / total : 0;
  } else if (!cal) {
    const wk = open.filter((t) => t.due && t.due >= today() && t.due <= ymd(addDays(new Date(), 6))).length;
    big = plural(open.length, 'open task'); sub = `${wk} due in the next 7 days`;
    pct = month.length ? month.filter((t) => t.status === 'done').length / month.length : 0;
  } else {
    big = plural(open.length, 'open task'); sub = nextTxt;
    pct = month.length ? month.filter((t) => t.status === 'done').length / month.length : 0;
  }
  const sel = ui.cal === id;
  return h('div', {
    class: 'wcard' + (cal ? '' : ' all') + (sel ? ' sel' : ''), role: 'button', tabindex: '0',
    'aria-pressed': sel ? 'true' : 'false', style: cal ? { '--cc': cal.color } : {},
    onclick: () => { ui.cal = id; render(); },
    onkeydown: (e) => { if (e.key === 'Enter') { ui.cal = id; render(); } },
  },
  h('div', { class: 'wt' }, h('span', { class: 'wi' }, cal ? cal.icon : '🌊'), h('span', { class: 'wn' }, cal ? cal.name : 'All calendars'),
    cal && sel ? h('button', { class: 'wedit', type: 'button', 'aria-label': 'Edit ' + cal.name, title: 'Edit calendar',
      onclick: (e) => { e.stopPropagation(); openCalEditor(cal.id); } }, '✎') : null),
  h('div', { class: 'ws' }, sub),
  h('div', { class: 'wb' }, big, cal && cal.amounts ? h('small', null, ' due this month') : null),
  h('div', { class: 'wbar' }, h('i', { style: { width: Math.round(pct * 100) + '%' } })));
}
function walletStrip() {
  if (ui.cal !== 'all' && !calById(ui.cal)) ui.cal = 'all';
  const strip = h('div', { class: 'wallet', role: 'toolbar', 'aria-label': 'Calendars', onscroll: (e) => { ui.walletX = e.target.scrollLeft; } },
    walletCard(null), state.calendars.map(walletCard),
    h('button', { class: 'wadd', type: 'button', 'aria-label': 'New calendar', title: 'New calendar', onclick: () => openCalEditor(null) }, '+'));
  // keep the strip where it was, and make sure the chosen card is fully in view
  requestAnimationFrame(() => {
    strip.scrollLeft = ui.walletX || 0;
    const sel = strip.querySelector('.wcard.sel');
    if (sel) {
      const l = sel.offsetLeft, r = l + sel.offsetWidth; // the strip is the card's offsetParent
      if (l < strip.scrollLeft) strip.scrollLeft = l - 8;
      else if (r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = r - strip.clientWidth + 8;
      ui.walletX = strip.scrollLeft;
    }
  });
  return strip;
}

function renderCalendar(view) {
  view.classList.add('wide');
  view.append(walletStrip());
  const cur = ui.calCursor;
  const ws = state.settings.weekStart;
  const isWeek = ui.calMode === 'week';
  let start, days;
  if (isWeek) {
    start = addDays(cur, -((cur.getDay() - ws + 7) % 7)); days = 7;
  } else {
    const first = new Date(cur.getFullYear(), cur.getMonth(), 1);
    start = addDays(first, -((first.getDay() - ws + 7) % 7)); days = 42;
  }
  const title = isWeek
    ? `${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${addDays(start, 6).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
    : cur.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const shift = (n) => {
    ui.calCursor = isWeek ? addDays(cur, 7 * n) : new Date(cur.getFullYear(), cur.getMonth() + n, 1);
    render();
  };
  view.append(h('div', { class: 'cal-toolbar' },
    h('h1', null, title),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous', onclick: () => shift(-1) }, icon('left')),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next', onclick: () => shift(1) }, icon('right')),
    h('button', { class: 'btn small', type: 'button', onclick: () => { ui.calCursor = new Date(); ui.selDay = today(); render(); } }, 'Today'),
    h('span', { class: 'spacer' }),
    h('div', { class: 'seg' },
      h('button', { type: 'button', class: !isWeek ? 'on' : '', onclick: () => { ui.calMode = 'month'; render(); } }, 'Month'),
      h('button', { type: 'button', class: isWeek ? 'on' : '', onclick: () => { ui.calMode = 'week'; ui.calCursor = parseYmd(ui.selDay); render(); } }, 'Week'))));

  const byDay = new Map();
  for (const t of state.tasks) if (t.due && inCal(t)) { if (!byDay.has(t.due)) byDay.set(t.due, []); byDay.get(t.due).push(t); }
  for (const l of byDay.values()) l.sort((a, b) => (a.status === 'done') - (b.status === 'done') || byWhen(a, b));

  const grid = h('div', { class: 'cal' + (isWeek ? ' week' : '') });
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    grid.append(h('div', { class: 'dow' }, d.toLocaleDateString(undefined, { weekday: 'short' })));
  }
  const t0 = today();
  const max = isWeek ? 99 : 3;
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i), key = ymd(d);
    const list = byDay.get(key) || [];
    const cell = h('div', {
      class: 'day' + (!isWeek && d.getMonth() !== cur.getMonth() ? ' other' : '') + (key === t0 ? ' today' : '') + (key === ui.selDay ? ' sel' : ''),
      dataset: { day: key }, role: 'button', 'aria-label': fmtDate(key, true) + ', ' + plural(list.length, 'task'),
      onclick: () => { ui.selDay = key; render(); },
    },
    h('div', { class: 'wk-head' }, h('span', { class: 'num' }, d.getDate())),
    list.slice(0, max).map(calChip),
    list.length > max ? h('div', { class: 'more' }, `+${list.length - max} more`) : null);
    grid.append(cell);
  }
  view.append(grid, h('div', { class: 'cal-hint' }, 'Tip: drag a task onto another day to reschedule it. Tap a day to see or add its tasks.'));

  const sel = (byDay.get(ui.selDay) || []);
  view.append(h('div', { class: 'day-panel' },
    h('div', { class: 'section-title' }, fmtDate(ui.selDay, true), h('span', { class: 'n' }, '· ' + sel.length),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn small', type: 'button', onclick: () => { ui.quickDate = ui.selDay; renderQuickPreview(); focusQuick(); } },
        icon('plus'), 'Add on this day')),
    sel.length ? h('div', { class: 'list', style: { maxWidth: '900px' } }, sel.map((t) => taskRow(t, { showDate: false })))
      : h('div', { class: 'cal-hint' }, 'No tasks on this day.')));
}

/* settings */
function renderSettings(view) {
  const s = state.settings;
  const set = (k, v) => { s[k] = v; applyTheme(); commit(); };
  const persisted = h('span', null, '…');
  if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then((p) => {
    persisted.textContent = p ? 'Protected — the device will keep your data.' : 'Standard — install the app to the Home Screen and export backups regularly.';
  }); else persisted.textContent = 'Unknown';
  const importInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: importBackup });
  const mergeInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: mergeFromFile });
  const ago = (ms) => (ms ? fmtStamp(ms) : 'never');

  view.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Settings'), h('div', { class: 'sub' }, 'Everything stays on this device'))),
    h('div', { class: 'card' }, h('h2', null, 'Sync between devices'),
      h('p', null, 'Move your tasks between devices. No account or internet needed. Send a sync file (AirDrop works great between Apple devices), then on the other device choose “Merge from file”. Nothing is overwritten: new tasks from both devices are kept, and for each detail the most recent edit wins.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: sendForSync }, icon('upload'), 'Send to another device'),
        h('button', { class: 'btn', type: 'button', onclick: () => mergeInput.click() }, icon('download'), 'Merge from file'), mergeInput),
      h('p', { style: { marginTop: '12px', marginBottom: 0 } },
        `Last sent: ${ago(state.settings.lastSent)} · Last merged: ${ago(state.settings.lastMerge)}. To make both devices match, send the merged file back the other way.`)),
    h('div', { class: 'card' }, h('h2', null, 'Calendars'),
      h('p', null, 'Group tasks into calendars like Work, Bills or Vacation. The Calendar screen shows them as cards — tap one to see only its tasks, or “All calendars” for everything together.'),
      h('div', { class: 'cal-list' }, state.calendars.map((c) => h('div', { class: 'cal-row', style: { '--cc': c.color } },
        h('span', { class: 'dot' }), h('span', { class: 'nm' }, c.icon + ' ' + c.name),
        h('span', { class: 'ct' }, plural(state.tasks.filter((t) => calOf(t).id === c.id && t.status !== 'done').length, 'open task') + (c.amounts ? ' · amounts' : '')),
        h('button', { class: 'btn small', type: 'button', onclick: () => openCalEditor(c.id) }, 'Edit')))),
      h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'btn', type: 'button', onclick: () => openCalEditor(null) }, icon('plus'), 'New calendar'),
        h('label', { class: 'field' }, h('span', null, 'Calendar screen opens with'),
          h('select', { value: calById(s.openCal) ? s.openCal : 'all', onchange: (e) => { s.openCal = e.target.value; ui.cal = e.target.value; commit(); } },
            h('option', { value: 'all' }, '🌊 All calendars'), state.calendars.map((c) => h('option', { value: c.id }, c.icon + ' ' + c.name)))),
        h('label', { class: 'field' }, h('span', null, 'Currency'),
          h('select', { value: CURRENCIES.includes(s.currency) ? s.currency : 'auto', onchange: (e) => { s.currency = e.target.value; commit(); } },
            h('option', { value: 'auto' }, `Automatic (${localeCurrency()})`), CURRENCIES.map((c) => h('option', { value: c }, c)))))),
    h('div', { class: 'card' }, h('h2', null, 'Appearance'), h('p', null, 'Calm teal on warm paper, or a dark mode for evenings.'),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, h('span', null, 'Theme'),
          h('select', { value: s.theme, onchange: (e) => set('theme', e.target.value) },
            h('option', { value: 'auto' }, 'Match device'), h('option', { value: 'light' }, 'Light'), h('option', { value: 'dark' }, 'Dark'))),
        h('label', { class: 'field' }, h('span', null, 'Week starts on'),
          h('select', { value: String(s.weekStart), onchange: (e) => set('weekStart', Number(e.target.value)) },
            h('option', { value: '1' }, 'Monday'), h('option', { value: '0' }, 'Sunday'))),
        h('label', { class: 'field' }, h('span', null, 'Default reminder for timed tasks'),
          h('select', { value: s.defaultRemind == null ? '' : String(s.defaultRemind), onchange: (e) => set('defaultRemind', e.target.value === '' ? null : Number(e.target.value)) },
            REMINDS.map(([v, l]) => h('option', { value: v }, l)))))),
    h('div', { class: 'card' }, h('h2', null, 'Reminders'),
      h('p', null, 'While Tideline is open, reminders pop up here. To be reminded when the app is closed, add tasks to your calendar app (Apple, Google or Outlook) — it alerts you at the reminder time, even offline.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => openIcs('upcoming') }, icon('calendar'), 'Add all upcoming tasks to Calendar'),
        'Notification' in window && Notification.permission !== 'granted'
          ? h('button', { class: 'btn', type: 'button', onclick: async () => { await Notification.requestPermission(); render(); } }, icon('bell'), 'Allow notifications')
          : null)),
    h('div', { class: 'card' }, h('h2', null, 'Backup'),
      h('p', null, 'Your tasks live only on this device. Save a backup file now and then (for example to Files, iCloud Drive or Google Drive) — it is the only copy outside this app.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: exportBackup }, icon('download'), 'Export backup'),
        h('button', { class: 'btn', type: 'button', onclick: () => importInput.click() }, icon('upload'), 'Replace with backup'), importInput),
      h('p', { style: { marginTop: '12px', marginBottom: 0 } }, 'Storage: ', persisted)),
    h('div', { class: 'card' }, h('h2', null, 'Privacy'),
      h('p', null, 'No account, no server database, no analytics, no third-party code. Nothing you type ever leaves this device unless you export it yourself.'),
      h('p', null, 'Voice input (the 🎤 in the task bar) uses your browser’s built-in speech recognition, which may send the audio to Apple or Google to turn it into text. Tideline itself never stores or sends it. For fully on-device voice, use the 🎤 on your keyboard instead.'),
      h('button', { class: 'btn danger', type: 'button', onclick: eraseAll }, icon('trash'), 'Erase all data on this device')),
  );
}

function render() {
  renderNav();
  const view = document.getElementById('view');
  view.className = 'view';
  fill(view, );
  ({ today: renderToday, upcoming: renderUpcoming, calendar: renderCalendar, all: renderAll, settings: renderSettings }[ui.view])(view);
  renderBanner();
  if (ui.openId && !findTask(ui.openId)) closeSheet();
}

function installHint() {
  const ua = navigator.userAgent;
  const apple = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (apple) return 'tap the Share button in Safari, then “Add to Home Screen”.';
  if (/Android/.test(ua)) return 'open the browser menu (⋮), then “Install app” or “Add to Home screen”.';
  if (/Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua)) return 'in Safari, choose File → “Add to Dock”.';
  return 'click the install icon in the address bar, or open the browser menu and choose “Install”.';
}

function renderBanner() {
  const b = document.getElementById('banner');
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone || state.settings.installHintHidden) { fill(b, ); return; }
  fill(b, h('div', { class: 'banner' },
    h('span', null, h('b', null, 'Install Tideline: '), installHint(), ' It then opens like an app and works offline.'),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Hide', onclick: () => { state.settings.installHintHidden = true; commit(); } }, icon('x'))));
}

/* ------------------------------------------------------------- task sheet */
function openSheet(id) {
  ui.openId = id;
  const t = findTask(id);
  if (!t) return;
  const sheet = document.getElementById('sheet');
  const scrim = document.getElementById('scrim');
  sheet.hidden = false; scrim.hidden = false;
  const touch = () => { save(); render(); };

  const seg = h('div', { class: 'seg' }, Object.entries(STATUSES).map(([k, l]) =>
    h('button', { type: 'button', class: t.status === k ? 'on' : '', onclick: () => { setStatus(t, k); openSheet(id); } }, l)));

  const title = h('input', { class: 'title-input', value: t.title, placeholder: 'Task title', 'aria-label': 'Title',
    oninput: (e) => { t.title = e.target.value.slice(0, 500); touch(); } });
  const notes = h('textarea', { class: 'notes', value: t.notes, placeholder: 'Notes…', 'aria-label': 'Notes', rows: '3',
    oninput: (e) => { t.notes = e.target.value; autosize(e.target); touch(); } });

  const dateIn = h('input', { class: 'input', type: 'date', value: t.due || '',
    onchange: (e) => { const v = e.target.value || null; if (v !== t.due) { if (v) moveTask(t, v); else { t.due = null; t.time = null; touch(); } openSheet(id); } } });
  const timeIn = h('input', { class: 'input', type: 'time', value: t.time || '', disabled: !t.due,
    onchange: (e) => { const had = t.time; t.time = e.target.value || null; if (!had && t.time && t.remind == null) t.remind = state.settings.defaultRemind; t.remindedKey = null; touch(); openSheet(id); } });
  const remindSel = h('select', { value: t.remind == null ? '' : String(t.remind), disabled: !t.due,
    onchange: (e) => { t.remind = e.target.value === '' ? null : Number(e.target.value); t.remindedKey = null; touch(); } },
  (t.time ? REMINDS : [['', 'No reminder'], ['0', 'On the day (9 AM)'], ['1440', '1 day before (9 AM)']]).map(([v, l]) => h('option', { value: v }, l)));
  if (!t.time && t.remind != null) remindSel.value = t.remind >= 1440 ? '1440' : '0';
  const repeatSel = h('select', { value: t.repeat || '', disabled: !t.due,
    onchange: (e) => { t.repeat = e.target.value || null; touch(); } }, Object.entries(REPEATS).map(([v, l]) => h('option', { value: v }, l)));
  const prioSel = h('select', { value: String(t.priority), onchange: (e) => { t.priority = Number(e.target.value); touch(); } },
    Object.entries(PRIOS).map(([v, l]) => h('option', { value: v }, l)));
  const tagsIn = h('input', { class: 'input', value: t.tags.join(', '), placeholder: 'work, home',
    onchange: (e) => { t.tags = normTask({ tags: e.target.value.split(/[,\s]+/).map((x) => x.replace(/^#/, '')) }).tags; e.target.value = t.tags.join(', '); touch(); } });

  const calSel = h('select', { value: calOf(t).id, onchange: (e) => { t.cal = e.target.value; touch(); openSheet(id); } },
    state.calendars.map((c) => h('option', { value: c.id }, c.icon + ' ' + c.name)));
  const showAmount = calOf(t).amounts || t.amount != null;
  const amountIn = h('input', { class: 'input', type: 'number', inputmode: 'decimal', min: '0', step: '0.01', placeholder: '0.00',
    value: t.amount == null ? '' : String(t.amount),
    onchange: (e) => { const v = parseFloat(e.target.value); t.amount = isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null; touch(); } });

  // subtasks
  const subWrap = h('div');
  const renderSubs = () => {
    const done = t.subtasks.filter((s) => s.done).length;
    const pct = t.subtasks.length ? (done / t.subtasks.length) * 100 : 0;
    const addIn = h('input', { class: 'input', placeholder: 'Add a step and press Enter', enterkeyhint: 'done', style: { flex: '1' },
      onkeydown: (e) => { if (e.key === 'Enter' && e.target.value.trim()) { e.preventDefault(); t.subtasks.push({ id: uid(), title: e.target.value.trim().slice(0, 300), done: false }); touch(); renderSubs(); const ins = subWrap.querySelectorAll('.sub-item:last-child .input'); if (ins.length) ins[ins.length - 1].focus(); } } });
    fill(subWrap, 
      h('h3', null, `Steps ${t.subtasks.length ? done + '/' + t.subtasks.length : ''}`, t.subtasks.length ? h('div', { class: 'bar' }, h('span', { style: { width: pct + '%' } })) : null),
      t.subtasks.map((s) => h('div', { class: 'sub-item' + (s.done ? ' done' : '') },
        h('input', { type: 'checkbox', checked: s.done, 'aria-label': 'Done', onchange: (e) => { s.done = e.target.checked; touch(); renderSubs(); } }),
        h('input', { class: 'input', value: s.title, 'aria-label': 'Step', oninput: (e) => { s.title = e.target.value.slice(0, 300); touch(); } }),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove step', onclick: () => { t.subtasks = t.subtasks.filter((x) => x !== s); touch(); renderSubs(); } }, icon('x')))),
      h('div', { class: 'sub-item' }, h('span', { style: { width: '20px', textAlign: 'center', color: 'var(--muted)' } }, '+'), addIn));
  };
  renderSubs();

  // updates log
  const updWrap = h('div');
  const renderUpdates = () => {
    const ta = h('textarea', { placeholder: 'What changed? Progress, blockers, decisions…', rows: '2', 'aria-label': 'New update' });
    const post = () => {
      const v = ta.value.trim(); if (!v) return;
      logUpdate(t, v.slice(0, 5000));
      if (t.status === 'planned') setStatus(t, 'progress'); else touch();
      renderUpdates();
      seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', Object.keys(STATUSES)[i] === t.status));
    };
    fill(updWrap, 
      h('h3', null, 'Progress updates'),
      h('div', { class: 'update-form' }, ta, h('div', null, h('button', { class: 'btn primary small', type: 'button', onclick: post }, 'Post update'))),
      t.updates.length ? h('ul', { class: 'timeline' }, t.updates.map((u) => h('li', { class: u.auto ? 'auto' : '' },
        h('div', { class: 'when' }, fmtStamp(u.at),
          h('button', { type: 'button', 'aria-label': 'Delete update', onclick: () => { t.updates = t.updates.filter((x) => x !== u); touch(); renderUpdates(); } }, '✕')),
        h('div', { class: 'txt' }, u.text)))) : null);
  };
  renderUpdates();

  fill(sheet, 
    h('div', { class: 'sheet-head' }, seg, h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Delete task', onclick: () => deleteTask(id) }, icon('trash')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, icon('x'))),
    title, notes,
    h('div', { class: 'grid' },
      h('label', { class: 'field' + (showAmount ? '' : ' full') }, h('span', null, 'Calendar'), calSel),
      showAmount ? h('label', { class: 'field' }, h('span', null, 'Amount (' + currency() + ')'), amountIn) : null,
      h('label', { class: 'field' }, h('span', null, 'Date'), dateIn),
      h('label', { class: 'field' }, h('span', null, 'Time'), timeIn),
      h('label', { class: 'field' }, h('span', null, 'Reminder'), remindSel),
      h('label', { class: 'field' }, h('span', null, 'Repeat'), repeatSel),
      h('label', { class: 'field' }, h('span', null, 'Priority'), prioSel),
      h('label', { class: 'field' }, h('span', null, 'Tags'), tagsIn)),
    subWrap, updWrap,
    h('div', { class: 'actions' },
      t.due ? h('button', { class: 'btn', type: 'button', onclick: () => openIcs(t.id) }, icon('calendar'), 'Add to Calendar') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => {
        const c = addTask({ ...t, id: uid(), title: t.title + ' (copy)', status: 'planned', completed: null, updates: [], created: Date.now(), remindedKey: null, mt: null, gone: null });
        openSheet(c.id);
      } }, icon('copy'), 'Duplicate')),
    h('div', { class: 'created' }, 'Created ' + fmtStamp(t.created) + (t.completed ? ' · Completed ' + fmtStamp(t.completed) : '')),
  );
  requestAnimationFrame(() => autosize(notes));
  if (!t.title) title.focus();
}
function closeSheet() {
  ui.openId = null;
  document.getElementById('sheet').hidden = true;
  document.getElementById('scrim').hidden = true;
}
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 400) + 'px'; }

/* --------------------------------------------------------- calendar editor */
function closeModal() { document.getElementById('modal').hidden = true; document.getElementById('modal-scrim').hidden = true; }
function showModal(...kids) {
  const m = document.getElementById('modal');
  fill(m, kids);
  m.hidden = false; document.getElementById('modal-scrim').hidden = false;
  const f = m.querySelector('input, button'); if (f) f.focus();
}

function openCalEditor(id) {
  const cal = id ? calById(id) : null;
  const draft = cal ? { ...cal } : { name: '', icon: CAL_ICONS[4], color: CAL_COLORS[state.calendars.length % CAL_COLORS.length], amounts: false };
  const suggestions = [['Work', '💼', '#2563EB', false], ['Bills', '💳', '#DB2777', true], ['Vacation', '🏖️', '#D97706', false],
    ['Health', '💪', '#16A34A', false], ['Study', '🎓', '#7C3AED', false], ['Home', '🏠', '#0F766E', false], ['Shopping', '🛒', '#DC2626', true]]
    .filter(([n]) => !state.calendars.some((c) => c.name.toLowerCase() === n.toLowerCase()));
  const name = h('input', { class: 'input', value: draft.name, placeholder: 'e.g. Work, Bills, Vacation', maxlength: '40', 'aria-label': 'Calendar name',
    oninput: (e) => { draft.name = e.target.value; preview(); } });
  const prev = h('div', { class: 'wcard demo' });
  const preview = () => {
    prev.style.setProperty('--cc', draft.color);
    fill(prev, h('div', { class: 'wt' }, h('span', { class: 'wi' }, draft.icon), h('span', { class: 'wn' }, draft.name || 'New calendar')),
      h('div', { class: 'ws' }, draft.amounts ? 'Next: Phone bill · Tue' : 'Next: your first task'), h('div', { class: 'wb' }, draft.amounts ? fmtMoney(0) : '0 open tasks'),
      h('div', { class: 'wbar' }, h('i', { style: { width: '0%' } })));
    icons.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.textContent === draft.icon));
    colors.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.c === draft.color));
  };
  const icons = h('div', { class: 'icon-grid' }, CAL_ICONS.map((ic) => h('button', { type: 'button', 'aria-label': 'Icon ' + ic, onclick: () => { draft.icon = ic; preview(); } }, ic)));
  const colors = h('div', { class: 'swatches' }, CAL_COLORS.map((c) => h('button', { type: 'button', dataset: { c }, style: { '--cc': c }, 'aria-label': 'Color ' + c, onclick: () => { draft.color = c; preview(); } })));
  const amounts = h('input', { type: 'checkbox', checked: draft.amounts, onchange: (e) => { draft.amounts = e.target.checked; preview(); } });
  const save = () => {
    const nm = draft.name.trim();
    if (!nm) { name.focus(); toast('Name needed', 'Give the calendar a name.'); return; }
    if (state.calendars.some((c) => c.id !== id && c.name.toLowerCase() === nm.toLowerCase())) { toast('Name taken', 'Another calendar already has that name.'); return; }
    if (cal) Object.assign(cal, { name: nm.slice(0, 40), icon: draft.icon, color: draft.color, amounts: draft.amounts });
    else { const c = normCal({ id: uid(), name: nm, icon: draft.icon, color: draft.color, amounts: draft.amounts, created: Date.now() }); state.calendars.push(c); ui.cal = c.id; }
    closeModal(); commit();
  };
  showModal(
    h('h2', null, cal ? 'Edit calendar' : 'New calendar'),
    !cal && suggestions.length ? h('div', { class: 'suggest' }, h('span', null, 'Quick start:'), suggestions.map(([n, ic, col, am]) =>
      h('button', { type: 'button', class: 'chip btnchip', onclick: () => { Object.assign(draft, { name: n, icon: ic, color: col, amounts: am }); name.value = n; amounts.checked = am; preview(); } }, ic + ' ' + n))) : null,
    prev,
    h('label', { class: 'field' }, h('span', null, 'Name'), name),
    h('div', { class: 'field' }, h('span', null, 'Icon'), icons),
    h('div', { class: 'field' }, h('span', null, 'Color'), colors),
    h('label', { class: 'toggle' }, amounts, h('span', null, h('b', null, 'Track amounts'), h('br'), h('small', null, 'Adds an amount to tasks and shows the monthly total. Great for bills and budgets.'))),
    h('div', { class: 'modal-actions' },
      cal && state.calendars.length > 1 ? h('button', { class: 'btn danger', type: 'button', onclick: () => confirmDeleteCal(cal) }, icon('trash'), 'Delete') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: closeModal }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'button', onclick: save }, cal ? 'Save' : 'Create')),
  );
  preview();
}

function confirmDeleteCal(cal) {
  const tasks = state.tasks.filter((t) => calOf(t).id === cal.id);
  const others = state.calendars.filter((c) => c.id !== cal.id);
  const finish = () => {
    state.calendars = others;
    if (ui.cal === cal.id) ui.cal = 'all';
    if (state.settings.openCal === cal.id) state.settings.openCal = 'all';
    closeModal(); commit();
    toast('Calendar deleted', cal.icon + ' ' + cal.name);
  };
  if (!tasks.length) { if (confirm(`Delete the “${cal.name}” calendar?`)) finish(); return; }
  const target = h('select', null, others.map((c) => h('option', { value: c.id }, c.icon + ' ' + c.name)));
  showModal(
    h('h2', null, `Delete “${cal.name}”?`),
    h('p', null, `It has ${plural(tasks.length, 'task')}. What should happen to them?`),
    h('div', { class: 'field' }, h('span', null, 'Move them to'), target),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn danger', type: 'button', onclick: () => {
        if (!confirm(`Delete “${cal.name}” and its ${plural(tasks.length, 'task')}? This cannot be undone.`)) return;
        const ids = new Set(tasks.map((t) => t.id));
        state.tasks = state.tasks.filter((t) => !ids.has(t.id));
        finish();
      } }, 'Delete the tasks too'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: () => openCalEditor(cal.id) }, 'Back'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { for (const t of tasks) t.cal = target.value; finish(); } }, 'Move & delete')),
  );
}

/* ------------------------------------------------------- calendar export */
async function openIcs(which) {
  const tasks = which === 'upcoming'
    ? state.tasks.filter((t) => t.due && t.due >= today() && t.status !== 'done')
    : state.tasks.filter((t) => t.id === which);
  if (!tasks.length) { toast('Nothing to add', 'There are no upcoming tasks with dates.'); return; }
  try { await flushSave(); } catch (e) { storageError(e); }
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    // Served by the service worker as a real .ics file, so the device offers to add it to its calendar app.
    location.href = 'cal/' + which + '.ics';
  } else {
    downloadFile(new Blob([buildIcs(tasks)], { type: 'text/calendar' }), 'tideline.ics');
  }
}

function downloadFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------------------------------------------------------- backup & sync */
function exportData() {
  stampNow();
  const { tasks, deleted, calendars, calDeleted, settings } = state;
  return JSON.stringify({ app: 'tideline', format: 3, exported: new Date().toISOString(), tasks, deleted, calendars, calDeleted, settings });
}

async function shareFile(data, name, title) {
  const file = new File([data], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  downloadFile(file, name);
  return true;
}

async function exportBackup() {
  await shareFile(exportData(), `tideline-backup-${today()}.json`, 'Tideline backup');
}

async function sendForSync() {
  const d = new Date();
  const name = `tideline-sync-${today()}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  if (await shareFile(exportData(), name, 'Tideline sync')) {
    state.settings.lastSent = Date.now(); save(); render();
    toast('Sync file ready', 'On the other device: Settings → Merge from file, then pick this file.', [], 7000);
  }
}

/** Read and check a Tideline file; returns its data or shows an error. */
async function readTidelineFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return null;
  if (f.size > 20 * 1024 * 1024) { toast('File too large', 'That does not look like a Tideline file.'); return null; }
  try {
    const data = JSON.parse(await f.text());
    if (!data || !Array.isArray(data.tasks)) throw new Error('bad');
    return {
      tasks: uniqById(data.tasks.slice(0, 20000).map(normTask)),
      deleted: normMap(data.deleted),
      calendars: uniqById(Array.isArray(data.calendars) ? data.calendars.slice(0, 200).map(normCal) : []),
      calDeleted: normMap(data.calDeleted),
      settings: data.settings && typeof data.settings === 'object' ? data.settings : null,
    };
  } catch {
    toast('Could not read file', 'That file is not a Tideline backup or sync file.');
    return null;
  }
}

async function mergeFromFile(e) {
  const remote = await readTidelineFile(e);
  if (!remote) return;
  stampNow(); // make sure this device's latest edits take part
  const { tasks, deleted, calendars, calDeleted, stats } = Sync.mergeStates(state, remote);
  state.tasks = tasks;
  state.deleted = deleted;
  state.calendars = calendars.length ? calendars : starterCals();
  state.calDeleted = calDeleted;
  if (ui.cal !== 'all' && !calById(ui.cal)) ui.cal = 'all';
  state.settings.lastMerge = Date.now();
  resetShadow();
  commit();
  const parts = [];
  if (stats.added) parts.push(plural(stats.added, 'new task'));
  if (stats.updated) parts.push(plural(stats.updated, 'task') + ' updated');
  if (stats.removed) parts.push(plural(stats.removed, 'task') + ' removed');
  toast('Merged', parts.length ? parts.join(' · ') + '.' : 'Already up to date. Nothing changed.', [], 6000);
}

async function importBackup(e) {
  const data = await readTidelineFile(e);
  if (!data) return;
  if (!confirm(`Replace the ${plural(state.tasks.length, 'task')} on this device with ${plural(data.tasks.length, 'task')} from the backup?\n\nTip: to combine both instead, use “Merge from file”.`)) return;
  state.tasks = data.tasks;
  state.deleted = data.deleted;
  state.calendars = data.calendars.length ? data.calendars : starterCals();
  state.calDeleted = data.calDeleted;
  ui.cal = 'all';
  if (data.settings) {
    const s = data.settings;
    state.settings = {
      ...state.settings,
      theme: ['auto', 'light', 'dark'].includes(s.theme) ? s.theme : 'auto',
      weekStart: s.weekStart === 0 ? 0 : 1,
      defaultRemind: s.defaultRemind == null || isNaN(Number(s.defaultRemind)) ? null : Number(s.defaultRemind),
    };
  }
  resetShadow();
  applyTheme(); commit();
  toast('Backup restored', plural(data.tasks.length, 'task') + ' loaded.');
}

function eraseAll() {
  if (!confirm('Erase every task on this device? This cannot be undone. Export a backup first if unsure.')) return;
  if (!confirm('Really erase everything?')) return;
  state.tasks = [];
  state.deleted = {}; // a fresh start: merging from another device later brings its tasks back
  resetShadow();
  commit();
  toast('All data erased');
}

/* ------------------------------------------------------------- reminders */
async function notify(t) {
  const when = t.time ? fmtTime(t.time) : fmtDate(t.due);
  toast('⏰ ' + (t.title || 'Reminder'), `Due ${fmtDate(t.due).toLowerCase()}${t.time ? ' at ' + when : ''}`, [
    ['Open', () => openSheet(t.id)],
    ['Snooze 10m', () => { t.snooze = Date.now() + 10 * 60000; save(); }],
    ['Done', () => setStatus(t, 'done')],
  ], 0);
  if ('Notification' in window && Notification.permission === 'granted' && navigator.serviceWorker) {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(t.title || 'Reminder', { body: `Due ${fmtDate(t.due).toLowerCase()}${t.time ? ' at ' + when : ''}`, tag: t.id, icon: 'icons/icon-192.png' });
    } catch { /* in-app toast already shown */ }
  }
}

function checkReminders() {
  const now = Date.now();
  let changed = false;
  for (const t of state.tasks) {
    if (t.status === 'done' || !t.due) continue;
    if (t.snooze && now >= t.snooze) { t.snooze = null; changed = true; notify(t); continue; }
    if (t.remind == null) continue;
    let at = dueAt(t).getTime(); // all-day tasks: 9 AM on the day
    if (t.time) at -= t.remind * 60000;
    else if (t.remind >= 1440) at -= Math.floor(t.remind / 1440) * 86400000; // 9 AM, N days before
    const key = `${t.due}|${t.time || ''}|${t.remind}`;
    if (now >= at && t.remindedKey !== key) {
      t.remindedKey = key; changed = true;
      if (now - at < 12 * 3600000) notify(t); // don't spam about long-past reminders
    }
  }
  if (changed) save();
}

/* --------------------------------------------------------------- quickbar */
function focusQuick() { const i = document.getElementById('quick-input'); i.focus(); i.scrollIntoView({ block: 'nearest' }); }

/** Which calendar a quick-add goes to: @name if given, else the one being viewed, else the default. */
function resolveCal(p) {
  if (p.calName) {
    const n = p.calName.replace(/[-_]/g, ' ');
    const c = state.calendars.find((x) => x.name.toLowerCase() === n || x.id === p.calName) ||
      state.calendars.find((x) => x.name.toLowerCase().startsWith(n));
    if (c) return { id: c.id };
    return { id: defaultCalId(), unknown: p.calName };
  }
  return { id: defaultCalId() };
}

function renderQuickPreview() {
  const val = document.getElementById('quick-input').value;
  const p = parseQuick(val);
  const box = document.getElementById('quick-preview');
  const due = p.due || ui.quickDate;
  const chips = [];
  if (due) chips.push(h('span', { class: 'chip accent' }, icon('calendar'), fmtDate(due),
    !p.due && ui.quickDate ? h('button', { class: 'x', type: 'button', 'aria-label': 'Clear date', onclick: () => { ui.quickDate = null; renderQuickPreview(); } }, '×') : null));
  if (p.time) chips.push(h('span', { class: 'chip accent' }, icon('clock'), fmtTime(p.time)));
  if (p.repeat) chips.push(h('span', { class: 'chip accent' }, icon('repeat'), REPEATS[p.repeat]));
  if (p.priority) chips.push(h('span', { class: 'chip accent' }, PRIOS[p.priority]));
  if (p.amount != null) chips.push(h('span', { class: 'chip accent' }, fmtMoney(p.amount)));
  const rc = resolveCal(p);
  if (rc.unknown) chips.push(h('span', { class: 'chip', style: { color: 'var(--overdue)' } }, `No calendar “${rc.unknown}”`));
  else { const c = calById(rc.id); chips.unshift(h('span', { class: 'chip calchip on', style: { '--cc': c.color } }, c.icon + ' ' + c.name)); }
  p.tags.forEach((g) => chips.push(h('span', { class: 'chip accent' }, '#' + g)));
  fill(box, ...(val.trim() || ui.quickDate ? chips : []));
}

function setupQuick() {
  const form = document.getElementById('quick');
  const input = document.getElementById('quick-input');
  input.addEventListener('input', renderQuickPreview);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = parseQuick(input.value);
    if (!p.title) { input.focus(); return; }
    if (!p.due && ui.quickDate) p.due = ui.quickDate;
    const rc = resolveCal(p);
    if (rc.unknown) p.title += ' @' + rc.unknown; // keep what was typed rather than lose it
    const t = addTask({ title: p.title, due: p.due, time: p.time, priority: p.priority, tags: p.tags, repeat: p.repeat, cal: rc.id, amount: p.amount });
    input.value = ''; ui.quickDate = null; renderQuickPreview();
    toast('Task added', `${t.title}${t.due ? ' · ' + fmtDate(t.due) : ''}${t.time ? ' ' + fmtTime(t.time) : ''}`, [['Open', () => openSheet(t.id)]]);
  });
}

/* ---------------------------------------------------------------- sidebar */
function setSidebar(v) {
  state.settings.sidebar = v;
  applySidebar();
  save();
  if (v === 'open') document.querySelector('.sidebar .nav-btn')?.focus();
}
function applySidebar() {
  document.documentElement.setAttribute('data-sidebar', state.settings.sidebar === 'closed' ? 'closed' : 'open');
}

/* ------------------------------------------------------------------ voice */
const SpeechRec = self.SpeechRecognition || self.webkitSpeechRecognition;
let rec = null;
function setupVoice() {
  const btn = document.getElementById('mic');
  const input = document.getElementById('quick-input');
  const form = document.getElementById('quick');
  btn.append(icon('mic'));
  const stop = () => { btn.classList.remove('listening'); form.classList.remove('listening'); btn.setAttribute('aria-label', 'Add a task by voice'); rec = null; };
  btn.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    if (!SpeechRec) {
      focusQuick();
      toast('Use keyboard dictation', 'Tap the 🎤 on your on-screen keyboard and say your task, e.g. “Call mom tomorrow at 6 pm”.', [], 6000);
      return;
    }
    const before = input.value ? input.value.trim() + ' ' : '';
    rec = new SpeechRec();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let txt = '';
      for (const r of e.results) txt += r[0].transcript;
      input.value = before + txt.trim();
      renderQuickPreview();
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        toast('Microphone blocked', 'Allow microphone access for this site in your browser settings, or use keyboard dictation (🎤 on the keyboard).', [], 7000);
      } else if (e.error === 'no-speech') {
        toast('Didn’t catch that', 'Tap the mic and try again.');
      } else if (e.error !== 'aborted') {
        toast('Voice input unavailable', 'Try the 🎤 on your keyboard instead.');
      }
    };
    rec.onend = () => {
      stop();
      if (input.value.trim()) { input.focus(); toast('Check and tap Add', 'Edit the text if needed — dates, times and #tags are already picked up.'); }
    };
    try {
      rec.start();
      btn.classList.add('listening'); form.classList.add('listening');
      btn.setAttribute('aria-label', 'Stop listening');
    } catch (err) {
      stop();
      toast('Voice input unavailable', 'Try the 🎤 on your keyboard instead.');
    }
  });
}

/* ------------------------------------------------------------------ theme */
function applyTheme() {
  const th = state.settings.theme;
  if (th === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', th);
  const dark = th === 'dark' || (th === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#16181D' : '#FAF8F5');
}

/* ------------------------------------------------------------------- boot */
async function boot() {
  try {
    const saved = await loadState();
    if (saved && Array.isArray(saved.tasks)) {
      state = { version: 3, tasks: uniqById(saved.tasks.map(normTask)), deleted: normMap(saved.deleted),
        calendars: uniqById(Array.isArray(saved.calendars) ? saved.calendars.map(normCal) : []), calDeleted: normMap(saved.calDeleted),
        settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) } };
    }
  } catch (e) {
    console.error(e);
    toast('Storage unavailable', 'Private Browsing can block storage. Tasks may not be saved.', [], 0);
  }
  if (!state.calendars.length) state.calendars = starterCals();
  ui.cal = calById(state.settings.openCal) ? state.settings.openCal : 'all';
  resetShadow();
  applyTheme();
  applySidebar();
  setupQuick();
  setupVoice();
  const openBtn = document.getElementById('sidebar-open');
  openBtn.append(icon('sidebar'));
  openBtn.addEventListener('click', () => setSidebar('open'));
  render();
  checkReminders();
  setInterval(checkReminders, 20000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkReminders(); render(); } });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  document.getElementById('scrim').addEventListener('click', closeSheet);
  document.getElementById('modal-scrim').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('modal').hidden) { closeModal(); return; }
    if (e.key === 'Escape' && ui.openId) { closeSheet(); return; }
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (!typing && !e.metaKey && !e.ctrlKey && (e.key === 'n' || e.key === '/')) { e.preventDefault(); focusQuick(); }
    if (!typing && e.key === '[') { e.preventDefault(); setSidebar(state.settings.sidebar === 'closed' ? 'open' : 'closed'); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); focusQuick(); }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
}

// Exposed for tests only.
self.__tideline = { parseQuick, normalizeSpoken, exportData, get state() { return state; }, nextDue: (t) => nextDue(t) };
boot();
