/* Sync merge tests: two simulated devices, every case from the README table. Run: node tests/sync.test.js */
global.self = global;
let NOW = 1_000_000_000_000;
Date.now = () => NOW;
require(require('path').join(__dirname, '..', 'sync.js'));
const S = self.TidelineSync;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  FAIL:', m); } };
const clone = (x) => JSON.parse(JSON.stringify(x));
const task = (id, p = {}) => ({ id, title: id, notes: '', status: 'planned', priority: 0, due: null, time: null, remind: null, repeat: null, tags: [], completed: null, subtasks: [], updates: [], created: NOW, mt: {}, gone: {}, ...p });
class Device {
  constructor(state) { this.state = state ? clone(state) : { tasks: [], deleted: {} }; this.snap = S.snapshot(this.state); }
  edit(fn) { fn(this.state); this.snap = S.stampChanges(this.state, this.snap); }
  file() { this.snap = S.stampChanges(this.state, this.snap); return clone(this.state); }
  merge(file) { this.snap = S.stampChanges(this.state, this.snap); const r = S.mergeStates(this.state, file); this.state.tasks = r.tasks; this.state.deleted = r.deleted; this.snap = S.snapshot(this.state); return r.stats; }
  get(id) { return this.state.tasks.find((t) => t.id === id); }
}
const sync = (a, b) => { b.merge(a.file()); a.merge(b.file()); };
const same = (a, b) => JSON.stringify(a.state.tasks.map(t => [t.id, S.FIELDS.map(k => t[k]), t.subtasks.map(s => [s.id, s.title, s.done]), t.updates.map(u => u.id)])) ===
                       JSON.stringify(b.state.tasks.map(t => [t.id, S.FIELDS.map(k => t[k]), t.subtasks.map(s => [s.id, s.title, s.done]), t.updates.map(u => u.id)]));
function setup() { const ipad = new Device(); ipad.edit(s => s.tasks.push(task('T', { title: 'Plan trip', due: '2027-01-08' }))); NOW += 1000; const phone = new Device(); phone.merge(ipad.file()); NOW += 1000; return [ipad, phone]; }

console.log('1. Two new tasks on the same day, one per device');
{ const ipad = new Device(), phone = new Device();
  ipad.edit(s => s.tasks.push(task('A', { title: 'Dentist 3pm', due: '2027-01-08' }))); NOW += 10;
  phone.edit(s => s.tasks.push(task('B', { title: 'Call bank', due: '2027-01-08' }))); NOW += 10;
  sync(ipad, phone);
  ok(ipad.state.tasks.length === 2 && phone.state.tasks.length === 2, 'both devices have both tasks'); ok(same(ipad, phone), 'devices match'); }

console.log('2. Different details of the same task edited on each device');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].due = '2027-01-15'; }); NOW += 5 * 60000;
  phone.edit(s => { s.tasks[0].title = 'Plan Goa trip'; }); NOW += 1000;
  sync(ipad, phone);
  ok(ipad.get('T').due === '2027-01-15' && ipad.get('T').title === 'Plan Goa trip', 'both edits kept'); ok(same(ipad, phone), 'devices match'); }

console.log('3. Same detail edited on both: later edit wins');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].due = '2027-01-15'; }); NOW += 5 * 60000;
  phone.edit(s => { s.tasks[0].due = '2027-01-18'; }); NOW += 1000;
  sync(ipad, phone);
  ok(ipad.get('T').due === '2027-01-18', 'later date wins'); ok(same(ipad, phone), 'devices match'); }

console.log('4. Done on one device, notes edited on the other');
{ const [ipad, phone] = setup();
  phone.edit(s => { s.tasks[0].notes = 'Book hotel near beach'; }); NOW += 8 * 60000;
  ipad.edit(s => { s.tasks[0].status = 'done'; s.tasks[0].completed = NOW; }); NOW += 1000;
  sync(ipad, phone);
  ok(ipad.get('T').status === 'done' && ipad.get('T').notes === 'Book hotel near beach', 'done + notes'); ok(same(ipad, phone), 'devices match'); }

console.log('5. Each device adds a different step');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].subtasks.push({ id: 's1', title: 'Book flights', done: false }); }); NOW += 10;
  phone.edit(s => { s.tasks[0].subtasks.push({ id: 's2', title: 'Pack bag', done: false }); }); NOW += 10;
  sync(ipad, phone);
  ok(ipad.get('T').subtasks.map(x => x.title).sort().join() === 'Book flights,Pack bag', 'both steps'); ok(same(ipad, phone), 'devices match'); }

console.log('6. Each device posts a progress update');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].updates.unshift({ id: 'u1', at: NOW, text: 'Flights booked' }); }); NOW += 60000;
  phone.edit(s => { s.tasks[0].updates.unshift({ id: 'u2', at: NOW, text: 'Hotel shortlisted' }); }); NOW += 10;
  sync(ipad, phone);
  ok(ipad.get('T').updates.map(u => u.id).join() === 'u2,u1', 'both updates, newest first'); ok(same(ipad, phone), 'devices match'); }

console.log('7. Deleted on one device, edited LATER on the other: comes back with the edit');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks = []; }); NOW += 5 * 60000;
  phone.edit(s => { s.tasks[0].notes = 'still needed!'; }); NOW += 10;
  sync(ipad, phone);
  ok(ipad.get('T') && ipad.get('T').notes === 'still needed!', 'task restored on iPad with edit'); ok(same(ipad, phone), 'devices match'); }

console.log('8. Edited on one device, deleted LATER on the other: stays deleted');
{ const [ipad, phone] = setup();
  phone.edit(s => { s.tasks[0].notes = 'old edit'; }); NOW += 5 * 60000;
  ipad.edit(s => { s.tasks = []; }); NOW += 10;
  const st = phone.merge(ipad.file());
  ok(!phone.get('T') && st.removed === 1, 'deleted on phone'); ipad.merge(phone.file()); ok(!ipad.get('T'), 'still gone on iPad'); }

console.log('9. Deleted task does not come back from an old sync file');
{ const [ipad, phone] = setup();
  const oldFile = phone.file(); NOW += 1000;
  ipad.edit(s => { s.tasks = []; }); NOW += 1000;
  ipad.merge(oldFile);
  ok(!ipad.get('T'), 'not resurrected'); }

console.log('10. Step removed on one device stays removed; step ticked on the other is kept');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].subtasks.push({ id: 's1', title: 'A', done: false }, { id: 's2', title: 'B', done: false }); }); NOW += 10;
  sync(ipad, phone); NOW += 10;
  ipad.edit(s => { s.tasks[0].subtasks = s.tasks[0].subtasks.filter(x => x.id !== 's1'); }); NOW += 10;
  phone.edit(s => { s.tasks[0].subtasks[1].done = true; }); NOW += 10;
  sync(ipad, phone);
  const subs = ipad.get('T').subtasks; ok(subs.length === 1 && subs[0].id === 's2' && subs[0].done, 'A gone, B ticked'); ok(same(ipad, phone), 'devices match'); }

console.log('11. Merging the same file twice changes nothing');
{ const [ipad, phone] = setup();
  phone.edit(s => { s.tasks[0].title = 'X'; }); NOW += 10; const f = phone.file();
  ipad.merge(f); const before = JSON.stringify(ipad.state.tasks); const st = ipad.merge(f);
  ok(JSON.stringify(ipad.state.tasks) === before && st.added + st.updated + st.removed === 0, 'idempotent'); }

console.log('12. Device clock 1 day ahead cannot dominate forever');
{ const [ipad, phone] = setup();
  const realNow = NOW; NOW = realNow + 24 * 3600000; // phone clock wrong
  phone.edit(s => { s.tasks[0].title = 'from fast clock'; }); const f = phone.file(); NOW = realNow + 10;
  ipad.merge(f); NOW += 2 * 3600000; // two hours later, real edit on iPad
  ipad.edit(s => { s.tasks[0].title = 'real later edit'; });
  ok(ipad.get('T').title === 'real later edit', 'later real edit wins after cap'); }

console.log('13. Old backups without sync info merge safely (newer local edits win)');
{ const [ipad] = setup(); ipad.edit(s => { s.tasks[0].title = 'new title'; });
  const legacy = { tasks: [{ ...task('T', { title: 'old title', created: NOW - 86400000 }), mt: undefined }, task('L', { title: 'legacy only', created: NOW - 86400000 })], deleted: {} };
  // mimic app normalisation: missing times = created
  legacy.tasks.forEach(t => { t.mt = Object.fromEntries([...S.FIELDS, '$'].map(k => [k, t.created])); });
  ipad.merge(legacy); ok(ipad.get('T').title === 'new title' && ipad.get('L'), 'local newer kept, legacy task added'); }

NOW += 25 * 3600000; // the simulated devices share one clock: move past test 13's fast clock

console.log('14. Calendars: rename on one device, new calendar on the other');
{ const cal = (id, name, p = {}) => ({ id, name, icon: '📅', color: '#000000', amounts: false, created: 1, mt: { name: 1, color: 1, icon: 1, amounts: 1, $: 1 }, ...p });
  const base = { tasks: [], deleted: {}, calendars: [cal('personal', 'Personal'), cal('work', 'Work')], calDeleted: {} };
  const ipad = new Device(base), phone = new Device(base);
  phone.edit(s => { s.calendars.find(c => c.id === 'work').name = 'Career'; }); NOW += 10;
  ipad.edit(s => { s.calendars.push(cal('study', 'Study', { created: NOW })); }); NOW += 10;
  const m = (d, f) => { d.snap = S.stampChanges(d.state, d.snap); const r = S.mergeStates(d.state, f); Object.assign(d.state, { tasks: r.tasks, deleted: r.deleted, calendars: r.calendars, calDeleted: r.calDeleted }); d.snap = S.snapshot(d.state); };
  m(ipad, phone.file()); m(phone, ipad.file());
  const names = (d) => d.state.calendars.map(c => c.name).join();
  ok(names(ipad) === 'Personal,Career,Study' && names(phone) === names(ipad), 'rename + new calendar on both (' + names(ipad) + ')');
  console.log('15. Calendars: deleted on one device stays deleted; edited later comes back');
  ipad.edit(s => { s.calendars = s.calendars.filter(c => c.id !== 'study'); }); NOW += 10;
  m(phone, ipad.file()); ok(!phone.state.calendars.some(c => c.id === 'study'), 'deleted everywhere');
  phone.edit(s => { s.calendars = s.calendars.filter(c => c.id !== 'work'); }); NOW += 10;
  ipad.edit(s => { s.calendars.find(c => c.id === 'work').color = '#ff0000'; }); NOW += 10;
  m(phone, ipad.file()); ok(phone.state.calendars.some(c => c.id === 'work' && c.color === '#ff0000'), 'edited after delete → restored'); }

console.log('16. A task moved to another calendar on one device, renamed on the other');
{ const [ipad, phone] = setup();
  ipad.edit(s => { s.tasks[0].cal = 'vacation'; s.tasks[0].amount = 450; }); NOW += 10;
  phone.edit(s => { s.tasks[0].title = 'Plan Goa trip'; }); NOW += 10;
  sync(ipad, phone);
  const t = ipad.get('T'); ok(t.cal === 'vacation' && t.amount === 450 && t.title === 'Plan Goa trip', 'calendar, amount and title all kept'); ok(same(ipad, phone), 'devices match'); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
