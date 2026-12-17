// Экраны «Сегодня» и «Календарь», согласие на основной календарь.
// Модель здесь не нужна: сервер отдаёт планы и задачи кодом.
// Текст владельца (название события, задача) уходит на сервер только через JarvisPrivacy.prepareText.
// Без интернета: показываем последние загруженные планы с временем; изменения не принимаем.
'use strict';

(function () {
  const D = JarvisDates;
  const CACHE_KEY = 'jarvis.plans';
  const CACHE_MAX = 10;

  // ---------- Сохранённые планы на устройстве ----------

  function cacheAll() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
  }
  function cacheGet(key) {
    return cacheAll()[key] || null;
  }
  function cachePut(key, data) {
    const all = cacheAll();
    all[key] = { at: new Date().toISOString(), data };
    const keys = Object.keys(all).sort((a, b) => all[b].at.localeCompare(all[a].at));
    keys.slice(CACHE_MAX).forEach((k) => delete all[k]);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(all)); } catch { /* память устройства заполнена: просто не сохраняем */ }
  }

  function when(iso) {
    return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  /** Планы с сервера; без связи последние сохранённые. {data, at, fresh, error} */
  async function fetchPlans(from, to, tasks) {
    const key = from + '_' + to + (tasks ? '_t' : '');
    const cached = cacheGet(key);
    if (!isConnected()) return { data: cached && cached.data, at: cached && cached.at, error: 'сначала подключитесь в «Настройках»' };
    if (!navigator.onLine) return { data: cached && cached.data, at: cached && cached.at, error: 'нет интернета' };
    try {
      const r = await api({ action: 'plans', from, to, tasks: !!tasks });
      if (!r.ok) throw new Error(r.error || 'ошибка сервера');
      cachePut(key, r);
      return { data: r, at: new Date().toISOString(), fresh: true };
    } catch (err) {
      return { data: cached && cached.data, at: cached && cached.at, error: navigator.onLine ? err.message : 'нет интернета' };
    }
  }

  function showStamp(el, res) {
    el.className = 'stamp' + (res.fresh ? '' : ' old');
    if (res.fresh) el.textContent = 'Обновлено в ' + new Date(res.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    else if (res.data) el.textContent = 'Не обновлено: ' + res.error + '. Показано на ' + when(res.at) + '. Изменения сейчас не принимаются.';
    else el.textContent = 'Не загружено: ' + res.error + '. Сохранённых планов на эти дни нет.';
  }

  /** Менять можно только со связью: без интернета изменения не принимаются. */
  function canEdit(msgEl) {
    if (isConnected() && navigator.onLine) return true;
    if (msgEl) {
      msgEl.className = 'hint bad';
      msgEl.textContent = isConnected() ? 'Нет интернета: изменения не принимаются.' : 'Сначала подключитесь в «Настройках».';
    }
    return false;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** Текст для отправки: личные данные метками, запрещённое не уходит. */
  function safe(raw, msgEl) {
    const r = JarvisPrivacy.prepareText(raw, getPersonal());
    if (!r.ok && msgEl) {
      msgEl.className = 'hint bad';
      msgEl.textContent = r.blocked.message;
    }
    return r;
  }

  /** Показ на устройстве: метки обратно в настоящие значения. */
  function shown(text) {
    return JarvisPrivacy.restore(String(text || ''), getPersonal());
  }

  function eventRow(ev, dayIso, onPick) {
    const row = el(onPick && ev.src === 'jarvis' ? 'button' : 'div', 'ev-row' + (ev.src === 'primary' ? ' primary' : ''));
    if (row.tagName === 'BUTTON') {
      row.type = 'button';
      row.onclick = () => onPick(ev);
      row.title = 'Изменить';
    }
    row.appendChild(el('span', 'ev-time', D.timeText(ev, dayIso)));
    const t = el('span', 'ev-title', shown(ev.title.replace(/ \(основной календарь\)$/, '')));
    if (ev.recurring) t.appendChild(el('span', 'ev-tag', '↻'));
    if (ev.src === 'primary') t.appendChild(el('span', 'ev-tag', 'основной'));
    row.appendChild(t);
    return row;
  }

  /** Отметка даты из заметки: нажатие открывает заметку. В Google Календаре её нет. */
  function noteDateRow(d) {
    const row = el('button', 'ev-row note-date');
    row.type = 'button';
    row.title = 'Открыть заметку';
    row.appendChild(el('span', 'ev-time', d.time ? d.time + (d.end ? '–' + d.end : '') : '📝'));
    const t = el('span', 'ev-title', (d.time ? '📝 ' : '') + shown(d.title) + ': ' + shown(d.context));
    t.appendChild(el('span', 'ev-tag', 'заметка'));
    row.appendChild(t);
    row.onclick = () => { if (window.JarvisNotes) JarvisNotes.open(d.noteId); };
    return row;
  }

  function noteDatesByDay(list) {
    const out = {};
    (list || []).forEach((d) => { (out[d.date] = out[d.date] || []).push(d); });
    return out;
  }

  // ---------- Результат действия: текст, «Отменить», «Да / Нет» ----------

  function resultCard(box, r, after) {
    box.textContent = '';
    const card = el('div', 'card result');
    const badge = el('span', 'badge ' + (r.status === 'готово' ? 'ok' : r.status === 'жду тебя' ? 'wait' : 'bad'), r.status || (r.ok ? 'готово' : 'не получилось'));
    card.appendChild(badge);
    card.appendChild(el('span', 'result-text', shown(r.reply || r.error || 'Пустой ответ сервера.')));
    const row = el('div', 'btn-row');
    (r.actions || []).forEach((a) => {
      const b = smallButton('Отменить');
      b.onclick = async () => {
        if (!canEdit()) return;
        b.disabled = true;
        try {
          const u = await api({ action: 'undo', actionId: a.id });
          resultCard(box, { ok: u.ok, status: u.status, reply: u.reply }, after);
          if (after) after();
        } catch (err) {
          b.disabled = false;
          card.appendChild(el('p', 'hint bad', 'Не получилось: ' + err.message));
        }
      };
      row.appendChild(b);
    });
    (r.confirms || []).forEach((c) => {
      card.appendChild(el('div', 'confirm-q', c.text));
      const yes = smallButton('Да', 'yes');
      const no = smallButton('Нет');
      const answer = async (val) => {
        if (!canEdit()) return;
        yes.disabled = no.disabled = true;
        try {
          const a = await api({ action: 'confirm', token: c.token, yes: val });
          resultCard(box, a, after);
          if (after) after();
        } catch (err) {
          yes.disabled = no.disabled = false;
          card.appendChild(el('p', 'hint bad', 'Не получилось: ' + err.message));
        }
      };
      yes.onclick = () => answer(true);
      no.onclick = () => answer(false);
      row.appendChild(yes);
      row.appendChild(no);
    });
    if (row.childNodes.length) card.appendChild(row);
    const close = el('button', 'link', 'Скрыть');
    close.type = 'button';
    close.onclick = () => { box.textContent = ''; };
    card.appendChild(close);
    box.appendChild(card);
  }

  // ---------- «Сегодня» ----------

  let todayBusy = false;

  async function loadToday() {
    if (todayBusy) return;
    todayBusy = true;
    const today = D.isoOf(Date.now());
    $('today-title').textContent = 'Сегодня, ' + D.dayLabel(today);
    try {
      const res = await fetchPlans(today, today, true);
      showStamp($('today-stamp'), res);
      renderToday(res.data, today);
    } finally {
      todayBusy = false;
    }
  }

  function renderToday(data, today) {
    const evBox = $('today-events');
    const tBox = $('today-tasks');
    evBox.textContent = '';
    tBox.textContent = '';
    if (!data) return;
    const events = D.byDay(data.events || [], today, today)[today];
    const fromNotes = noteDatesByDay(data.noteDates)[today] || [];
    if (!events.length && !fromNotes.length) evBox.appendChild(el('p', 'hint', 'В календаре на сегодня ничего нет.'));
    events.forEach((ev) => evBox.appendChild(eventRow(ev, today)));
    fromNotes.forEach((d) => evBox.appendChild(noteDateRow(d)));

    const tasks = data.tasks || [];
    if (!tasks.length) tBox.appendChild(el('p', 'hint', 'Задач нет. Добавьте ниже или напишите в чат: «задача: …».'));
    tasks.forEach((t) => {
      const row = el('label', 'task' + (t.done ? ' done' : ''));
      const box = el('input');
      box.type = 'checkbox';
      box.checked = t.done;
      box.onchange = async () => {
        if (!canEdit($('task-msg'))) { box.checked = !box.checked; return; }
        box.disabled = true;
        try {
          const r = await api({ action: 'setTask', id: t.id, done: box.checked });
          if (!r.ok) throw new Error(r.reply || r.error || 'ошибка');
          t.done = r.task.done;
          row.classList.toggle('done', t.done);
          $('task-msg').className = 'hint ok';
          $('task-msg').textContent = t.done ? 'Отмечено: сделано.' : 'Снова открыта.';
        } catch (err) {
          box.checked = !box.checked;
          $('task-msg').className = 'hint bad';
          $('task-msg').textContent = 'Не получилось: ' + err.message;
        }
        box.disabled = false;
      };
      row.appendChild(box);
      const txt = el('span', 'task-text', shown(t.text));
      if (t.due) txt.appendChild(el('span', 'task-due' + (t.overdue ? ' late' : ''), (t.overdue ? 'просрочено: ' : 'срок: ') + D.dayShort(t.due)));
      row.appendChild(txt);
      tBox.appendChild(row);
    });
  }

  $('task-form').onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('task-msg');
    const raw = $('task-text').value.trim();
    if (!raw) return;
    if (!canEdit(msg)) return;
    const s = safe(raw, msg);
    if (!s.ok) return;
    const btn = $('task-form').querySelector('button');
    btn.disabled = true;
    try {
      const r = await api({ action: 'addTask', requestId: crypto.randomUUID(), text: s.text, due: $('task-due').value || '' });
      msg.className = 'hint ' + (r.ok ? 'ok' : 'bad');
      msg.textContent = shown(r.reply || r.error || '');
      if (r.ok) {
        $('task-text').value = '';
        $('task-due').value = '';
        loadToday();
      }
    } catch (err) {
      msg.className = 'hint bad';
      msg.textContent = 'Не получилось: ' + err.message + '. Задача могла не сохраниться: обновите экран.';
    }
    btn.disabled = false;
  };

  // ---------- «Календарь» ----------

  const cal = { view: 'week', anchor: null, picked: null, events: [], noteDates: {}, from: '', to: '' };
  let calSeq = 0;

  function calRange() {
    if (cal.view === 'week') {
      const from = D.weekStart(cal.anchor);
      return [from, D.addDays(from, 6)];
    }
    const g = D.monthGrid(cal.anchor);
    return [g[0], g[41]];
  }

  async function loadCalendar() {
    if (!cal.anchor) cal.anchor = D.isoOf(Date.now());
    const [from, to] = calRange();
    cal.from = from;
    cal.to = to;
    $('cal-label').textContent = cal.view === 'week' ? D.rangeLabel(from, to) : D.monthLabel(D.monthStart(cal.anchor));
    document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.view === cal.view));
    const seq = ++calSeq;
    const res = await fetchPlans(from, to, false);
    if (seq !== calSeq) return; // пока грузили, листнули дальше
    showStamp($('cal-stamp'), res);
    cal.events = (res.data && res.data.events) || [];
    cal.noteDates = noteDatesByDay(res.data && res.data.noteDates);
    renderCalendar(!!res.data);
  }

  function renderCalendar(hasData) {
    const body = $('cal-body');
    body.textContent = '';
    $('cal-day').textContent = '';
    if (!hasData) return;
    const today = D.isoOf(Date.now());
    const map = D.byDay(cal.events, cal.from, cal.to);
    if (cal.view === 'week') {
      Object.keys(map).forEach((iso) => body.appendChild(dayBlock(iso, map[iso], today, cal.noteDates[iso])));
      return;
    }
    const grid = el('div', 'month');
    ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].forEach((w) => grid.appendChild(el('div', 'mh', w)));
    const month = cal.anchor.slice(0, 7);
    Object.keys(map).forEach((iso) => {
      const c = el('button', 'mc' + (iso.slice(0, 7) !== month ? ' out' : '') + (iso === today ? ' today' : '') + (iso === cal.picked ? ' picked' : ''));
      c.type = 'button';
      c.appendChild(el('span', 'mn', String(Number(iso.slice(8)))));
      map[iso].slice(0, 2).forEach((ev) => c.appendChild(el('span', 'mt' + (ev.src === 'primary' ? ' primary' : ''), shown(ev.title.replace(/ \(основной календарь\)$/, '')))));
      if (map[iso].length > 2) c.appendChild(el('span', 'mt more', '+' + (map[iso].length - 2)));
      if (cal.noteDates[iso]) c.appendChild(el('span', 'mt note', '📝 ' + cal.noteDates[iso].length));
      c.onclick = () => {
        cal.picked = iso;
        renderCalendar(true);
      };
      grid.appendChild(c);
    });
    body.appendChild(grid);
    if (cal.picked && map[cal.picked]) $('cal-day').appendChild(dayBlock(cal.picked, map[cal.picked], today, cal.noteDates[cal.picked]));
  }

  function dayBlock(iso, events, today, fromNotes) {
    const b = el('div', 'day' + (iso === today ? ' today' : ''));
    const h = el('div', 'day-h');
    h.appendChild(el('span', '', D.dayLabel(iso)));
    const add = el('button', 'link', '+');
    add.type = 'button';
    add.title = 'Добавить на этот день';
    add.onclick = () => openForm('add', null, iso);
    h.appendChild(add);
    b.appendChild(h);
    if (!events.length && !(fromNotes || []).length) b.appendChild(el('div', 'ev-empty', '—'));
    events.forEach((ev) => b.appendChild(eventRow(ev, iso, (x) => openForm('edit', x))));
    (fromNotes || []).forEach((d) => b.appendChild(noteDateRow(d)));
    return b;
  }

  function step(dir) {
    cal.anchor = cal.view === 'week' ? D.addDays(cal.anchor, 7 * dir) : D.addMonths(cal.anchor, dir);
    cal.picked = null;
    loadCalendar();
  }
  $('cal-prev').onclick = () => step(-1);
  $('cal-next').onclick = () => step(1);
  $('cal-today').onclick = () => { cal.anchor = D.isoOf(Date.now()); cal.picked = cal.view === 'month' ? cal.anchor : null; loadCalendar(); };
  document.querySelectorAll('.seg button').forEach((b) => {
    b.onclick = () => { cal.view = b.dataset.view; cal.picked = null; loadCalendar(); };
  });

  // ---------- Форма: добавить или изменить ----------

  let formMode = 'add';
  let editing = null;

  /** Напоминание в списке; если такого значения нет среди вариантов, добавляем его. */
  function setReminder(v) {
    const sel = $('ev-rem');
    sel.querySelectorAll('option[data-extra]').forEach((o) => o.remove());
    if (v === undefined) {
      const o = el('option', '', 'не менять');
      o.value = 'keep';
      o.dataset.extra = '1';
      sel.insertBefore(o, sel.firstChild);
      sel.value = 'keep';
      return;
    }
    const val = v === null ? '' : String(v);
    if (![...sel.options].some((o) => o.value === val)) {
      const o = el('option', '', 'за ' + v + ' мин');
      o.value = val;
      o.dataset.extra = '1';
      sel.appendChild(o);
    }
    sel.value = val;
  }

  function openForm(mode, ev, iso) {
    formMode = mode;
    editing = ev || null;
    const f = $('ev-form');
    f.hidden = false;
    $('ev-msg').textContent = '';
    if (mode === 'edit') {
      $('ev-form-title').textContent = 'Изменить событие';
      $('ev-title').value = shown(ev.title);
      $('ev-date').value = D.isoOf(ev.start);
      $('ev-start').value = D.hmOf(ev.start);
      $('ev-end').value = D.hmOf(ev.end);
      setReminder(ev.reminder);
      $('ev-note').textContent = ev.recurring ? 'Это повтор серии: изменится только он, остальные останутся.' : '';
      $('ev-submit').textContent = 'Сохранить';
    } else {
      $('ev-form-title').textContent = 'Новое событие';
      $('ev-title').value = '';
      $('ev-date').value = iso || cal.picked || D.isoOf(Date.now());
      $('ev-start').value = '';
      $('ev-end').value = '';
      setReminder(null);
      $('ev-note').textContent = 'Повторы («каждый понедельник») пока только через чат.';
      $('ev-submit').textContent = 'Добавить';
    }
    f.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('ev-title').focus({ preventScroll: true });
  }

  $('cal-add-open').onclick = () => openForm('add');
  $('ev-cancel').onclick = () => { $('ev-form').hidden = true; };

  $('ev-form').onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('ev-msg');
    msg.className = 'hint';
    msg.textContent = '';
    if (!canEdit(msg)) return;
    const date = $('ev-date').value;
    const start = D.normTime($('ev-start').value);
    const endRaw = $('ev-end').value.trim();
    const end = endRaw ? D.normTime(endRaw) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { msg.className = 'hint bad'; msg.textContent = 'Укажите дату.'; return; }
    if (!start) { msg.className = 'hint bad'; msg.textContent = 'Укажите время начала.'; return; }
    if (endRaw && !end) { msg.className = 'hint bad'; msg.textContent = 'Неверное время конца.'; return; }

    const raw = $('ev-title').value.trim();
    if (!raw) { msg.className = 'hint bad'; msg.textContent = 'Укажите название.'; return; }
    const s = safe(raw, msg);
    if (!s.ok) return;
    const rem = $('ev-rem').value;
    const reminderMinutes = rem === 'keep' ? undefined : rem === '' ? null : Number(rem);
    let body;
    if (formMode === 'edit') {
      body = { action: 'editEvent', requestId: crypto.randomUUID(), id: editing.id, start: editing.start, title: s.text, newDate: date, newStart: start, newEnd: end, reminderMinutes };
    } else {
      body = { action: 'addEvent', requestId: crypto.randomUUID(), title: s.text, date, start, end, reminderMinutes };
    }
    const btn = $('ev-submit');
    btn.disabled = true;
    msg.textContent = 'В работе…';
    try {
      const r = await api(body);
      msg.textContent = '';
      resultCard($('cal-result'), r, loadCalendar);
      if (r.ok) $('ev-form').hidden = true;
      $('cal-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (r.ok && cal.view === 'week' && (date < cal.from || date > cal.to)) cal.anchor = date;
      loadCalendar();
    } catch (err) {
      msg.className = 'hint bad';
      msg.textContent = 'Не получилось: ' + err.message + '. Обновите экран и проверьте, не записалось ли.';
    }
    btn.disabled = false;
  };

  // ---------- Настройки: основной календарь ----------

  function showPrimary(on) {
    $('primary-on').checked = !!on;
  }

  $('primary-on').onchange = async () => {
    const box = $('primary-on');
    const msg = $('primary-msg');
    if (!canEdit(msg)) { box.checked = !box.checked; return; }
    box.disabled = true;
    try {
      const r = await api({ action: 'setPrimary', enabled: box.checked });
      if (!r.ok) throw new Error(r.error || 'ошибка');
      showPrimary(r.readPrimary);
      msg.className = 'hint ok';
      msg.textContent = r.readPrimary ? 'Разрешено. События основного календаря видны на экранах с пометкой «основной».' : 'Выключено. Основной календарь больше не читается.';
      localStorage.removeItem(CACHE_KEY); // сохранённые планы были с другим составом
    } catch (err) {
      box.checked = !box.checked;
      msg.className = 'hint bad';
      msg.textContent = 'Не получилось: ' + err.message;
    }
    box.disabled = false;
  };

  // ---------- Связь с остальным приложением ----------

  function onTab(name) {
    if (name === 'today') loadToday();
    if (name === 'calendar') loadCalendar();
  }

  function updateNet() {
    const off = !navigator.onLine;
    document.querySelectorAll('[data-needs-net]').forEach((x) => { x.disabled = off; });
  }
  window.addEventListener('online', () => {
    updateNet();
    const active = document.querySelector('.tab.active');
    if (active) onTab(active.id.replace('tab-', ''));
  });
  window.addEventListener('offline', updateNet);
  updateNet();

  /** «В календарь» у даты в заметке: обычная форма нового события, уже заполненная. Время можно поправить. */
  function addFromNote(p) {
    cal.anchor = p.date;
    cal.view = 'week';
    cal.picked = null;
    showTab('calendar');
    openForm('add', null, p.date);
    $('ev-title').value = p.title.slice(0, 100);
    $('ev-start').value = p.start || '';
    $('ev-end').value = p.end || '';
    $('ev-note').textContent = p.start ? 'Время взято из заметки, его можно поправить.' : 'В заметке нет времени: укажите начало.';
    (p.start ? $('ev-title') : $('ev-start')).focus({ preventScroll: true });
  }

  window.JarvisPlanner = { onTab, showPrimary, addFromNote };
  // Общие детали для экрана «Заметки» (notes.js).
  window.JarvisUi = { el, safe, shown, canEdit, resultCard, when };
})();
