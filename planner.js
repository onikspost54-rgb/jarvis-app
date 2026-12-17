// Экраны «Сегодня» и «Календарь», согласие на основной календарь.
// Модель здесь не нужна: сервер отдаёт планы и задачи кодом.
// Текст владельца (название события, задача) уходит на сервер только через JarvisPrivacy.prepareText.
// Без интернета: показываем последние загруженные планы с временем; изменения не принимаем.
'use strict';

(function () {
  const D = JarvisDates;
  const S = JarvisPlansStore;
  const DONE_SHOW_MS = 4000; // сколько видна пометка «готово» после ответа сервера

  // ---------- Планы на устройстве: сразу показываем сохранённое, свежее грузим в фоне ----------

  const store = S.create({ storage: localStorage, dates: D });
  try { localStorage.removeItem('jarvis.plans'); } catch { /* старое хранилище до ускорения */ }
  const inflight = []; // запросы в пути: {months, tasks, req}
  let lastError = null;

  function when(iso) {
    return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function hm(ms) {
    return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  function curMonth() {
    return S.monthOf(D.isoOf(Date.now()));
  }
  function around(m) {
    return [S.addMonth(m, -1), m, S.addMonth(m, 1)];
  }
  function loadingMonth(m) {
    return inflight.some((f) => f.months.includes(m));
  }

  /** Один запрос за подряд идущие месяцы. Ответ ложится в память устройства, экран перерисовывается. */
  async function request(months, tasks) {
    if (!isConnected() || !navigator.onLine) {
      lastError = isConnected() ? 'нет интернета' : 'сначала подключитесь в «Настройках»';
      redraw();
      return;
    }
    const [from, to] = S.rangeOf(months);
    const f = { months, tasks: !!tasks, req: Date.now() };
    inflight.push(f);
    redraw();
    try {
      const r = await api({ action: 'plans', from, to, tasks: !!tasks });
      if (!r.ok) throw new Error(r.error || 'ошибка сервера');
      store.apply(r, f.req, months, !!tasks);
      lastError = null;
    } catch (err) {
      lastError = navigator.onLine ? err.message : 'нет интернета';
    } finally {
      inflight.splice(inflight.indexOf(f), 1);
    }
    redraw();
  }

  /** Обновить в фоне устаревшие месяцы (force: все указанные). Ничего не ждёт. */
  function refresh(months, opts) {
    const o = opts || {};
    let need = o.force ? months.slice() : months.filter((m) => store.isStale([m]));
    const needTasks = !!o.tasks && (o.force || store.tasksStale());
    if (!need.length && !needTasks) return;
    if (!need.length) need = [curMonth()];
    if (!o.force && inflight.some((f) => need.every((m) => f.months.includes(m)) && (!needTasks || f.tasks))) return;
    S.runs(need).forEach((run, i) => request(run, needTasks && i === 0));
  }

  function redraw() {
    const active = document.querySelector('.tab.active');
    if (!active) return;
    if (active.id === 'tab-today') drawToday();
    if (active.id === 'tab-calendar') drawCalendar();
  }

  /** Строка над экраном: откуда данные и насколько свежие. */
  function showStamp(elm, months, at) {
    const missing = months.filter((m) => !store.has(m));
    const loading = months.some(loadingMonth);
    const offline = !isConnected() || !navigator.onLine;
    let cls = 'stamp';
    let text;
    if (missing.length) {
      if (loading) text = 'Загружаю…';
      else { cls += ' old'; text = 'Не загружено: ' + (lastError || 'нет связи с сервером') + '. Сохранённых планов на эти дни нет.'; }
    } else if (loading) {
      text = 'Показано на ' + hm(at) + ', обновляю…';
    } else if (lastError && store.isStale(months)) {
      cls += ' old';
      text = 'Не обновлено: ' + lastError + '. Показано на ' + when(at) + '.' + (offline ? ' Изменения сейчас не принимаются.' : '');
    } else {
      text = 'Обновлено в ' + hm(at);
    }
    elm.className = cls;
    elm.textContent = text;
  }

  /** Пометка моего изменения: «сохраняется», потом «готово» (только после ответа сервера). */
  function pendingTag(x) {
    if (x.pending === 'saving') return el('span', 'ev-tag saving', 'сохраняется');
    if (x.pending === 'deleting') return el('span', 'ev-tag saving', 'удаляется');
    if (x.pending === 'done' && Date.now() - x.doneAt < DONE_SHOW_MS) return el('span', 'ev-tag ok', 'готово');
    return null;
  }
  function hideDoneLater() {
    setTimeout(redraw, DONE_SHOW_MS + 50);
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
    // Пока изменение не подтверждено сервером и не перечитано, его нельзя править: нет настоящего номера события.
    const editable = onPick && ev.src === 'jarvis' && !ev.pending;
    const row = el(editable ? 'button' : 'div', 'ev-row' + (ev.src === 'primary' ? ' primary' : '') + (ev.pending === 'saving' ? ' saving' : '') + (ev.pending === 'deleting' ? ' saving deleting' : ''));
    if (row.tagName === 'BUTTON') {
      row.type = 'button';
      row.onclick = () => onPick(ev);
      row.title = 'Изменить';
    }
    row.appendChild(el('span', 'ev-time', D.timeText(ev, dayIso)));
    const t = el('span', 'ev-title', shown(ev.title.replace(/ \(основной календарь\)$/, '')));
    if (ev.location) t.appendChild(el('span', 'ev-place', '📍 ' + shown(ev.location)));
    if (ev.recurring) t.appendChild(el('span', 'ev-tag', '↻'));
    if (ev.src === 'primary') t.appendChild(el('span', 'ev-tag', 'основной'));
    const tag = pendingTag(ev);
    if (tag) t.appendChild(tag);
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

  /** Открыть «Сегодня»: сразу из памяти устройства, в фоне свежее (force: даже если только что обновляли). */
  function loadToday(force) {
    drawToday();
    refresh([curMonth()], { tasks: true, force: !!force });
  }

  function drawToday() {
    const today = D.isoOf(Date.now());
    $('today-title').textContent = 'Сегодня, ' + D.dayLabel(today);
    const v = store.view(today, today);
    const tk = store.tasks();
    const months = [S.monthOf(today)];
    const ats = [v.at, tk.at].filter((x) => x !== null);
    showStamp($('today-stamp'), months, ats.length ? Math.min(...ats) : null);
    renderToday(v.missing.length ? null : v, tk.list, today);
  }

  function msgTask(text, ok) {
    $('task-msg').className = 'hint ' + (ok ? 'ok' : 'bad');
    $('task-msg').textContent = text;
  }

  function renderToday(data, tasks, today) {
    const evBox = $('today-events');
    const tBox = $('today-tasks');
    evBox.textContent = '';
    tBox.textContent = '';
    if (data) {
      const events = D.byDay(data.events || [], today, today)[today];
      const fromNotes = noteDatesByDay(data.noteDates)[today] || [];
      if (!events.length && !fromNotes.length) evBox.appendChild(el('p', 'hint', 'В календаре на сегодня ничего нет.'));
      events.forEach((ev) => evBox.appendChild(eventRow(ev, today)));
      fromNotes.forEach((d) => evBox.appendChild(noteDateRow(d)));
    }
    if (!tasks) return;
    if (!tasks.length) tBox.appendChild(el('p', 'hint', 'Задач нет. Добавьте ниже или напишите в чат: «задача: …».'));
    tasks.forEach((t) => {
      const row = el('label', 'task' + (t.done ? ' done' : '') + (t.pending === 'saving' ? ' saving' : ''));
      const box = el('input');
      box.type = 'checkbox';
      box.checked = t.done;
      box.disabled = t.pending === 'saving' && String(t.id).indexOf('tmp-') === 0; // новую задачу отметить можно после сохранения
      box.onchange = async () => {
        if (!canEdit($('task-msg'))) { box.checked = !box.checked; return; }
        const done = box.checked;
        // Сразу на экране с пометкой «сохраняется»; «готово» только после ответа сервера.
        const key = store.setTask(t.id, done);
        drawToday();
        try {
          const r = await api({ action: 'setTask', id: t.id, done });
          if (!r.ok) throw new Error(r.reply || r.error || 'ошибка');
          store.confirmTask(key, r.task);
          msgTask('Готово: ' + (r.task.done ? 'отмечено, сделано.' : 'задача снова открыта.'), true);
          hideDoneLater();
        } catch (err) {
          store.dropTask(key);
          msgTask('Не получилось: ' + err.message + '. Вернул как было.', false);
        }
        drawToday();
      };
      row.appendChild(box);
      const txt = el('span', 'task-text', shown(t.text));
      if (t.due) txt.appendChild(el('span', 'task-due' + (t.overdue ? ' late' : ''), (t.overdue ? 'просрочено: ' : 'срок: ') + D.dayShort(t.due)));
      const tag = pendingTag(t);
      if (tag) txt.appendChild(tag);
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
    const due = $('task-due').value || '';
    // Задача сразу в списке («сохраняется»); поле очищаем, при ошибке вернём текст обратно.
    const key = store.addTask({ id: 'tmp-' + crypto.randomUUID(), text: s.text, due, done: false, overdue: false });
    $('task-text').value = '';
    $('task-due').value = '';
    msg.textContent = '';
    drawToday();
    try {
      const r = await api({ action: 'addTask', requestId: crypto.randomUUID(), text: s.text, due });
      if (!r.ok || !r.task) throw new Error((r.reply || r.error || 'ошибка').replace(/^не получилось: /, ''));
      store.confirmTask(key, r.task);
      msg.className = 'hint ok';
      msg.textContent = shown(r.reply || 'готово');
      hideDoneLater();
    } catch (err) {
      store.dropTask(key);
      if (!$('task-text').value) { $('task-text').value = raw; $('task-due').value = due; }
      msg.className = 'hint bad';
      msg.textContent = 'Не получилось: ' + err.message + '. Вернул как было. Если связь пропала посреди сохранения, задача могла записаться: проверьте через минуту.';
    }
    drawToday();
  };

  // ---------- «Календарь» ----------

  const cal = { view: 'week', anchor: null, picked: null, events: [], noteDates: {}, from: '', to: '', missing: new Set() };

  function calRange() {
    if (cal.view === 'week') {
      const from = D.weekStart(cal.anchor);
      return [from, D.addDays(from, 6)];
    }
    const g = D.monthGrid(cal.anchor);
    return [g[0], g[41]];
  }

  /** Главный месяц экрана: для недели месяц её четверга. */
  function calMainMonth() {
    return S.monthOf(cal.view === 'week' ? D.addDays(cal.from, 3) : cal.anchor);
  }

  /** Открыть или пролистать «Календарь»: сразу из памяти устройства, в фоне свежее и месяц вперёд-назад. */
  function loadCalendar(force) {
    if (!cal.anchor) cal.anchor = D.isoOf(Date.now());
    const [from, to] = calRange();
    cal.from = from;
    cal.to = to;
    $('cal-label').textContent = cal.view === 'week' ? D.rangeLabel(from, to) : D.monthLabel(D.monthStart(cal.anchor));
    document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.view === cal.view));
    drawCalendar();
    // Нужные месяцы и по одному по бокам: следующее листание тоже без ожидания. Один запрос на кусок подряд.
    const want = S.monthsOf(from, to).concat(around(calMainMonth()));
    refresh(want, { force: !!force });
  }

  /** После «Отменить» и «Да / Нет»: свежее с сервера. */
  function reloadCalendar() {
    loadCalendar(true);
  }

  function drawCalendar() {
    if (!cal.from) return;
    const months = S.monthsOf(cal.from, cal.to);
    const v = store.view(cal.from, cal.to);
    showStamp($('cal-stamp'), months, v.at);
    cal.events = v.events;
    cal.noteDates = noteDatesByDay(v.noteDates);
    cal.missing = new Set(v.missing);
    renderCalendar();
  }

  function renderCalendar() {
    const body = $('cal-body');
    body.textContent = '';
    $('cal-day').textContent = '';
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
      map[iso].slice(0, 2).forEach((ev) => c.appendChild(el('span', 'mt' + (ev.src === 'primary' ? ' primary' : '') + (ev.pending === 'saving' ? ' saving' : ''), shown(ev.title.replace(/ \(основной календарь\)$/, '')))));
      if (map[iso].length > 2) c.appendChild(el('span', 'mt more', '+' + (map[iso].length - 2)));
      if (cal.noteDates[iso]) c.appendChild(el('span', 'mt note', '📝 ' + cal.noteDates[iso].length));
      c.onclick = () => {
        cal.picked = iso;
        renderCalendar();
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
    if (cal.missing.has(S.monthOf(iso))) b.appendChild(el('div', 'ev-empty', loadingMonth(S.monthOf(iso)) ? 'загружаю…' : 'нет данных'));
    else if (!events.length && !(fromNotes || []).length) b.appendChild(el('div', 'ev-empty', '—'));
    events.forEach((ev) => {
      const row = eventRow(ev, iso, (x) => openForm('edit', x));
      // Удалять можно только своё и уже сохранённое (у основного календаря и у «сохраняется» нет кнопки и свайпа).
      b.appendChild(ev.src === 'jarvis' && !ev.pending ? swipeRow(row, ev) : row);
    });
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
      $('ev-start').value = ev.allDay ? '' : D.hmOf(ev.start);
      $('ev-end').value = ev.allDay || ev.end === ev.start ? '' : D.hmOf(ev.end); // без конца: поле пустое
      setReminder(ev.reminder);
      $('ev-note').textContent = [ev.allDay ? 'Событие на весь день: оставьте «Начало» пустым, или впишите время, и оно станет обычным.' : '',
        ev.location ? '📍 ' + ev.location : '', ev.recurring ? 'Это повтор серии: изменится только он, остальные останутся.' : ''].filter(Boolean).join(' ');
      $('ev-submit').textContent = 'Сохранить';
      $('ev-del').hidden = false;
      $('ev-del').textContent = ev.recurring ? 'Удалить этот повтор' : 'Удалить';
      $('ev-del-series').hidden = !ev.recurring;
    } else {
      $('ev-del').hidden = true;
      $('ev-del-series').hidden = true;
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

  // ---------- Удаление: кнопка 🗑 и свайп влево у каждого события, кнопки в форме ----------

  let toastTimer = null;
  function hideToast() {
    clearTimeout(toastTimer);
    $('toast').textContent = '';
  }
  /** Итог удаления внизу экрана (с «Отменить»), чтобы экран не прыгал наверх. «Готово» само скрывается через 10 с. */
  function toast(r) {
    const box = $('toast');
    clearTimeout(toastTimer);
    resultCard(box, r, () => { reloadCalendar(); toastTimer = setTimeout(() => { box.textContent = ''; }, 6000); });
    if (r.status === 'готово') toastTimer = setTimeout(() => { box.textContent = ''; }, 10000);
  }

  /** Удалить событие: сразу «удаляется», после ответа сервера исчезает, при ошибке как было. «Отменить» вернёт. */
  async function deleteEvent(ev, series) {
    if (!ev || !canEdit($('ev-msg'))) {
      if (ev) toast({ ok: false, status: 'не получилось', reply: $('ev-msg').textContent || 'Нет связи: удаление сейчас не принимается.' });
      return;
    }
    let months = S.monthsOf(D.isoOf(ev.start), D.isoOf(Math.max(ev.end - 1, ev.start)));
    if (series) months = months.concat(S.monthsOf(cal.from, cal.to), around(calMainMonth()));
    const key = store.addDelete({ id: ev.id, start: ev.start, series }, months);
    if (editing && editing.id === ev.id && editing.start === ev.start) $('ev-form').hidden = true;
    $('ev-msg').textContent = '';
    drawCalendar();
    try {
      const r = await api({ action: 'deleteEvent', requestId: crypto.randomUUID(), id: ev.id, start: ev.start, scope: series ? 'series' : 'one' });
      if (r.ok && r.status === 'готово') {
        store.confirm(key);
        refresh(months, { force: true });
      } else {
        store.drop(key); // не удалено («не получилось» или ждёт «Да / Нет»): на экране как было
      }
      toast(r);
    } catch (err) {
      store.drop(key);
      toast({ ok: false, status: 'не получилось', reply: 'Не получилось: ' + err.message + '. На экране вернул как было. Если связь пропала посреди удаления, событие могло удалиться: проверьте через минуту.' });
      refresh(months, { force: true });
    }
    drawCalendar();
  }
  $('ev-del').onclick = () => deleteEvent(editing, false);
  $('ev-del-series').onclick = () => deleteEvent(editing, true);

  /**
   * Строка события с удалением: кнопка 🗑 справа и свайп влево (дальше трети ширины — удалить, меньше — вернуть на место).
   * Каждое событие удаляется отдельно; у повтора серии удаляется только этот день.
   */
  function swipeRow(row, ev) {
    const wrap = el('div', 'ev-wrap');
    wrap.appendChild(el('div', 'ev-swipe-bg', 'Удалить'));
    const front = el('div', 'ev-front');
    front.appendChild(row);
    const del = el('button', 'ev-del', '🗑');
    del.type = 'button';
    del.title = ev.recurring ? 'Удалить этот повтор' : 'Удалить';
    del.setAttribute('aria-label', del.title + ': ' + shown(ev.title));
    del.onclick = (e) => { e.stopPropagation(); hideToast(); deleteEvent(ev, false); };
    front.appendChild(del);
    wrap.appendChild(front);

    let x0 = 0;
    let y0 = 0;
    let dx = 0;
    let mode = ''; // '' ещё не ясно, 'swipe' тянем вбок, 'scroll' листаем экран
    let swiped = false;
    front.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      x0 = e.clientX; y0 = e.clientY; dx = 0; mode = '';
      hideToast(); // итог прошлого удаления не должен закрывать строки
      front.style.transition = 'none';
    });
    front.addEventListener('pointermove', (e) => {
      if (!x0 && !y0) return;
      const mx = e.clientX - x0;
      const my = e.clientY - y0;
      if (!mode && (Math.abs(mx) > 10 || Math.abs(my) > 10)) mode = Math.abs(mx) > Math.abs(my) && mx < 0 ? 'swipe' : 'scroll';
      if (mode !== 'swipe') return;
      if (front.setPointerCapture && !front.hasPointerCapture(e.pointerId)) front.setPointerCapture(e.pointerId);
      dx = Math.min(0, mx);
      front.style.transform = 'translateX(' + dx + 'px)';
      wrap.classList.toggle('armed', -dx > front.offsetWidth / 3);
    });
    const end = () => {
      front.style.transition = '';
      if (mode === 'swipe') {
        swiped = true;
        setTimeout(() => { swiped = false; }, 400);
        if (-dx > front.offsetWidth / 3) {
          front.style.transform = 'translateX(-100%)';
          setTimeout(() => deleteEvent(ev, false), 150);
        } else {
          front.style.transform = '';
          wrap.classList.remove('armed');
        }
      }
      x0 = 0; y0 = 0; mode = '';
    };
    front.addEventListener('pointerup', end);
    front.addEventListener('pointercancel', () => { mode = mode === 'swipe' ? 'swipe' : ''; dx = 0; end(); });
    // После свайпа палец отпускается над строкой: это не нажатие «Изменить».
    front.addEventListener('click', (e) => { if (swiped) { e.stopPropagation(); e.preventDefault(); } }, true);
    return wrap;
  }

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
    // Событие на весь день: пустое «Начало» оставляет его на весь день (можно сменить дату и название).
    const keepAllDay = formMode === 'edit' && editing.allDay && !$('ev-start').value.trim();
    if (!start && !keepAllDay) { msg.className = 'hint bad'; msg.textContent = 'Укажите время начала.'; return; }
    if (endRaw && !end) { msg.className = 'hint bad'; msg.textContent = 'Неверное время конца.'; return; }

    const raw = $('ev-title').value.trim();
    if (!raw) { msg.className = 'hint bad'; msg.textContent = 'Укажите название.'; return; }
    const s = safe(raw, msg);
    if (!s.ok) return;
    const rem = $('ev-rem').value;
    const reminderMinutes = rem === 'keep' ? undefined : rem === '' ? null : Number(rem);
    let body;
    if (formMode === 'edit') {
      body = { action: 'editEvent', requestId: crypto.randomUUID(), id: editing.id, start: editing.start, title: s.text, newDate: date, newStart: keepAllDay ? '' : start, newEnd: keepAllDay ? '' : end, reminderMinutes };
    } else {
      body = { action: 'addEvent', requestId: crypto.randomUUID(), title: s.text, date, start, end, reminderMinutes };
    }

    // Сразу на экране с пометкой «сохраняется». Время как поймёт сервер: конец раньше начала значит
    // следующий день; без конца событие без конца (конец = начало).
    const startMs = D.toMs(date, keepAllDay ? '00:00' : start);
    let endMs;
    if (keepAllDay) {
      endMs = D.toMs(D.addDays(date, 1), '00:00');
    } else if (end) {
      endMs = D.toMs(date, end);
      if (endMs <= startMs) endMs = D.toMs(D.addDays(date, 1), end);
    } else {
      endMs = startMs; // поле «Конец» пустое: событие без конца
    }
    const orig = formMode === 'edit' ? { id: editing.id, start: editing.start } : null;
    const ev = {
      id: 'tmp-' + body.requestId, title: s.text, start: startMs, end: endMs, allDay: keepAllDay, src: 'jarvis', location: editing && formMode === 'edit' ? editing.location : '',
      recurring: formMode === 'edit' ? !!editing.recurring : false,
      reminder: reminderMinutes === undefined ? (editing && editing.reminder) : reminderMinutes
    };
    let months = S.monthsOf(D.isoOf(startMs), D.isoOf(endMs - 1));
    if (orig) months = months.concat(S.monthsOf(D.isoOf(editing.start), D.isoOf(Math.max(editing.end - 1, editing.start))));
    const key = store.addPending(ev, orig, months);
    $('ev-form').hidden = true;
    msg.textContent = '';
    $('cal-result').textContent = '';
    if (cal.view === 'week' && (date < cal.from || date > cal.to)) cal.anchor = date;
    loadCalendar();

    try {
      const r = await api(body);
      if (r.ok && r.status === 'готово') {
        store.confirm(key);
        hideDoneLater();
        refresh(months, { force: true }); // перечитать с сервера: настоящий номер события
      } else {
        store.drop(key); // не записано («не получилось» или ждёт «Да / Нет»): на экране как было
      }
      resultCard($('cal-result'), r, reloadCalendar);
    } catch (err) {
      store.drop(key);
      resultCard($('cal-result'), { ok: false, status: 'не получилось', reply: 'Не получилось: ' + err.message + '. На экране вернул как было. Если связь пропала посреди сохранения, событие могло записаться: проверьте через минуту.' }, reloadCalendar);
      refresh(months, { force: true });
    }
    drawCalendar();
    $('cal-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
      store.clear(); // сохранённые планы были с другим составом
      refresh(around(curMonth()), { tasks: true, force: true });
    } catch (err) {
      box.checked = !box.checked;
      msg.className = 'hint bad';
      msg.textContent = 'Не получилось: ' + err.message;
    }
    box.disabled = false;
  };

  // ---------- Связь с остальным приложением ----------

  /** force: вернулись в приложение или появилась связь, перезапросить даже свежее. */
  function onTab(name, force) {
    if (name === 'today') loadToday(force);
    if (name === 'calendar') loadCalendar(force);
  }

  function updateNet() {
    const off = !navigator.onLine;
    document.querySelectorAll('[data-needs-net]').forEach((x) => { x.disabled = off; });
  }
  window.addEventListener('online', () => {
    updateNet();
    const active = document.querySelector('.tab.active');
    if (active) onTab(active.id.replace('tab-', ''), true);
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

  // При запуске одним запросом: прошлый, текущий и следующий месяц и задачи на сегодня.
  if (isConnected()) refresh(around(curMonth()), { tasks: true });

  window.JarvisPlanner = { onTab, showPrimary, addFromNote, invalidate: () => store.invalidate() };
  // Общие детали для экрана «Заметки» (notes.js).
  window.JarvisUi = { el, safe, shown, canEdit, resultCard, when };
})();
