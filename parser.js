/* Rule-based email parser. Runs only on the phone: no email text leaves the device. */
(function (root) {
  'use strict';

  const MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
    september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
  };
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

  function pad(n) { return String(n).padStart(2, '0'); }
  function iso(y, m, d) {
    if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m, d));
    if (dt.getUTCMonth() !== m || dt.getUTCDate() !== d) return null;
    return `${y}-${pad(m + 1)}-${pad(d)}`;
  }

  function findTime(text) {
    let h, min, ap;
    const a = text.match(/\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/i);
    const b = text.match(/\b(\d{1,2})\s*(am|pm)\b/i);
    if (a) { h = parseInt(a[1], 10); min = a[2]; ap = (a[3] || '').toLowerCase(); }
    else if (b) { h = parseInt(b[1], 10); min = '00'; ap = b[2].toLowerCase(); }
    else return '';
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || parseInt(min, 10) > 59) return '';
    return `${pad(h)}:${min}`;
  }

  // Returns all dates found in text, in order, as {date, index}.
  function findDates(text) {
    const out = [];
    let m;
    const r1 = new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+' + MONTH_RE + ',?\\s+(\\d{4})\\b', 'gi');
    while ((m = r1.exec(text))) { const d = iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]); if (d) out.push({ date: d, index: m.index, end: m.index + m[0].length }); }
    const r2 = new RegExp('\\b' + MONTH_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b', 'gi');
    while ((m = r2.exec(text))) { const d = iso(+m[3], MONTHS[m[1].toLowerCase()], +m[2]); if (d) out.push({ date: d, index: m.index, end: m.index + m[0].length }); }
    const r3 = /\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b/g; // UK order: day/month/year
    while ((m = r3.exec(text))) { const d = iso(+m[3], +m[2] - 1, +m[1]); if (d) out.push({ date: d, index: m.index, end: m.index + m[0].length }); }
    const r4 = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
    while ((m = r4.exec(text))) { const d = iso(+m[1], +m[2] - 1, +m[3]); if (d) out.push({ date: d, index: m.index, end: m.index + m[0].length }); }
    return out.sort((a, b) => a.index - b.index);
  }

  const APPT_WORDS = /(appointment|consultation|scan|x-?ray|mri|booked|booking|scheduled|attend|visit|session)/i;

  function pickAppointmentDate(text) {
    const dates = findDates(text);
    if (!dates.length) return null;
    // Prefer a date that sits near an appointment word.
    let best = dates[0];
    for (const d of dates) {
      const around = text.slice(Math.max(0, d.index - 120), d.index + 40);
      if (APPT_WORDS.test(around)) { best = d; break; }
    }
    const time = findTime(text.slice(best.end, best.end + 60));
    return { date: best.date, time };
  }

  function findClaim(text) {
    const re = /\b(?:claim|authori[sz]ation|pre-?auth(?:ori[sz]ation)?)\s*(?:number|no\.?|ref(?:erence)?|code|#)?\s*(?:is|:|-)?\s*((?=[A-Z0-9\-\/]*\d)[A-Z0-9][A-Z0-9\-\/]{4,})/gi;
    for (const m of text.matchAll(re)) {
      const v = m[1].replace(/[.\-\/]+$/, '');
      if (/\d/.test(v)) return v;
    }
    return '';
  }

  function findSpecialist(text) {
    const labelled = text.match(/\b(?:consultant|specialist|clinician|practitioner|doctor)[ \t]*[:\-][ \t]*([^\n\r,]{3,60})/i);
    if (labelled) return labelled[1].trim();
    const re = /\b(Dr\.?|Doctor|Professor|Prof\.?|Mr\.?|Mrs\.?|Ms\.?|Miss)[ \t]+((?:[A-Z][a-zA-Z'\-]+[ \t]?){1,3})/g;
    const found = [];
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index - 8), m.index);
      if (/(dear|hello|hi)\s*$/i.test(before)) continue; // the patient being addressed
      const title = m[1].replace(/\.$/, '').replace(/^Doctor$/, 'Dr');
      const name = m[2].trim().replace(/[ \t]+(Will|On|At|Is|Has|For|And|The)$/, '');
      found.push({ medical: /^(Dr|Prof|Professor)$/.test(title), v: title + ' ' + name });
    }
    const med = found.find(f => f.medical);
    return med ? med.v : (found[0] ? found[0].v : '');
  }

  function findPlace(text) {
    const l = text.match(/\b(?:location|address|venue|where|clinic|hospital|site)\s*[:\-]\s*([^\n\r]{3,120})/i);
    if (l) return l[1].trim().replace(/\s{2,}/g, ' ');
    const n = text.match(/\b(?:at|to)\s+((?:the\s+)?(?:[A-Z][\w'&\-]*\s){0,5}(?:Hospital|Clinic|Centre|Center|Surgery|Medical Centre|Health Centre|Practice|Diagnostics))\b/);
    return n ? n[1].trim() : '';
  }

  function findNote(text, subject) {
    const m = text.match(/\b(?:follow[- ]?up|recommend(?:ed|s|ation)?|referr(?:al|ed)|next steps?)\b[^.\n\r]{0,140}/i);
    return m ? m[0].trim() : (subject || '').trim();
  }

  function parseEmail(msg) {
    const subject = msg.subject || '';
    const body = (msg.body || '').replace(/\u00a0/g, ' ');
    const text = subject + '\n' + body;
    const appt = pickAppointmentDate(text);
    return {
      date: appt ? appt.date : (msg.receivedDateTime || '').slice(0, 10),
      time: appt ? appt.time : '',
      dateGuessed: !appt,
      place: findPlace(text),
      specialist: findSpecialist(text),
      claim: findClaim(text),
      note: findNote(text, subject),
      noteFromSubject: findNote(text, '') === ''
    };
  }

  // Quick relevance check so newsletters and marketing are skipped.
  function looksMedical(msg) {
    const t = ((msg.subject || '') + ' ' + (msg.body || '').slice(0, 3000)).toLowerCase();
    if (/(unsubscribe|newsletter|offer|% off|webinar)/.test(t) && !/(appointment|claim)/.test(t)) return false;
    return /(appointment|consultation|claim|clinic|hospital|referr|specialist|dr\.? |doctor|scan|x-?ray|mri|physio|axa|doctors ?pa)/.test(t);
  }

  const api = { parseEmail, looksMedical, findDates, findClaim, findSpecialist, findPlace, findTime };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MedParser = api;
})(this);
