// Экран «Заметки»: папки, список, поиск, просмотр и правка, «Переместить», удаление в корзину.
// Название, текст и поисковый запрос уходят на сервер только через safe() → JarvisPrivacy.prepareText.
// Без интернета: последние загруженные списки и открытые заметки, только чтение.
'use strict';

(function () {
  const { el, safe, shown, canEdit, resultCard, when } = window.JarvisUi;
  const D = JarvisDates;
  const CACHE_KEY = 'jarvis.notes';
  const CACHE_MAX = 30;

  const st = { folderId: '', crumbs: [], open: null, searchSeq: 0 };

  // ---------- Сохранённое на устройстве ----------

  function cacheAll() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
  }
  function cacheGet(key) {
    return cacheAll()[key] || null;
  }
  /** req: когда начат запрос. Ответ на более ранний запрос не заменяет более новый. */
  function cachePut(key, data, req) {
    const all = cacheAll();
    if (all[key] && all[key].req && req && all[key].req > req) return;
    all[key] = { at: new Date().toISOString(), req: req || Date.now(), data };
    Object.keys(all).sort((a, b) => all[b].at.localeCompare(all[a].at)).slice(CACHE_MAX).forEach((k) => delete all[k]);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(all)); } catch { /* память заполнена */ }
  }
  function cacheDrop(prefix) {
    const all = cacheAll();
    Object.keys(all).filter((k) => k.indexOf(prefix) === 0).forEach((k) => delete all[k]);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(all)); } catch { /* ничего */ }
  }

  /** Запрос на чтение; без связи сохранённое. {data, at, fresh, error} */
  async function read(body, key) {
    const cached = cacheGet(key);
    if (!isConnected() || !navigator.onLine) {
      return { data: cached && cached.data, at: cached && cached.at, error: isConnected() ? 'нет интернета' : 'сначала подключитесь в «Настройках»' };
    }
    const req = Date.now();
    try {
      const r = await api(body);
      if (!r.ok) return { error: (r.reply || r.error || 'ошибка').replace(/^не получилось: /, '') };
      cachePut(key, r, req);
      return { data: r, at: new Date().toISOString(), fresh: true };
    } catch (err) {
      return { data: cached && cached.data, at: cached && cached.at, error: err.message };
    }
  }

  function stamp(res) {
    const s = $('n-stamp');
    s.className = 'stamp' + (res.fresh ? '' : ' old');
    if (res.fresh) s.textContent = '';
    else if (res.data) s.textContent = 'Не обновлено: ' + res.error + '. Показано на ' + when(res.at) + '. Изменения сейчас не принимаются.';
    else s.textContent = 'Не загружено: ' + res.error + '.';
  }

  function msg(text, ok) {
    $('n-msg').className = 'hint ' + (ok ? 'ok' : 'bad');
    $('n-msg').textContent = text;
  }

  // ---------- Папка: список ----------

  /** Папка: сразу сохранённый на устройстве список, свежий в фоне. Ответ для папки, из которой ушли, не рисуется. */
  async function loadFolder(id) {
    st.folderId = id || '';
    const folderId = st.folderId;
    const seq = ++st.searchSeq; // общий счётчик с поиском: на экране только последний открытый список
    showBrowse();
    const key = 'list:' + folderId;
    const cached = cacheGet(key);
    if (cached) {
      st.crumbs = cached.data.crumbs || [];
      renderCrumbs();
      renderList(cached.data);
      if (isConnected() && navigator.onLine) { $('n-stamp').className = 'stamp'; $('n-stamp').textContent = 'обновляю…'; }
    } else {
      $('n-list').textContent = '';
      $('n-stamp').className = 'stamp';
      $('n-stamp').textContent = 'Загружаю…';
    }
    const res = await read({ action: 'notesList', folderId }, key);
    if (seq !== st.searchSeq || !$('n-editor').hidden) return;
    stamp(res);
    if (!res.data) { if (!cached) $('n-list').textContent = ''; return; }
    st.crumbs = res.data.crumbs || [];
    renderCrumbs();
    renderList(res.data);
  }

  function renderCrumbs() {
    const box = $('n-crumbs');
    box.textContent = '';
    const root = el('button', 'link crumb', 'Jarvis');
    root.type = 'button';
    root.onclick = () => loadFolder('');
    box.appendChild(root);
    st.crumbs.forEach((c, i) => {
      box.appendChild(el('span', 'crumb-sep', '/'));
      const b = el('button', 'link crumb' + (i === st.crumbs.length - 1 ? ' here' : ''), c.name);
      b.type = 'button';
      b.onclick = () => loadFolder(c.id);
      box.appendChild(b);
    });
    $('n-folder-actions').hidden = !st.folderId;
  }

  function renderList(data) {
    const box = $('n-list');
    box.textContent = '';
    (data.folders || []).forEach((f) => {
      const b = el('button', 'n-row folder');
      b.type = 'button';
      b.appendChild(el('span', 'n-ico', '📁'));
      b.appendChild(el('span', 'n-name', f.name));
      b.appendChild(el('span', 'n-sub', String(f.count)));
      b.onclick = () => loadFolder(f.id);
      box.appendChild(b);
    });
    (data.notes || []).forEach((n) => box.appendChild(noteRow(n.id, n.title, n.updated.slice(8, 10) + '.' + n.updated.slice(5, 7) + ' ' + n.updated.slice(11, 16))));
    if (!box.childNodes.length) box.appendChild(el('p', 'hint', 'Здесь пока пусто. «+ Заметка» или «+ Папка».'));
  }

  function noteRow(id, title, sub, snippet) {
    const b = el('button', 'n-row');
    b.type = 'button';
    b.appendChild(el('span', 'n-ico', '📝'));
    const t = el('span', 'n-name', shown(title));
    if (snippet) t.appendChild(el('span', 'n-snip', shown(snippet)));
    b.appendChild(t);
    b.appendChild(el('span', 'n-sub', sub || ''));
    b.onclick = () => openNote(id);
    return b;
  }

  // ---------- Поиск ----------

  let searchTimer = null;
  $('n-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 400);
  });

  async function runSearch() {
    const raw = $('n-search').value.trim();
    if (!raw) { loadFolder(st.folderId); return; }
    const s = safe(raw, $('n-msg'));
    if (!s.ok) return;
    const seq = ++st.searchSeq;
    showBrowse();
    const res = await read({ action: 'noteSearch', q: s.text }, 'search:' + s.text);
    if (seq !== st.searchSeq) return;
    stamp(res);
    const box = $('n-list');
    box.textContent = '';
    $('n-crumbs').textContent = 'Поиск: ' + raw;
    $('n-folder-actions').hidden = true;
    if (!res.data) return;
    if (!res.data.results.length) box.appendChild(el('p', 'hint', 'Ничего не нашлось.'));
    res.data.results.forEach((r) => box.appendChild(noteRow(r.id, r.title, r.folder || 'Jarvis', r.snippet)));
  }

  // ---------- Заметка: открыть, сохранить ----------

  function showBrowse() {
    $('n-browse').hidden = false;
    $('n-editor').hidden = true;
    st.open = null;
  }

  async function fillMoveList(current) {
    const sel = $('n-move-to');
    const res = await read({ action: 'foldersAll' }, 'folders');
    sel.textContent = '';
    ((res.data && res.data.folders) || []).forEach((f) => {
      const o = el('option', '', f.path || 'Jarvis (корень)');
      o.value = f.id;
      if (f.id === current) o.disabled = true;
      sel.appendChild(o);
    });
  }

  function openEditor(note) {
    st.open = note;
    $('n-browse').hidden = true;
    $('n-editor').hidden = false;
    $('n-msg').textContent = '';
    $('n-title').value = note ? shown(note.title) : '';
    $('n-text').value = note ? shown(note.text) : '';
    $('n-where').textContent = note ? 'Папка: ' + (note.folder || 'Jarvis') + ' · изменена ' + note.updated.slice(0, 16) : 'Новая заметка в «' + (st.crumbs.map((c) => c.name).join(' / ') || 'Jarvis') + '»';
    $('n-note-actions').hidden = !note;
    renderDates(note);
    const off = !navigator.onLine;
    $('n-title').readOnly = off;
    $('n-text').readOnly = off;
    if (note) fillMoveList(rootIdOf(note));
    (note ? $('n-text') : $('n-title')).focus({ preventScroll: true });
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

  /** У заметки из корня folderId это ID «Jarvis»; в списке папок корень это ''. */
  function rootIdOf(note) {
    return note.folder ? note.folderId : '';
  }

  async function openNote(id) {
    const res = await read({ action: 'noteGet', id }, 'note:' + id);
    stamp(res);
    if (!res.data) { msg('Не открылась: ' + res.error, false); return; }
    openEditor(res.data.note);
  }

  $('n-new-note').onclick = () => openEditor(null);
  $('n-close').onclick = () => loadFolder(st.folderId);

  $('n-editor').onsubmit = async (e) => {
    e.preventDefault();
    if (!canEdit($('n-msg'))) return;
    const t = safe($('n-title').value.trim(), $('n-msg'));
    if (!t.ok) return;
    if (!t.text) { msg('Укажите название.', false); return; }
    const x = safe($('n-text').value, $('n-msg'));
    if (!x.ok) return;
    const body = st.open
      ? { action: 'noteSave', requestId: crypto.randomUUID(), id: st.open.id, baseVersion: st.open.version, title: t.text, text: x.text }
      : { action: 'noteSave', requestId: crypto.randomUUID(), folderId: st.folderId, title: t.text, text: x.text };
    await act(body, (r) => {
      if (r.note) {
        r.note.text = x.text;
        st.open = r.note;
        renderDates(r.note);
        $('n-where').textContent = 'Папка: ' + (r.note.folder || 'Jarvis') + ' · изменена ' + r.note.updated.slice(0, 16);
        $('n-note-actions').hidden = false;
        fillMoveList(rootIdOf(r.note));
      }
    });
  };

  $('n-move').onclick = async () => {
    if (!st.open || !canEdit($('n-msg'))) return;
    await act({ action: 'noteMove', requestId: crypto.randomUUID(), id: st.open.id, folderId: $('n-move-to').value }, (r) => {
      if (r.note) { r.note.text = st.open.text; st.open = r.note; $('n-where').textContent = 'Папка: ' + (r.note.folder || 'Jarvis'); fillMoveList(rootIdOf(r.note)); }
    });
  };

  $('n-delete').onclick = async () => {
    if (!st.open || !canEdit($('n-msg'))) return;
    await act({ action: 'noteDelete', requestId: crypto.randomUUID(), id: st.open.id }, () => loadFolder(st.folderId));
  };

  /** Выполнить изменение: результат с «Отменить» сверху экрана, списки на устройстве сбрасываются. */
  async function act(body, onOk) {
    const btns = document.querySelectorAll('#tab-notes button');
    btns.forEach((b) => { b.disabled = true; });
    try {
      const r = await api(body);
      resultCard($('n-result'), r, () => { cacheDrop('list:'); cacheDrop('note:'); loadFolder(st.folderId); });
      $('n-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (r.ok) {
        cacheDrop('list:');
        cacheDrop('search:');
        cacheDrop('folders');
        if (onOk) onOk(r);
      }
      return r;
    } catch (err) {
      msg('Не получилось: ' + err.message + '. Обновите экран и проверьте, сохранилось ли.', false);
      return null;
    } finally {
      btns.forEach((b) => { b.disabled = false; });
      document.querySelectorAll('[data-needs-net]').forEach((x) => { x.disabled = !navigator.onLine; });
    }
  }

  // ---------- Папки: создать, переименовать, удалить ----------

  let folderMode = 'create';
  function openFolderForm(mode) {
    folderMode = mode;
    $('n-folder-form').hidden = false;
    $('n-folder-name').value = mode === 'rename' && st.crumbs.length ? st.crumbs[st.crumbs.length - 1].name : '';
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
    const body = folderMode === 'rename'
      ? { action: 'folderRename', requestId: crypto.randomUUID(), id: st.folderId, name: s.text }
      : { action: 'folderCreate', requestId: crypto.randomUUID(), parentId: st.folderId, name: s.text };
    const r = await act(body);
    if (r && r.ok) {
      $('n-folder-form').hidden = true;
      loadFolder(st.folderId);
    }
  };

  $('n-del-folder').onclick = async () => {
    if (!st.folderId || !canEdit($('n-msg'))) return;
    const id = st.folderId;
    const parent = st.crumbs.length > 1 ? st.crumbs[st.crumbs.length - 2].id : '';
    const r = await act({ action: 'folderDelete', requestId: crypto.randomUUID(), id });
    if (!r) return;
    if (r.ok) { loadFolder(parent); return; }
    if (r.status === 'жду тебя') {
      // Папка не пустая: сервер сказал, сколько заметок. Удаляем только после «Да».
      const card = $('n-result').querySelector('.result');
      const row = el('div', 'btn-row');
      const yes = smallButton('Да, в корзину', 'yes');
      const no = smallButton('Нет');
      yes.onclick = async () => {
        const d = await act({ action: 'folderDelete', requestId: crypto.randomUUID(), id, confirm: true });
        if (d && d.ok) loadFolder(parent);
      };
      no.onclick = () => { $('n-result').textContent = ''; };
      row.appendChild(yes);
      row.appendChild(no);
      card.insertBefore(row, card.lastChild);
    }
  };

  // ---------- Связь с приложением ----------

  window.JarvisNotes = {
    onTab(name) { if (name === 'notes' && $('n-editor').hidden) loadFolder(st.folderId); },
    /** Открыть заметку с другого экрана (отметка даты в календаре). */
    open(id) {
      showTab('notes');
      openNote(id);
    }
  };
})();
