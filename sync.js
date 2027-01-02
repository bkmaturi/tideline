/* Tideline sync: merge logic shared by file/AirDrop sync (and future cloud sync).
 *
 * Every synced detail of a task carries its own "last edited" time (task.mt[field]).
 * When two copies meet, the newer edit of each detail wins, so edits to different
 * details of the same task are both kept. Steps (subtasks) merge by id, progress
 * updates are combined, and deletions are remembered as tombstones so a deleted
 * task doesn't come back, unless it was edited after it was deleted.
 */
(function (g) {
  'use strict';

  /** Task details that sync. Reminder-fired/snooze flags stay per device. */
  const FIELDS = ['title', 'notes', 'status', 'priority', 'due', 'time', 'remind', 'repeat', 'tags', 'completed', 'cal', 'amount'];
  /** Calendar (category) details that sync. */
  const CAL_FIELDS = ['name', 'color', 'icon', 'amounts'];
  /** A device clock can be at most this far ahead before its times are capped. */
  const FUTURE_SLACK = 60 * 60 * 1000;
  /** Tombstones older than this are forgotten. */
  const TOMBSTONE_TTL = 400 * 24 * 60 * 60 * 1000;

  const j = (v) => JSON.stringify(v === undefined ? null : v);
  const isNum = (n) => typeof n === 'number' && isFinite(n) && n > 0;

  /* A clock that never goes backwards and never repeats, even if edits come
     in faster than a millisecond or the wall clock steps back. */
  let last = 0;
  function stamp() {
    last = Math.max(Date.now(), last + 1);
    return last;
  }
  function observe(ts) {
    if (isNum(ts) && ts > last && ts <= Date.now() + FUTURE_SLACK) last = ts;
  }

  function maxStamp(t) {
    let m = 0;
    for (const v of Object.values(t.mt || {})) if (isNum(v) && v > m) m = v;
    for (const s of t.subtasks || []) if (isNum(s.t) && s.t > m) m = s.t;
    return m;
  }
  function observeState(state) {
    for (const t of state.tasks) observe(maxStamp(t));
    for (const c of state.calendars || []) observe(maxStamp(c));
    for (const v of Object.values(state.deleted || {})) observe(v);
    for (const v of Object.values(state.calDeleted || {})) observe(v);
  }

  /* ---- change tracking: compare against the last saved snapshot ---- */
  function snapshot(state) {
    const cals = new Map();
    for (const c of state.calendars || []) cals.set(c.id, Object.fromEntries(CAL_FIELDS.map((k) => [k, j(c[k])])));
    const snap = new Map();
    snap.cals = cals;
    for (const t of state.tasks) {
      snap.set(t.id, {
        f: Object.fromEntries(FIELDS.map((k) => [k, j(t[k])])),
        subs: new Map((t.subtasks || []).map((s) => [s.id, j([s.title, s.done])])),
        upds: new Set((t.updates || []).map((u) => u.id)),
      });
    }
    return snap;
  }

  /** Stamp everything that changed since `snap`; returns the new snapshot. */
  function stampChanges(state, snap) {
    state.deleted = state.deleted || {};
    const seen = new Set();
    for (const t of state.tasks) {
      seen.add(t.id);
      t.mt = t.mt || {};
      t.gone = t.gone || {};
      const prev = snap.get(t.id);
      if (!prev) { // new, duplicated, or un-deleted task: all of it counts as edited now
        const now = stamp();
        for (const k of FIELDS) t.mt[k] = now;
        t.mt.$ = now;
        for (const s of t.subtasks) { s.t = now; if (!s.c) s.c = now; }
        delete state.deleted[t.id];
        continue;
      }
      for (const k of FIELDS) if (prev.f[k] !== j(t[k])) t.mt[k] = stamp();
      const subIds = new Set();
      for (const s of t.subtasks) {
        subIds.add(s.id);
        if (prev.subs.get(s.id) !== j([s.title, s.done])) { s.t = stamp(); if (!s.c) s.c = s.t; }
      }
      for (const id of prev.subs.keys()) if (!subIds.has(id)) t.gone[id] = stamp();
      const updIds = new Set(t.updates.map((u) => u.id));
      for (const id of prev.upds) if (!updIds.has(id)) t.gone[id] = stamp();
    }
    for (const id of snap.keys()) if (!seen.has(id)) state.deleted[id] = stamp();

    // calendars: same idea, one level simpler
    state.calDeleted = state.calDeleted || {};
    const prevCals = snap.cals || new Map();
    const seenCals = new Set();
    for (const c of state.calendars || []) {
      seenCals.add(c.id);
      c.mt = c.mt || {};
      const prev = prevCals.get(c.id);
      if (!prev) {
        const now = stamp();
        for (const k of CAL_FIELDS) c.mt[k] = now;
        c.mt.$ = now;
        delete state.calDeleted[c.id];
        continue;
      }
      for (const k of CAL_FIELDS) if (prev[k] !== j(c[k])) c.mt[k] = stamp();
    }
    for (const id of prevCals.keys()) if (!seenCals.has(id)) state.calDeleted[id] = stamp();
    return snapshot(state);
  }

  /* ---- merging two copies ---- */
  function clampTimes(t, cap) {
    const c = (v) => (isNum(v) ? Math.min(v, cap) : 0);
    const mt = {};
    for (const [k, v] of Object.entries(t.mt || {})) mt[k] = c(v);
    const gone = {};
    for (const [k, v] of Object.entries(t.gone || {})) gone[k] = c(v);
    return t.subtasks ? { ...t, mt, gone, subtasks: t.subtasks.map((s) => ({ ...s, t: c(s.t) })) } : { ...t, mt };
  }

  /** Pick the winner between two values deterministically, so every device agrees. */
  function newer(ta, va, tb, vb) {
    if (tb !== ta) return tb > ta;
    return j(vb) > j(va);
  }

  function mergeTask(a, b) {
    const m = { ...a, mt: {}, gone: {} };
    for (const k of FIELDS) {
      const ta = (a.mt && a.mt[k]) || 0, tb = (b.mt && b.mt[k]) || 0;
      m[k] = newer(ta, a[k], tb, b[k]) ? JSON.parse(j(b[k])) : a[k];
      m.mt[k] = Math.max(ta, tb);
    }
    m.mt.$ = Math.max((a.mt && a.mt.$) || 0, (b.mt && b.mt.$) || 0);
    m.created = Math.min(a.created || Infinity, b.created || Infinity);
    if (!isFinite(m.created)) m.created = Date.now();

    for (const src of [a.gone || {}, b.gone || {}]) {
      for (const [id, ts] of Object.entries(src)) m.gone[id] = Math.max(m.gone[id] || 0, ts);
    }

    // steps: union by id, newest version of each, minus ones deleted after their last edit
    const subs = new Map();
    for (const s of a.subtasks || []) subs.set(s.id, s);
    for (const s of b.subtasks || []) {
      const cur = subs.get(s.id);
      if (!cur || newer(cur.t || 0, [cur.title, cur.done], s.t || 0, [s.title, s.done])) subs.set(s.id, { ...s });
    }
    // same order on every device: by when each step was added (stable for older steps)
    m.subtasks = [...subs.values()].filter((s) => !(m.gone[s.id] >= (s.t || 0)))
      .map((s, i) => [s, i]).sort((x, y) => ((x[0].c || 0) - (y[0].c || 0)) || x[1] - y[1]).map((x) => x[0]);

    // progress updates: everything from both, minus deleted ones, newest first
    const upds = new Map();
    for (const u of [...(a.updates || []), ...(b.updates || [])]) if (!upds.has(u.id)) upds.set(u.id, u);
    m.updates = [...upds.values()].filter((u) => !m.gone[u.id]).sort((x, y) => y.at - x.at || (x.id < y.id ? -1 : 1));
    return m;
  }

  function mergeCalendars(local, remote, cap) {
    const deleted = { ...(local.calDeleted || {}) };
    for (const [id, ts] of Object.entries(remote.calDeleted || {})) {
      if (isNum(ts)) deleted[id] = Math.max(deleted[id] || 0, Math.min(ts, cap));
    }
    const L = new Map((local.calendars || []).map((c) => [c.id, c]));
    const R = new Map((remote.calendars || []).map((c) => [c.id, clampTimes(c, cap)]));
    const out = [];
    for (const id of [...L.keys(), ...[...R.keys()].filter((x) => !L.has(x))]) {
      const a = L.get(id), b = R.get(id);
      let m = a || b;
      if (a && b) {
        m = { ...a, mt: {} };
        for (const k of CAL_FIELDS) {
          const ta = (a.mt && a.mt[k]) || 0, tb = (b.mt && b.mt[k]) || 0;
          m[k] = newer(ta, a[k], tb, b[k]) ? JSON.parse(j(b[k])) : a[k];
          m.mt[k] = Math.max(ta, tb);
        }
        m.mt.$ = Math.max((a.mt && a.mt.$) || 0, (b.mt && b.mt.$) || 0);
        m.created = Math.min(a.created || Infinity, b.created || Infinity);
      }
      if (deleted[id] >= maxStamp(m)) continue;
      delete deleted[id];
      out.push(m);
    }
    out.sort((x, y) => (x.created - y.created) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return { calendars: out, calDeleted: deleted };
  }

  /** What a person would call "changed" (ignores sync bookkeeping). */
  function visible(t) {
    return j([FIELDS.map((k) => t[k]), (t.subtasks || []).map((s) => [s.id, s.title, s.done]), (t.updates || []).map((u) => u.id)]);
  }

  /**
   * Merge `remote` into `local`. Both are { tasks, deleted, calendars, calDeleted }.
   * Returns { tasks, deleted, calendars, calDeleted, stats: { added, updated, removed } }.
   */
  function mergeStates(local, remote) {
    const now = Date.now();
    const cap = now + FUTURE_SLACK;
    const deleted = { ...(local.deleted || {}) };
    for (const [id, ts] of Object.entries(remote.deleted || {})) {
      if (isNum(ts)) deleted[id] = Math.max(deleted[id] || 0, Math.min(ts, cap));
    }
    const L = new Map(local.tasks.map((t) => [t.id, t]));
    const R = new Map(remote.tasks.map((t) => [t.id, clampTimes(t, cap)]));
    const order = [...L.keys(), ...[...R.keys()].filter((id) => !L.has(id))];
    const tasks = [];
    const stats = { added: 0, updated: 0, removed: 0 };

    for (const id of order) {
      const a = L.get(id), b = R.get(id);
      let m;
      if (a && b) m = mergeTask(a, b);
      else if (a) m = a;
      else m = { ...b, remindedKey: null, snooze: null };
      const alive = !(deleted[id] >= maxStamp(m));
      if (alive) {
        delete deleted[id];
        tasks.push(m);
        if (!a) stats.added++;
        else if (b && visible(a) !== visible(m)) stats.updated++;
      } else if (a) {
        stats.removed++;
      }
    }
    tasks.sort((x, y) => (x.created - y.created) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    for (const [id, ts] of Object.entries(deleted)) if (now - ts > TOMBSTONE_TTL) delete deleted[id];
    const { calendars, calDeleted } = mergeCalendars(local, remote, cap);
    for (const [id, ts] of Object.entries(calDeleted)) if (now - ts > TOMBSTONE_TTL) delete calDeleted[id];
    return { tasks, deleted, calendars, calDeleted, stats };
  }

  g.TidelineSync = { FIELDS, CAL_FIELDS, stamp, observe, observeState, snapshot, stampChanges, mergeStates, maxStamp };
})(self);
