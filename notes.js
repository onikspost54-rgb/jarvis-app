// Экран «Заметки»: папки, список, поиск, просмотр и правка, «Переместить», удаление в корзину.
// Название, текст и поисковый запрос уходят на сервер только через safe() → JarvisPrivacy.prepareText.
//
// Скорость (как у «Календаря»): всё дерево папок и заметок лежит на устройстве (pwa/notes-store.js)
// и показывается сразу; свежее приходит в фоне одним запросом notesTree. Папки, счётчики, путь,
// «Переместить» и поиск по названиям работают без запросов. Заметка открывается сразу, если её текст
// этой версии уже на устройстве; иначе текст догружается, экран при этом не блокируется.
// Мои изменения видны сразу с пометкой «сохраняется»; «готово» только после ответа сервера, при ошибке как было.
// Без интернета: сохранённое, только чтение.
'use strict';

(function () {
  const { el, safe, shown, canEdit, resultCard, when } = window.JarvisUi;
  const D = JarvisDates;
  const store = JarvisNotesStore.create({ storage: localStorage, now: () => Date.now() });

  const st = {
    folderId: '',
    mode: 'browse', // browse | search | editor
    open: null, // открытая заметка: {id, title, folderId, version, text, dates, isNew, tmpId}
    openSeq: 0, // ответ для заметки, из которой уже ушли, не рисуется
    savedText: '', // текст и название, с которыми заметка открыта или сохранена: для «есть ли несохранённое»
    savedTitle: '',
    textState: 'ready', // ready | loading | stale
    draftReq: null, // номер запроса новой заметки: повтор после сбоя связи не создаёт вторую
    loading: false,
    error: null,
    searchSeq: 0
  };

  const online = () => isConnected() && navigator.onLine;
  const tmpId = () => 'tmp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const isTmp = (id) => String(id || '').indexOf('tmp-') === 0;
  function nowStamp() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second;
  }
  /** Заметка из ответа сервера: у корня folderId это ID «Jarvis», на устройстве корень это ''. */
  function fromServer(n) {
    return { id: n.id, title: n.title, folderId: n.folder ? n.folderId : '', updated: n.updated, version: String(n.version), dates: n.dates || [] };
  }
  function errText(r) {
    return (r.reply || r.message || r.error || 'ошибка').replace(/^не получилось: /, '');
  }

  // ---------- Дерево с сервера (в фоне) ----------

  let inflight = null;
  let again = false;

  /** force: перезапросить, даже если дерево свежее (после изменения, при возвращении в приложение). */
  function refreshTree(force) {
    if (!online()) {
      st.error = isConnected() ? 'нет интернета' : 'сначала подключитесь в «Настройках»';
      renderStamp();
      return Promise.resolve();
    }
    if (inflight) { if (force) again = true; return inflight; }
    if (!force && !store.isStale()) return Promise.resolve();
    const req = Date.now();
    st.loading = true;
    renderStamp();
    inflight = (async () => {
      try {
        const r = await api({ action: 'notesTree' });
        if (!r.ok) throw new Error(errText(r));
        store.applyTree(r, req);
        st.error = null;
      } catch (err) {
        st.error = err.message;
      } finally {
        st.loading = false;
        inflight = null;
      }
      redraw();
      if (again) { again = false; refreshTree(true); }
    })();
    return inflight;
  }

  let refreshTimer = null;
  /** После изменения: свежее дерево чуть позже, чтобы несколько изменений подряд дали один запрос. */
  function refreshSoon() {
    store.invalidate();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshTree(true), 400);
  }

  function redraw() {
    renderStamp();
    if (st.mode === 'browse') renderFolder();
    else if (st.mode === 'editor') syncEditor();
  }

  function renderStamp() {
    const s = $('n-stamp');
    if (st.error && store.hasTree()) {
      s.className = 'stamp old';
      s.textContent = 'Не обновлено: ' + st.error + '. Показано на ' + when(new Date(store.at()).toISOString()) + '.' + (online() ? '' : ' Изменения сейчас не принимаются.');
    } else if (st.error) {
      s.className = 'stamp old';
      s.textContent = 'Не загружено: ' + st.error + '.';
    } else if (st.loading && !store.hasTree()) {
      s.className = 'stamp';
      s.textContent = 'Загружаю…';
    } else {
      s.className = 'stamp';
      s.textContent = st.loading ? 'обновляю…' : '';
    }
  }

  function msg(text, ok) {
    $('n-msg').className = 'hint ' + (ok ? 'ok' : 'bad');
    $('n-msg').textContent = text;
  }

  /** Карточка «в работе» сверху экрана, пока ждём сервер. */
  function workingCard(text) {
    const box = $('n-result');
    box.textContent = '';
    const card = el('div', 'card result');
    card.appendChild(el('span', 'badge wait', 'в работе'));
    card.appendChild(el('span', 'result-text', text));
    box.appendChild(card);
  }

  function showResult(r, extra) {
    resultCard($('n-result'), r, () => { store.invalidate(); refreshTree(true); });
    if (extra) {
      const card = $('n-result').querySelector('.result');
      if (card) card.appendChild(extra);
    }
  }

  // ---------- Папка: список ----------

  function showBrowse() {
    st.mode = 'browse';
    $('n-browse').hidden = false;
    $('n-editor').hidden = true;
  }

  /** Папка: сразу с устройства, без запроса. Свежее дерево в фоне, если сохранённое старше 30 с. */
  function loadFolder(id) {
    st.folderId = id || '';
    st.open = null;
    st.openSeq++;
    if ($('n-search').value.trim()) $('n-search').value = '';
    showBrowse();
    renderFolder();
    refreshTree(false);
  }

  function renderFolder() {
    if (!store.exists(st.folderId)) st.folderId = ''; // папку удалили (здесь или на другом устройстве)
    renderCrumbs();
    const box = $('n-list');
    box.textContent = '';
    if (!store.hasTree()) return;
    const data = store.list(st.folderId);
    data.folders.forEach((f) => {
      const b = el('button', 'n-row folder' + (f.pending ? ' saving' : ''));
      b.type = 'button';
      b.appendChild(el('span', 'n-ico', '📁'));
      const name = el('span', 'n-name', f.name);
      if (f.pending) name.appendChild(el('span', 'ev-tag saving', 'сохраняется'));
      b.appendChild(name);
      b.appendChild(el('span', 'n-sub', String(f.count)));
      if (isTmp(f.id)) b.disabled = true; // настоящего номера ещё нет
      else b.onclick = () => loadFolder(f.id);
      box.appendChild(b);
    });
    data.notes.forEach((n) => box.appendChild(noteRow(n, n.updated.slice(8, 10) + '.' + n.updated.slice(5, 7) + ' ' + n.updated.slice(11, 16))));
    if (!box.childNodes.length) box.appendChild(el('p', 'hint', 'Здесь пока пусто. «+ Заметка» или «+ Папка».'));
  }

  function renderCrumbs() {
    const box = $('n-crumbs');
    box.textContent = '';
    const root = el('button', 'link crumb', 'Jarvis');
    root.type = 'button';
    root.onclick = () => loadFolder('');
    box.appendChild(root);
    const crumbs = store.crumbs(st.folderId);
    crumbs.forEach((c, i) => {
      box.appendChild(el('span', 'crumb-sep', '/'));
      const b = el('button', 'link crumb' + (i === crumbs.length - 1 ? ' here' : ''), c.name);
      b.type = 'button';
      b.onclick = () => loadFolder(c.id);
      box.appendChild(b);
    });
    $('n-folder-actions').hidden = !st.folderId || isTmp(st.folderId);
    $('n-new-note').disabled = isTmp(st.folderId) || !online();
  }

  function noteRow(n, sub, snippet) {
    const b = el('button', 'n-row' + (n.pending ? ' saving' : ''));
    b.type = 'button';
    b.appendChild(el('span', 'n-ico', '📝'));
    const t = el('span', 'n-name', shown(n.title));
    if (n.pending) t.appendChild(el('span', 'ev-tag saving', 'сохраняется'));
    if (snippet) t.appendChild(el('span', 'n-snip', shown(snippet)));
    b.appendChild(t);
    b.appendChild(el('span', 'n-sub', sub || ''));
    b.onclick = () => openNote(n.id);
    return b;
  }

  // ---------- Поиск ----------
  // Сразу: на устройстве по названиям, папкам и сохранённым текстам. Потом ответ сервера по всем текстам.

  let searchTimer = null;
  $('n-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    const raw = $('n-search').value.trim();
    if (!raw) { st.searchSeq++; loadFolder(st.folderId); return; }
    const s = safe(raw, $('n-msg'));
    if (!s.ok) return;
    const seq = ++st.searchSeq;
    st.mode = 'search';
    st.open = null;
    $('n-browse').hidden = false;
    $('n-editor').hidden = true;
    renderSearch(raw, store.search(s.text), online() ? 'ищу во всех текстах…' : '');
    if (online()) searchTimer = setTimeout(() => serverSearch(raw, s, seq), 500);
  });

  async function serverSearch(raw, s, seq) {
    try {
      const r = await api({ action: 'noteSearch', q: s.text });
      if (seq !== st.searchSeq || st.mode !== 'search') return;
      if (!r.ok) { renderSearch(raw, store.search(s.text), 'поиск на сервере не ответил: ' + errText(r)); return; }
      renderSearch(raw, r.results, '');
    } catch (err) {
      if (seq === st.searchSeq && st.mode === 'search') renderSearch(raw, store.search(s.text), 'показано найденное на устройстве: ' + err.message);
    }
  }

  function renderSearch(raw, results, note) {
    const box = $('n-list');
    box.textContent = '';
    $('n-crumbs').textContent = 'Поиск: ' + raw;
    $('n-folder-actions').hidden = true;
    results.forEach((r) => box.appendChild(noteRow(r, r.folder || 'Jarvis', r.snippet)));
    if (!results.length && !note) box.appendChild(el('p', 'hint', 'Ничего не нашлось.'));
    if (note) box.appendChild(el('p', 'hint', note));
  }

  // ---------- Заметка: открыть ----------

  function fillMoveList() {
    const sel = $('n-move-to');
    sel.textContent = '';
    const cur = st.open ? st.open.folderId : '';
    store.allFolders().forEach((f) => {
      const o = el('option', '', f.path || 'Jarvis (корень)');
      o.value = f.id;
      if (f.id === cur) o.disabled = true;
      sel.appendChild(o);
    });
  }

  function whereText() {
    const o = st.open;
    if (!o) return '';
    if (o.isNew && !o.saving) return 'Новая заметка в «' + (store.path(o.folderId) || 'Jarvis') + '»';
    let t = 'Папка: ' + (store.path(o.folderId) || 'Jarvis');
    if (o.saving) return t + ' · сохраняется…';
    if (st.textState === 'loading') return t + ' · загружаю текст…';
    if (st.textState === 'stale') return t + ' · обновляю текст…';
    return t + (o.updated ? ' · изменена ' + o.updated.slice(0, 16) : '');
  }

  function dirty() {
    return $('n-text').value !== shown(st.savedText) || $('n-title').value !== shown(st.savedTitle);
  }

  /** Показать заметку в редакторе. textState: ready (можно править), loading (текста нет), stale (старый текст, только чтение). */
  function showEditor(note, textState) {
    st.mode = 'editor';
    st.open = note;
    st.textState = textState;
    st.savedText = note.text || '';
    st.savedTitle = note.title || '';
    $('n-browse').hidden = true;
    $('n-editor').hidden = false;
    $('n-msg').textContent = '';
    $('n-title').value = shown(note.title);
    $('n-text').value = textState === 'loading' ? '' : shown(note.text);
    $('n-text').placeholder = textState === 'loading' ? 'Загружаю текст…' : 'Текст заметки. Можно #теги.';
    renderDates(note);
    fillMoveList();
    syncEditorControls();
  }

  function syncEditorControls() {
    const o = st.open;
    const ready = st.textState === 'ready';
    const off = !navigator.onLine;
    $('n-title').readOnly = off || !ready;
    $('n-text').readOnly = off || !ready;
    $('n-save').disabled = off || !ready || !!(o && o.saving);
    $('n-note-actions').hidden = !o || o.isNew || isTmp(o.id);
    $('n-move').disabled = off || !o || !!o.saving;
    $('n-delete').disabled = off || !o || !!o.saving;
    $('n-where').textContent = whereText();
  }

  /** Новое дерево пришло, пока заметка открыта: путь, «Переместить»; другая версия без моих правок — перечитать. */
  function syncEditor() {
    const o = st.open;
    if (!o || o.isNew || o.saving || isTmp(o.id)) { if (o) { fillMoveList(); syncEditorControls(); } return; }
    const meta = store.note(o.id);
    if (!meta) { msg('Этой заметки больше нет в «Jarvis»: её удалили или переместили на другом устройстве.', false); return; }
    o.folderId = meta.folderId;
    fillMoveList();
    syncEditorControls();
    if (meta.version !== o.version && !dirty() && st.textState === 'ready') openNote(o.id);
  }

  /** Даты в заметке, у каждой «В календарь»: форма события с датой и временем из текста. */
  function renderDates(note) {
    const box = $('n-dates');
    box.textContent = '';
    const list = (note && note.dates) || [];
    box.hidden = !list.length;
    if (!list.length) return;
    box.appendChild(el('div', 'n-dates-h', 'Даты в заметке (видны на экране «Календарь»)'));
    list.forEach((d) => {
      const row = el('div', 'n-date');
      row.appendChild(el('span', 'n-date-when', D.dayLabel(d.date) + (d.time ? ', ' + d.time + (d.end ? '–' + d.end : '') : '')));
      row.appendChild(el('span', 'n-date-ctx', shown(d.context)));
      const b = smallButton('В календарь');
      b.dataset.needsNet = '1';
      b.onclick = () => JarvisPlanner.addFromNote({ title: shown(note.title) + ': ' + shown(d.context), date: d.date, start: d.time || '', end: d.end || '' });
      row.appendChild(b);
      box.appendChild(row);
    });
  }

  /** Сразу с устройства, если есть текст этой версии; иначе догрузить. Ответ для заметки, из которой ушли, не рисуется. */
  async function openNote(id) {
    const seq = ++st.openSeq;
    const meta = store.note(id);
    const cached = store.text(id);
    if (meta && meta.pending && typeof meta.text === 'string') {
      // Моё изменение ещё сохраняется: показываем его, без правки до ответа сервера.
      showEditor(Object.assign({}, meta, { saving: true }), 'ready');
      return;
    }
    const fresh = !!(meta && cached && cached.version === meta.version);
    if (meta) showEditor(Object.assign({}, meta, { text: cached ? cached.text : '' }), fresh ? 'ready' : cached ? 'stale' : 'loading');
    else showEditor({ id, title: '', folderId: '', version: '', text: '', dates: [] }, 'loading');
    // Текст этой версии есть и дерево свежее: запрос не нужен.
    if (fresh && !store.isStale()) return;
    if (!online()) {
      if (!fresh) {
        st.textState = cached ? 'ready' : 'loading';
        msg(cached ? 'Нет интернета: показан сохранённый текст, он может быть не последним.' : 'Нет интернета: текст этой заметки ещё не сохранён на устройстве.', false);
        syncEditorControls();
      }
      return;
    }
    let r;
    try {
      r = await api({ action: 'noteGet', id });
    } catch (err) {
      if (seq !== st.openSeq) return;
      if (!fresh) { msg('Текст не загрузился: ' + err.message + '. Закрой и открой заметку ещё раз.', false); }
      return;
    }
    if (seq !== st.openSeq || !st.open || st.open.id !== id) return;
    if (!r.ok) { msg('Не открылась: ' + errText(r), false); refreshSoon(); return; }
    const note = Object.assign(fromServer(r.note), { text: r.note.text });
    store.putText(note.id, note.version, note.text);
    if (fresh && note.version === st.open.version) { st.open.dates = note.dates; renderDates(st.open); return; }
    if (st.textState === 'ready' && dirty()) {
      if (note.version !== st.open.version) msg('Пока заметка была открыта, её изменили на другом устройстве. Твой текст поверх не сохранится: скопируй его и открой заметку заново.', false);
      return;
    }
    showEditor(note, 'ready');
  }

  $('n-new-note').onclick = () => {
    if (isTmp(st.folderId)) return;
    st.openSeq++;
    st.draftReq = null;
    showEditor({ id: '', title: '', folderId: st.folderId, version: '', text: '', dates: [], isNew: true }, 'ready');
    $('n-title').focus({ preventScroll: true });
  };
  $('n-close').onclick = () => loadFolder(st.open ? st.open.folderId : st.folderId);

  // ---------- Сохранить, переместить, удалить ----------

  /** Кнопка «Открыть текст» на карточке «не получилось»: несохранённое не теряется, если уже ушли из заметки. */
  function reopenButton(note, title, text) {
    const b = smallButton('Открыть мой текст');
    b.onclick = () => {
      st.openSeq++;
      showEditor(Object.assign({}, note, { saving: false }), 'ready');
      st.savedText = note.text || '';
      st.savedTitle = note.title || '';
      $('n-title').value = shown(title);
      $('n-text').value = shown(text);
    };
    return b;
  }

  $('n-editor').onsubmit = async (e) => {
    e.preventDefault();
    const o = st.open;
    if (!o || o.saving || st.textState !== 'ready' || !canEdit($('n-msg'))) return;
    const t = safe($('n-title').value.trim(), $('n-msg'));
    if (!t.ok) return;
    if (!t.text) { msg('Укажите название.', false); return; }
    const x = safe($('n-text').value, $('n-msg'));
    if (!x.ok) return;
    if (!o.isNew && t.text === o.title && x.text === (o.text || '')) { msg('Ничего не изменено.', true); return; }

    let body;
    let draft;
    if (o.isNew) {
      if (!st.draftReq) st.draftReq = crypto.randomUUID();
      o.tmpId = o.tmpId || tmpId();
      draft = { id: o.tmpId, tmpId: o.tmpId, title: t.text, folderId: o.folderId, updated: nowStamp(), version: '', dates: [], text: x.text };
      body = { action: 'noteSave', requestId: st.draftReq, folderId: o.folderId, title: t.text, text: x.text };
    } else {
      draft = { id: o.id, title: t.text, folderId: o.folderId, updated: nowStamp(), version: o.version, dates: o.dates, text: x.text };
      body = { action: 'noteSave', requestId: crypto.randomUUID(), id: o.id, baseVersion: o.version, title: t.text, text: x.text };
    }
    const before = Object.assign({}, o);
    const eid = store.begin('note', draft);
    o.saving = true;
    if (o.isNew) o.id = o.tmpId;
    $('n-msg').textContent = '';
    syncEditorControls();
    workingCard('сохраняю «' + shown(t.text) + '»…');

    // Открыта ли эта заметка сейчас: тот же редактор или её открыли заново, пока сохранялось.
    const here = () => (st.mode === 'editor' && st.open && (st.open === o || st.open.id === draft.id) ? st.open : null);
    /** Не получилось: на экране снова мой текст, можно нажать «Сохранить» ещё раз; если ушли — кнопка «Открыть мой текст». */
    const failed = (r) => {
      store.fail(eid);
      o.saving = false;
      if (before.isNew) o.id = '';
      const cur = here();
      const back = reopenButton(before, t.text, x.text);
      if (cur && cur !== o) back.onclick(); // открыли заново во время сохранения: вернуть редактор с моим текстом
      else if (cur) syncEditorControls();
      showResult(r, here() ? null : back);
      if (here() && r.reply) msg(errText(r), false);
    };
    let r;
    try {
      r = await api(body);
    } catch (err) {
      // Номер запроса новой заметки сохраняем: повтор не создаст вторую, если первая всё-таки дошла.
      failed({ ok: false, status: 'не получилось', reply: 'не получилось: ' + err.message + '. Ничего не потеряно: нажми «Сохранить» ещё раз.' });
      refreshSoon();
      return;
    }
    if (!r.ok) { failed(r); return; }
    const saved = Object.assign(fromServer(r.note), { text: x.text });
    store.confirm(eid, Object.assign({}, saved, { text: undefined }));
    store.putText(saved.id, saved.version, x.text);
    if (before.isNew) st.draftReq = null;
    showResult(r);
    const cur = here();
    if (cur) {
      // Пока сохранялось, можно было дописывать: это останется несохранённым, как и должно.
      Object.assign(cur, saved, { saving: false, isNew: false, tmpId: undefined });
      if (cur !== o) Object.assign(o, saved, { saving: false, isNew: false });
      st.savedText = x.text;
      st.savedTitle = t.text;
      renderDates(cur);
      fillMoveList();
      syncEditorControls();
    } else if (st.mode === 'browse') renderFolder();
    refreshSoon();
  };

  $('n-move').onclick = async () => {
    const o = st.open;
    if (!o || o.saving || !canEdit($('n-msg'))) return;
    const dest = $('n-move-to').value;
    if (dest === o.folderId) return;
    const meta = store.note(o.id) || o;
    const eid = store.begin('note', Object.assign({}, meta, { folderId: dest, text: undefined, pending: undefined }));
    const from = o.folderId;
    o.folderId = dest;
    fillMoveList();
    syncEditorControls();
    workingCard('переношу «' + shown(o.title) + '» в «' + (store.path(dest) || 'Jarvis') + '»…');
    try {
      const r = await api({ action: 'noteMove', requestId: crypto.randomUUID(), id: o.id, folderId: dest });
      if (r.ok) {
        const moved = fromServer(r.note);
        store.confirm(eid, moved);
        if (st.open === o) { o.version = moved.version; o.updated = moved.updated; }
        store.putText(moved.id, moved.version, o.text || '');
      } else {
        store.fail(eid);
        if (st.open === o) o.folderId = from;
      }
      showResult(r);
    } catch (err) {
      store.fail(eid);
      if (st.open === o) o.folderId = from;
      showResult({ ok: false, status: 'не получилось', reply: 'не получилось: ' + err.message + '. Заметка осталась на месте.' });
    }
    if (st.open === o) { fillMoveList(); syncEditorControls(); }
    if (st.mode === 'browse') renderFolder();
    refreshSoon();
  };

  $('n-delete').onclick = async () => {
    const o = st.open;
    if (!o || o.saving || !canEdit($('n-msg'))) return;
    const eid = store.begin('noteGone', { id: o.id });
    loadFolder(o.folderId); // сразу к списку: заметки в нём уже нет
    workingCard('удаляю «' + shown(o.title) + '» в корзину…');
    try {
      const r = await api({ action: 'noteDelete', requestId: crypto.randomUUID(), id: o.id });
      if (r.ok) store.confirm(eid); else store.fail(eid);
      showResult(r);
    } catch (err) {
      store.fail(eid);
      showResult({ ok: false, status: 'не получилось', reply: 'не получилось: ' + err.message + '. Заметка не удалена.' });
    }
    if (st.mode === 'browse') renderFolder();
    refreshSoon();
  };

  // ---------- Папки: создать, переименовать, удалить ----------

  let folderMode = 'create';
  function openFolderForm(mode) {
    folderMode = mode;
    $('n-folder-form').hidden = false;
    const crumbs = store.crumbs(st.folderId);
    $('n-folder-name').value = mode === 'rename' && crumbs.length ? crumbs[crumbs.length - 1].name : '';
    $('n-folder-ok').textContent = mode === 'rename' ? 'Переименовать' : 'Создать';
    $('n-folder-name').focus();
  }
  $('n-new-folder').onclick = () => openFolderForm('create');
  $('n-rename').onclick = () => openFolderForm('rename');
  $('n-folder-cancel').onclick = () => { $('n-folder-form').hidden = true; };

  $('n-folder-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!canEdit($('n-msg'))) return;
    const s = safe($('n-folder-name').value.trim(), $('n-msg'));
    if (!s.ok || !s.text) return;
    $('n-folder-form').hidden = true;
    if (folderMode === 'rename') {
      const id = st.folderId;
      const crumbs = store.crumbs(id);
      const cur = crumbs[crumbs.length - 1];
      if (!cur || cur.name === s.text) return;
      const parentId = crumbs.length > 1 ? crumbs[crumbs.length - 2].id : '';
      const eid = store.begin('folder', { id, name: s.text, parentId });
      renderFolder();
      workingCard('переименовываю «' + cur.name + '»…');
      await folderCall({ action: 'folderRename', requestId: crypto.randomUUID(), id, name: s.text }, eid);
      return;
    }
    const parentId = st.folderId;
    const tid = tmpId();
    const eid = store.begin('folder', { id: tid, tmpId: tid, name: s.text, parentId });
    renderFolder();
    workingCard('создаю папку «' + s.text + '»…');
    await folderCall({ action: 'folderCreate', requestId: crypto.randomUUID(), parentId, name: s.text }, eid, (r) => ({ id: r.folder.id, name: r.folder.name, parentId }));
  };

  async function folderCall(body, eid, confirmed) {
    try {
      const r = await api(body);
      if (r.ok) store.confirm(eid, confirmed ? confirmed(r) : null); else store.fail(eid);
      showResult(r);
    } catch (err) {
      store.fail(eid);
      showResult({ ok: false, status: 'не получилось', reply: 'не получилось: ' + err.message + '. Проверь через минуту, что получилось.' });
    }
    if (st.mode === 'browse') renderFolder();
    refreshSoon();
  }

  /** Удалить папку. Если в ней есть заметки, сначала вопрос с их числом; сервер сверяет число. */
  $('n-del-folder').onclick = () => {
    if (!st.folderId || isTmp(st.folderId) || !canEdit($('n-msg'))) return;
    const id = st.folderId;
    const count = store.count(id);
    const crumbs = store.crumbs(id);
    const name = crumbs.length ? crumbs[crumbs.length - 1].name : '';
    if (count > 0) askDeleteFolder(id, name, count);
    else deleteFolder(id, name, 0);
  };

  function askDeleteFolder(id, name, count) {
    showResult({ ok: false, status: 'жду тебя', reply: 'в папке «' + name + '» ' + count + ' ' + notesWord(count) + '. Удалить папку вместе с ними в корзину Диска?' });
    const card = $('n-result').querySelector('.result');
    const row = el('div', 'btn-row');
    const yes = smallButton('Да, в корзину', 'yes');
    const no = smallButton('Нет');
    yes.onclick = () => deleteFolder(id, name, count);
    no.onclick = () => { $('n-result').textContent = ''; };
    row.appendChild(yes);
    row.appendChild(no);
    card.appendChild(row);
  }

  async function deleteFolder(id, name, count) {
    if (!canEdit($('n-msg'))) return;
    const crumbs = store.crumbs(id);
    const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2].id : '';
    const eid = store.begin('folderGone', { id });
    loadFolder(parent);
    workingCard('удаляю папку «' + name + '» в корзину…');
    try {
      const r = await api({ action: 'folderDelete', requestId: crypto.randomUUID(), id, confirm: count > 0, expectCount: count });
      if (r.ok) {
        store.confirm(eid);
        showResult(r);
      } else {
        store.fail(eid);
        // На Диске заметок больше, чем было видно: спрашиваем ещё раз с настоящим числом.
        if (r.status === 'жду тебя' && typeof r.count === 'number') askDeleteFolder(id, name, r.count);
        else showResult(r);
      }
    } catch (err) {
      store.fail(eid);
      showResult({ ok: false, status: 'не получилось', reply: 'не получилось: ' + err.message + '. Папка не удалена.' });
    }
    if (st.mode === 'browse') renderFolder();
    refreshSoon();
  }

  function notesWord(n) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'заметка';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'заметки';
    return 'заметок';
  }

  // ---------- Связь с приложением ----------

  window.addEventListener('online', () => { if (st.mode === 'editor') syncEditorControls(); });
  window.addEventListener('offline', () => { if (st.mode === 'editor') syncEditorControls(); });

  window.JarvisNotes = {
    /** force: при возвращении в приложение перезапросить дерево, даже если оно свежее. */
    onTab(name, force) {
      if (name !== 'notes') return;
      if (st.mode === 'browse') renderFolder();
      renderStamp();
      refreshTree(!!force);
    },
    /** Изменение через сервер в другом месте (чат, «Отменить»): дерево перезапросим при следующем открытии. */
    invalidate() { store.invalidate(); },
    /** Открыть заметку с другого экрана (отметка даты в календаре). */
    open(id) {
      showTab('notes');
      openNote(id);
    }
  };
})();
