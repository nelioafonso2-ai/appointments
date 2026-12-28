/* Reads mail from Microsoft Graph and puts medical emails in the review queue. Runs only on the phone. */
(function () {
  'use strict';
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  const SELECT = 'id,internetMessageId,subject,from,receivedDateTime,body,webLink';

  async function get(url, token, signal) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(url, { signal, headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"' } });
      if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 1500 * (attempt + 1))); continue; }
      if (r.status === 401) { const e = new Error('Signed out'); e.code = 'auth'; throw e; }
      if (!r.ok) throw new Error(`Mail read failed (${r.status})`);
      return r.json();
    }
    throw new Error('Microsoft is busy, try again later');
  }

  function toMsg(m) {
    const a = (m.from && m.from.emailAddress) || {};
    return {
      id: m.id, messageId: m.internetMessageId, subject: m.subject, from: a.name || a.address || '',
      body: m.body && m.body.content, receivedDateTime: m.receivedDateTime, webLink: m.webLink
    };
  }

  // Full past scan: keyword searches across all folders, limited to the last N years.
  // onProgress(percent, text)
  async function backfill(token, since, onProgress, signal) {
    const found = new Map();
    const terms = window.APP_CONFIG.SEARCH_TERMS;
    for (let i = 0; i < terms.length; i++) {
      let url = `${GRAPH}/me/messages?$search=${encodeURIComponent('"' + terms[i] + '"')}&$select=${SELECT}&$top=50`;
      let pages = 0;
      while (url && pages < 20) {
        onProgress(5 + 90 * (i + pages / 20) / terms.length, `Searching “${terms[i]}” (${i + 1} of ${terms.length})…`);
        const j = await get(url, token, signal);
        for (const m of j.value || []) if (m.receivedDateTime >= since) found.set(m.id, toMsg(m));
        url = j['@odata.nextLink']; pages++;
      }
    }
    return [...found.values()];
  }

  // Later runs: everything received since the last sync, checked by the parser.
  async function incremental(token, since, onProgress, signal) {
    const out = [];
    let url = `${GRAPH}/me/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=receivedDateTime desc&$select=${SELECT}&$top=50`;
    let pages = 0;
    while (url && pages < 40) {
      onProgress(Math.min(90, 20 + pages * 10), 'Checking new emails…');
      const j = await get(url, token, signal);
      for (const m of j.value || []) out.push(toMsg(m));
      url = j['@odata.nextLink']; pages++;
    }
    return out;
  }

  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // The entry about the same appointment: same date and specialist (or one side has no specialist).
  function findTwin(list, p) {
    const sameDay = list.filter(r => r.date === p.date);
    const exact = sameDay.find(r => norm(r.specialist) && norm(r.specialist) === norm(p.specialist));
    if (exact) return exact;
    // A date taken from "received on" says nothing about the appointment, so it needs a matching name too.
    return sameDay.find(r => !p.dateGuessed && !r.dateGuessed && (!norm(r.specialist) || !norm(p.specialist)));
  }

  // Adds the email's details to an entry without overwriting what is there. Returns true if anything was added.
  function addDetails(t, p) {
    let changed = false;
    if (p.claim && t.claim && norm(p.claim) !== norm(t.claim) && !(t.note || '').includes(p.claim)) {
      t.note = [t.noteFromSubject ? '' : t.note, 'Also claim ' + p.claim].filter(Boolean).join('; ');
      t.noteFromSubject = false; changed = true;
    }
    for (const f of ['time', 'place', 'specialist', 'claim']) if (!t[f] && p[f]) { t[f] = p[f]; changed = true; }
    if (!p.noteFromSubject && p.note && !(t.note || '').includes(p.note)) {
      t.note = t.noteFromSubject || !t.note ? p.note : t.note + '; ' + p.note;
      t.noteFromSubject = false; changed = true;
    }
    return changed;
  }

  // Puts new medical emails in data.queue for review. Every email looked at is remembered in seenIds,
  // so one that was saved or dismissed never comes back.
  function enqueue(data, msgs) {
    const seen = new Set(data.seenIds);
    let added = 0;
    for (const m of msgs.sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime))) {
      // The internet message id stays the same when an email is moved to another folder; Microsoft's own id may not.
      const ids = [m.id, m.messageId].filter(Boolean);
      const known = ids.some(id => seen.has(id));
      ids.forEach(id => seen.add(id));
      if (known || !window.MedParser.looksMedical(m)) continue;

      const p = window.MedParser.parseEmail(m);
      const changeAlert = /\b(cancell?ed|rescheduled|has been moved)\b/i.test((m.subject || '') + '\n' + (m.body || ''));
      const mail = { subject: (m.subject || '').trim(), from: m.from, received: m.receivedDateTime, webLink: m.webLink || '' };

      const waiting = findTwin(data.queue, p);
      if (waiting) {
        addDetails(waiting, p);
        waiting.emails.push(mail);
        waiting.changeAlert = waiting.changeAlert || changeAlert;
        continue;
      }
      const saved = findTwin(data.records, p);
      if (saved && !changeAlert && !addDetails({ ...saved }, p)) continue; // e.g. a reminder that says nothing new
      data.queue.push({
        id: crypto.randomUUID(), date: p.date, time: p.time, place: p.place, specialist: p.specialist, claim: p.claim,
        note: p.note, noteFromSubject: p.noteFromSubject, dateGuessed: p.dateGuessed, changeAlert, emails: [mail]
      });
      added++;
    }
    data.seenIds = [...seen];
    return added;
  }

  window.Sync = { backfill, incremental, enqueue, findTwin, addDetails };
})();
