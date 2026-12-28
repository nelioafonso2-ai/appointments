/* Appointments: screens and actions. Email text is only ever shown with textContent, never as HTML. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DAY = 24 * 3600 * 1000;
  const LOCK_AFTER_MS = 2 * 60 * 1000;
  let data = null;          // decrypted data, only in memory while unlocked
  let editing = null;       // { record, item }: what the edit sheet is saving to
  let pending = null;       // sign-in result waiting for unlock
  let scan = null;          // the email check that is running
  let hiddenAt = 0;

  /* ---------- helpers ---------- */
  function show(id) { for (const s of ['lock', 'main']) $(s).hidden = s !== id; }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), u = document.createElementNS(ns, 'use');
    s.setAttribute('class', 'ico'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#i-' + name);
    s.append(u); return s;
  }
  function button(cls, text, onclick) { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  function isoLocal(d) { return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); }
  const today = () => isoLocal(new Date());
  function fmtDate(iso, time) {
    if (!iso) return 'No date';
    const s = new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    return time ? `${s} • ${time}` : s;
  }
  const fmtWhen = iso => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtDay = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

  let toastTimer = 0;
  function toast(msg, undo) {
    $('toast-text').textContent = msg;
    $('toast-undo').hidden = !undo;
    $('toast-undo').onclick = undo ? () => { hideToast(); undo(); } : null;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, undo ? 6000 : 3500);
  }
  function hideToast() { clearTimeout(toastTimer); $('toast').hidden = true; $('toast-undo').onclick = null; $('toast-text').textContent = ''; }

  function confirmBox(msg, yes, danger) {
    return new Promise(res => {
      const dlg = $('confirm'); let answer = false;
      $('confirm-msg').textContent = msg;
      $('confirm-yes').textContent = yes;
      $('confirm-yes').className = 'btn ' + (danger ? 'danger' : 'primary');
      $('confirm-yes').onclick = () => { answer = true; dlg.close(); };
      $('confirm-no').onclick = () => dlg.close();
      dlg.addEventListener('close', () => res(answer), { once: true });
      dlg.showModal();
    });
  }

  async function save() {
    try { await Store.save(data); return true; }
    catch (e) { toast('Could not save on this iPhone: ' + e.message); return false; }
  }

  /* ---------- lock screen ---------- */
  let creating = false;
  async function initLock() {
    pending = Auth.takeRedirect();
    creating = !(await Store.exists());
    $('pin').value = $('pin2').value = '';
    $('pin2').hidden = !creating;
    $('restore-first').hidden = !creating;
    $('lock-msg').textContent = creating ? 'Choose a 6-digit passcode, then type it again' : 'Enter your passcode';
    $('pin-go').textContent = creating ? 'Create' : 'Unlock';
    $('lock-err').textContent = pending && pending.error ? pending.error : '';
    show('lock');
    $('pin').focus();
  }

  function waitLeft() {
    const until = +localStorage.getItem('lockUntil') || 0;
    return Math.max(0, Math.ceil((until - Date.now()) / 1000));
  }

  async function onPin() {
    if ($('pin-go').disabled) return;
    const pin = $('pin').value.trim();
    $('lock-err').textContent = '';
    if (!/^\d{6}$/.test(pin)) { $('lock-err').textContent = 'The passcode is 6 digits.'; return; }
    if (creating) {
      if (pin !== $('pin2').value.trim()) { $('lock-err').textContent = 'The two passcodes do not match.'; return; }
      $('pin-go').disabled = true;
      try { data = await Store.create(pin); }
      catch (e) { $('lock-err').textContent = 'Could not create the storage: ' + e.message; return; }
      finally { $('pin-go').disabled = false; }
      return afterUnlock();
    }
    const wait = waitLeft();
    if (wait) { $('lock-err').textContent = `Too many tries. Wait ${wait} seconds.`; return; }
    $('pin-go').disabled = true; $('lock-msg').textContent = 'Unlocking…';
    try {
      data = await Store.unlock(pin);
      localStorage.removeItem('fails'); localStorage.removeItem('lockUntil');
    } catch (e) {
      const fails = (+localStorage.getItem('fails') || 0) + 1;
      localStorage.setItem('fails', fails);
      if (fails >= 5) localStorage.setItem('lockUntil', Date.now() + 30000 * (fails - 4));
      $('lock-err').textContent = 'Wrong passcode.';
      $('lock-msg').textContent = 'Enter your passcode';
      $('pin').value = ''; $('pin').focus();
      return;
    } finally { $('pin-go').disabled = false; }
    afterUnlock();
  }

  async function afterUnlock() {
    $('pin').value = $('pin2').value = '';
    Store.persist();
    show('main');
    const p = pending; pending = null;
    showTab(p ? 'scan' : 'appointments');
    renderAll();
    if (p && p.error) toast(p.error);
    if (p && p.code) {
      const d = data;
      try {
        toast('Connecting to Hotmail…');
        const rt = await Auth.redeem(p.code, p.verifier);
        if (data !== d) return; // locked in the meantime
        data.refreshToken = rt; data.signInExpired = false;
        await save();
        renderMail();
        runScan(data.lastSync ? 'new' : 'full');
      } catch (e) { toast('Could not connect: ' + e.message); }
    } else if (data.refreshToken) {
      runScan('new', true);
    }
  }

  function lockNow() {
    stopScan();
    data = null; editing = null;
    Store.lock(); Auth.clear();
    for (const d of ['edit', 'confirm']) if ($(d).open) $(d).close();
    // Leave nothing readable in the page behind the lock screen.
    for (const id of ['list', 'review', 'dl-spec', 'dl-place']) $(id).replaceChildren();
    $('f-spec').replaceChildren(new Option('All specialists', ''));
    $('edit-form').reset(); $('e-link').removeAttribute('href');
    clearFilters(); hideToast();
    return initLock();
  }

  /* ---------- tabs ---------- */
  const TITLES = { appointments: 'Appointments', scan: 'Inbox Scan', settings: 'Settings' };
  function showTab(name) {
    for (const t of Object.keys(TITLES)) $('tab-' + t).hidden = t !== name;
    for (const b of document.querySelectorAll('.tabs button')) {
      if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
    $('title').textContent = TITLES[name];
    window.scrollTo(0, 0);
  }

  function renderAll() { if (!data) return; renderList(); renderReview(); renderMail(); renderBackup(); }

  /* ---------- appointments: search, filters, cards ---------- */
  const uniq = f => [...new Set(data.records.map(r => (r[f] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  function fillDatalist(dl, values) { dl.replaceChildren(...values.map(v => { const o = el('option'); o.value = v; return o; })); }
  function clearFilters() { for (const id of ['q', 'f-spec', 'f-time', 'f-claim']) $(id).value = ''; }

  function renderList() {
    if (!data) return;
    const specs = uniq('specialist'), sel = $('f-spec'), cur = sel.value;
    sel.replaceChildren(new Option('All specialists', ''), ...specs.map(v => new Option(v, v)));
    sel.value = specs.includes(cur) ? cur : '';
    fillDatalist($('dl-spec'), specs); fillDatalist($('dl-place'), uniq('place'));

    const q = $('q').value.trim().toLowerCase(), spec = sel.value, time = $('f-time').value, claim = $('f-claim').value, now = today();
    const rows = data.records.filter(r => {
      if (spec && (r.specialist || '').trim() !== spec) return false;
      if (time && (time === 'upcoming') !== (r.date >= now)) return false;
      if (claim && (claim === 'yes') !== !!r.claim) return false;
      return !q || [r.specialist, r.place, r.claim, r.note, r.date, fmtDate(r.date, r.time)].join(' ').toLowerCase().includes(q);
    });
    const key = r => (r.date || '') + (r.time || '');
    rows.sort((a, b) => key(b).localeCompare(key(a)));
    if (time === 'upcoming') rows.reverse(); // the next appointment first

    $('list').replaceChildren(...rows.map(r => apptCard(r, now)));
    const filtered = !!(q || spec || time || claim), total = data.records.length;
    $('q-clear').hidden = !$('q').value;
    $('f-reset').hidden = !filtered;
    $('count').textContent = filtered ? `${rows.length} of ${plural(total, 'appointment')}` : plural(total, 'appointment');
    $('empty').hidden = total > 0;
    $('no-match').hidden = !(total && !rows.length);
  }

  function apptCard(r, now) {
    const li = el('li', 'item'), top = el('div', 'item-top');
    top.append(el('span', 'date', fmtDate(r.date, r.time)));
    if (r.date >= now) top.append(el('span', 'pill mint', 'Upcoming'));
    li.append(top, button('open', r.specialist || r.place || 'Appointment'));
    if (r.place && r.specialist) { const p = el('p', 'place'); p.append(icon('place'), el('span', '', r.place)); li.append(p); }
    if (r.claim) {
      const c = button('chip', '', e => { e.stopPropagation(); copyClaim(r.claim); });
      c.setAttribute('aria-label', 'Copy claim number ' + r.claim);
      c.append(el('span', '', 'Claim ' + r.claim), icon('copy'));
      li.append(c);
    }
    if (r.note) li.append(el('p', 'note', r.note));
    li.onclick = () => openEdit(r); // also catches the title button, so it works from the keyboard
    return li;
  }

  async function copyClaim(claim) {
    try { await navigator.clipboard.writeText(claim); toast(`Claim number ${claim} copied`); }
    catch (e) { toast('Could not copy. Claim number: ' + claim); }
  }

  /* ---------- review queue ---------- */
  // What would be saved: the email's details, added to the matching saved appointment if there is one.
  function preview(item) {
    const record = Sync.findTwin(data.records, item) || null;
    const v = { ...(record || item) };
    if (record) Sync.addDetails(v, item);
    return { record, v };
  }
  function flagText(item, record) {
    const out = [];
    if (item.changeAlert) out.push('This email mentions a cancellation or change. Please open it to check.');
    if (item.dateGuessed) out.push('No appointment date found, so this is the date the email arrived. Please check it.');
    if (record) out.push('This adds to an appointment you already saved.');
    return out.join(' ');
  }
  const mailLink = url => /^https:\/\/outlook\.(live|office|office365)\.com\//.test(url || '') ? url : '';

  function renderReview() {
    const n = data.queue.length;
    $('review-count').textContent = n;
    $('review-count').hidden = !n;
    $('badge').textContent = n > 99 ? '99+' : n;
    $('badge').setAttribute('aria-label', `${n} to review`);
    $('badge').hidden = !n;
    $('review-empty').hidden = n > 0;
    $('review').replaceChildren(...[...data.queue].sort((a, b) => b.date.localeCompare(a.date)).map(reviewCard));
  }

  function reviewCard(item) {
    const { record, v } = preview(item), last = item.emails[item.emails.length - 1];
    const li = el('li', 'item');
    li.append(el('h3', 'subject', last.subject || 'Email without a subject'));
    li.append(el('p', 'meta', [last.from, 'received ' + fmtDay(last.received), item.emails.length > 1 ? `${item.emails.length} emails combined` : ''].filter(Boolean).join(' • ')));
    const flag = flagText(item, record);
    if (flag) li.append(el('p', 'flag', flag));
    const dl = el('dl', 'facts');
    for (const [k, val] of [['Date', fmtDate(v.date, v.time)], ['Specialist', v.specialist], ['Place', v.place], ['Claim', v.claim], ['Note', v.note]]) {
      dl.append(el('dt', '', k), el('dd', val ? '' : 'none', val || 'Not found'));
    }
    const row = el('div', 'review-actions');
    row.append(
      button('btn primary', 'Save', () => saveItem(item)),
      button('btn', 'Edit & save', () => openEdit(record, item)),
      button('btn danger', 'Dismiss', () => dismissItem(item)));
    li.append(dl, row);
    return li;
  }

  const fieldsOf = v => ({ date: v.date, time: v.time || '', place: v.place || '', specialist: v.specialist || '', claim: v.claim || '', note: v.note || '' });
  const dropItem = item => { data.queue = data.queue.filter(x => x !== item); };

  // Writes values to the saved appointment, or makes a new one.
  function putRecord(record, values, item) {
    const link = item && item.emails[item.emails.length - 1].webLink;
    if (record) { Object.assign(record, values); if (link && !record.webLink) record.webLink = link; }
    else data.records.push({ id: crypto.randomUUID(), source: item ? 'email' : 'manual', webLink: link || '', ...values });
  }

  async function saveItem(item) {
    if (!data.queue.includes(item)) return; // double tap
    const { record, v } = preview(item);
    putRecord(record, { ...fieldsOf(v), noteFromSubject: !!v.noteFromSubject }, item);
    dropItem(item);
    renderAll();
    if (await save()) toast(record ? 'Appointment updated' : 'Saved to Appointments');
  }
  async function dismissItem(item) {
    const d = data, i = data.queue.indexOf(item);
    if (i < 0) return;
    dropItem(item);
    renderAll();
    if (await save()) toast('Email dismissed', async () => {
      if (data !== d) return;
      data.queue.splice(i, 0, item); renderAll(); await save();
    });
  }

  /* ---------- add / edit sheet ---------- */
  function openEdit(record, item) {
    editing = { record: record || null, item: item || null };
    const v = item ? preview(item).v : record || { date: today() };
    $('edit-title').textContent = item ? 'Check and save' : record ? 'Edit appointment' : 'New appointment';
    const flag = item ? flagText(item, record) : '';
    $('edit-flag').hidden = !flag; $('edit-flag').textContent = flag;
    for (const [id, f] of [['e-date', 'date'], ['e-time', 'time'], ['e-place', 'place'], ['e-spec', 'specialist'], ['e-claim', 'claim'], ['e-note', 'note']]) $(id).value = v[f] || '';
    const link = mailLink(item ? item.emails[item.emails.length - 1].webLink : v.webLink);
    $('e-link').hidden = !link;
    if (link) $('e-link').href = link; else $('e-link').removeAttribute('href');
    $('e-del').hidden = !record || !!item;
    $('edit').showModal();
    $('edit').scrollTop = 0;
  }

  async function onSave(e) {
    e.preventDefault();
    if (!editing || !$('e-date').value) return;
    const { record, item } = editing; editing = null;
    putRecord(record, {
      date: $('e-date').value, time: $('e-time').value, place: $('e-place').value.trim(), specialist: $('e-spec').value.trim(),
      claim: $('e-claim').value.trim(), note: $('e-note').value.trim(), noteFromSubject: false
    }, item);
    if (item) dropItem(item);
    $('edit').close();
    if (!record && !item) { clearFilters(); showTab('appointments'); } // so the new one is visible
    renderAll();
    if (await save()) toast(record ? 'Appointment updated' : 'Appointment saved');
  }

  async function onDelete() {
    const record = editing && editing.record;
    if (!record || !(await confirmBox('Delete this appointment? This cannot be undone.', 'Delete', true)) || !data) return;
    data.records = data.records.filter(r => r !== record);
    editing = null;
    $('edit').close();
    renderAll();
    if (await save()) toast('Appointment deleted');
  }

  /* ---------- Hotmail ---------- */
  function renderMail() {
    const on = !!data.refreshToken, expired = !on && data.signInExpired;
    const last = data.lastSync ? `Last check: ${fmtWhen(data.lastSync)}.` : 'Not scanned yet.';
    $('mail-pill').textContent = on ? 'Connected' : expired ? 'Sign in again' : 'Not connected';
    $('mail-pill').className = 'pill' + (on ? ' mint' : expired ? ' amber' : '');
    $('mail-text').textContent = on ? last
      : expired ? 'The Hotmail sign-in has expired. Nothing is lost: reconnect to carry on.'
        : 'Sign in to Hotmail to find your appointment emails. They are read on this iPhone and go nowhere else.';
    $('s-mail-text').textContent = on ? `Connected. ${last}` : expired ? 'The sign-in has expired.' : 'Not connected.';
    $('scan-connect').hidden = on;
    $('scan-connect').textContent = expired ? 'Reconnect Hotmail' : 'Connect Hotmail';
    $('s-connect').textContent = on || expired ? 'Reconnect' : 'Connect Hotmail';
    $('s-signout').hidden = !on;
    $('scan-buttons').hidden = !on;
    $('scan-new').disabled = $('scan-full').disabled = !!scan;
  }

  function progress(pct, text) {
    $('progress').hidden = pct === null;
    if (pct === null) return;
    $('progress-fill').style.width = pct + '%';
    $('progress-bar').setAttribute('aria-valuenow', Math.round(pct));
    $('progress-text').textContent = text;
  }

  async function onConnect() {
    if (/PASTE-YOUR/.test(window.APP_CONFIG.CLIENT_ID)) { toast('The app is not registered with Microsoft yet (see the setup guide).'); return; }
    if (await save()) Auth.signIn();
  }

  async function onSignOut() {
    if (!(await confirmBox('Sign out of Hotmail? Your saved appointments stay in the app.', 'Sign out')) || !data) return;
    stopScan(); Auth.clear();
    data.refreshToken = null; data.signInExpired = false;
    renderMail();
    if (await save()) toast('Signed out of Hotmail');
  }

  const signInOver = e => ['invalid_grant', 'interaction_required', 'login_required', 'auth'].includes(e.code);
  function stopScan() { if (scan) { scan.abort(); scan = null; } progress(null); }

  async function ensureToken(run) {
    const t = Auth.getAccess();
    if (t || !data.refreshToken) return t;
    const rt = await Auth.refresh(data.refreshToken);
    if (scan !== run) return null;
    if (rt) { data.refreshToken = rt; await save(); }
    return Auth.getAccess();
  }

  // mode: 'new' = since the last check, 'full' = the last 3 years. quiet = started by itself when the app opens.
  async function runScan(mode, quiet) {
    if (scan || !data) return;
    const run = scan = new AbortController();
    const over = () => scan !== run; // locked or signed out while waiting
    renderMail();
    progress(3, 'Connecting to Hotmail…');
    try {
      const token = await ensureToken(run);
      if (over()) return;
      if (!token) { const e = new Error('Signed out'); e.code = 'auth'; throw e; }
      const started = new Date(), report = (p, t) => { if (!over()) progress(p, t); };
      let msgs;
      if (mode === 'full' || !data.lastSync) {
        const since = new Date(); since.setFullYear(since.getFullYear() - window.APP_CONFIG.BACKFILL_YEARS);
        msgs = await Sync.backfill(token, since.toISOString(), report, run.signal);
      } else {
        msgs = await Sync.incremental(token, new Date(new Date(data.lastSync).getTime() - DAY).toISOString(), report, run.signal);
      }
      if (over()) return;
      const added = Sync.enqueue(data, msgs);
      data.lastSync = started.toISOString();
      renderAll();
      const ok = await save();
      if (over() || !ok) return;
      if (added) toast(`${plural(added, 'email')} to review in Inbox Scan`);
      else if (!quiet) toast('All up to date. No new appointment emails.');
    } catch (e) {
      if (over()) return;
      if (signInOver(e)) {
        Auth.clear(); data.refreshToken = null; data.signInExpired = true;
        await save();
        toast('Hotmail sign-in has expired. Reconnect in Inbox Scan.');
      } else if (!quiet) toast('Email check failed: ' + e.message);
    } finally {
      if (!over()) { scan = null; progress(null); if (data) renderMail(); }
    }
  }

  /* ---------- backup ---------- */
  function renderBackup() {
    const last = data.lastExport, old = t => !t || Date.now() - Date.parse(t) > 30 * DAY;
    $('backup-text').textContent = last ? `Last backup: ${fmtDay(last)}.` : 'No backup yet.';
    $('banner-text').textContent = last ? 'Your last backup is more than 30 days old.' : 'Your appointments are only on this iPhone and there is no backup yet.';
    $('banner').hidden = !(data.records.length && old(last) && (!data.bannerSnoozed || Date.now() - Date.parse(data.bannerSnoozed) > 7 * DAY));
  }

  async function onExport() {
    const d = data;
    let file;
    try { file = new File([await Store.exportBackup(data)], `Appointments backup ${today()}.json`, { type: 'application/json' }); }
    catch (e) { toast('Backup failed: ' + e.message); return; }
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); }
      catch (e) { if (e.name !== 'AbortError') toast('Backup failed: ' + e.message); return; }
    } else {
      const a = el('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    if (data !== d) return;
    data.lastExport = new Date().toISOString();
    renderBackup();
    if (await save()) toast('Backup exported');
  }

  async function onImportFile() {
    const f = $('s-file').files[0]; $('s-file').value = '';
    if (!f) return;
    const msg = (data ? 'Replace everything in the app with this backup?' : 'Restore this backup?') + ' It opens with the passcode it was made with.';
    if (!(await confirmBox(msg, data ? 'Replace' : 'Restore', !!data))) return;
    try {
      stopScan();
      await Store.importBackup(await f.text());
      await lockNow();
      $('lock-msg').textContent = 'Backup restored. Enter the passcode of the backup';
    } catch (e) {
      if (data) { renderMail(); toast('Restore failed: ' + e.message); } else $('lock-err').textContent = 'Restore failed: ' + e.message;
    }
  }

  /* ---------- wiring ---------- */
  $('pin-go').onclick = onPin;
  for (const id of ['pin', 'pin2']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') onPin(); });
  $('restore-first').onclick = $('s-import').onclick = () => $('s-file').click();
  $('s-file').onchange = onImportFile;

  for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => showTab(b.dataset.tab);
  $('btn-add').onclick = () => openEdit(null);
  $('empty-scan').onclick = () => showTab('scan');

  $('q').oninput = renderList;
  for (const id of ['f-spec', 'f-time', 'f-claim']) $(id).onchange = renderList;
  $('q-clear').onclick = () => { $('q').value = ''; renderList(); $('q').focus(); };
  $('f-reset').onclick = () => { clearFilters(); renderList(); };

  $('edit-form').onsubmit = onSave;
  $('e-cancel').onclick = () => $('edit').close();
  $('edit').onclick = e => { if (e.target === $('edit')) $('edit').close(); }; // tap outside the sheet
  $('e-del').onclick = onDelete;

  $('scan-connect').onclick = $('s-connect').onclick = onConnect;
  $('scan-new').onclick = () => runScan('new');
  $('scan-full').onclick = () => runScan('full');
  $('s-signout').onclick = onSignOut;
  $('s-export').onclick = $('banner-export').onclick = onExport;
  $('banner-later').onclick = () => { data.bannerSnoozed = new Date().toISOString(); renderBackup(); save(); };
  $('s-lock').onclick = lockNow;

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (data && hiddenAt && Date.now() - hiddenAt > LOCK_AFTER_MS) lockNow();
    else if (data && data.refreshToken) runScan('new', true);
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  initLock();
})();
