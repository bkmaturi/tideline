/* Shared helpers used by both the app (app.js) and the service worker (sw.js). */
(function (g) {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');

  function ymd(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseYmd(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  }
  function fmtLocal(d) {
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      'T' + pad(d.getHours()) + pad(d.getMinutes()) + '00';
  }
  function esc(s) {
    return String(s || '')
      .replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,').replace(/;/g, '\\;');
  }
  function fold(line) {
    const out = [];
    let rest = Array.from(line); // split by code point, not UTF-16 unit
    while (rest.length > 60) {
      out.push(rest.slice(0, 60).join(''));
      rest = [' '].concat(rest.slice(60));
    }
    out.push(rest.join(''));
    return out.join('\r\n');
  }

  const RRULE = {
    daily: 'FREQ=DAILY',
    weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    weekly: 'FREQ=WEEKLY',
    monthly: 'FREQ=MONTHLY',
  };

  /** Build an iCalendar (.ics) file for calendar apps (Apple, Google, Outlook) from a list of tasks. */
  function buildIcs(tasks) {
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tideline//Planner//EN',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    for (const t of tasks) {
      if (!t.due) continue;
      L.push('BEGIN:VEVENT', 'UID:' + t.id + '@tideline', 'DTSTAMP:' + stamp);
      if (t.time) {
        const st = parseYmd(t.due);
        const [hh, mm] = t.time.split(':').map(Number);
        st.setHours(hh, mm, 0, 0);
        const en = new Date(st.getTime() + 30 * 60000);
        L.push('DTSTART:' + fmtLocal(st), 'DTEND:' + fmtLocal(en));
      } else {
        L.push('DTSTART;VALUE=DATE:' + t.due.replace(/-/g, ''),
          'DTEND;VALUE=DATE:' + ymd(addDays(parseYmd(t.due), 1)).replace(/-/g, ''));
      }
      L.push('SUMMARY:' + esc(t.title || 'Task'));
      const subs = (t.subtasks || []).map((s) => (s.done ? '[x] ' : '[ ] ') + s.title).join('\n');
      const desc = [t.notes, subs].filter(Boolean).join('\n\n');
      if (desc) L.push('DESCRIPTION:' + esc(desc));
      if (t.tags && t.tags.length) L.push('CATEGORIES:' + t.tags.map(esc).join(','));
      if (RRULE[t.repeat]) L.push('RRULE:' + RRULE[t.repeat]);
      if (t.remind != null) {
        let trig;
        if (t.time) trig = '-PT' + Number(t.remind) + 'M';
        else if (t.remind >= 1440) trig = '-PT' + (Number(t.remind) - 540) + 'M'; // 9am, days before
        else trig = 'PT9H'; // all-day task: remind at 9am on the day
        L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(t.title || 'Reminder'),
          'TRIGGER:' + trig, 'END:VALARM');
      }
      L.push('END:VEVENT');
    }
    L.push('END:VCALENDAR');
    return L.map(fold).join('\r\n') + '\r\n';
  }

  g.Shared = { pad, ymd, parseYmd, addDays, buildIcs };
})(self);
