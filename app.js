// Джарвис: приложение. Без сборщика, без ключей и личных данных в коде.
// Текст чата уходит на сервер только через JarvisPrivacy.buildChatBody (см. tests/privacy.test.js).
'use strict';

const $ = (id) => document.getElementById(id);
const LS = {
  url: 'jarvis.url',
  key: 'jarvis.key',
  personal: 'jarvis.personal',
  history: 'jarvis.history',
  historyAt: 'jarvis.historyAt',
  name: 'jarvis.name'
};

// ---------- Имя ассистента ----------
// Задаётся в одном месте: Таблица, лист «Настройки», строка assistant_name.
// Сервер присылает его с каждым ответом, устройство запоминает. «Inta» в index.html
// показывается только при самом первом открытии, до первой связи с сервером.

function applyName(name) {
  if (!name) return;
  document.title = name;
  $('brand').textContent = name;
  $('input').placeholder = 'Сообщение для ' + name + '…';
  document.querySelectorAll('meta[name="application-name"], meta[name="apple-mobile-web-app-title"]')
    .forEach((m) => m.setAttribute('content', name));
}

function rememberName(name) {
  if (typeof name !== 'string' || !name.trim()) return;
  const n = name.trim().slice(0, 40);
  if (localStorage.getItem(LS.name) !== n) localStorage.setItem(LS.name, n);
  applyName(n);
}
const TITLES = { chat: 'Чат', today: 'Сегодня', calendar: 'Календарь', notes: 'Заметки', settings: 'Настройки' };

let sending = false;

// ---------- Хранилище устройства ----------

function getPersonal() {
  try { return JSON.parse(localStorage.getItem(LS.personal) || '{}'); } catch { return {}; }
}
function isConnected() {
  return !!(localStorage.getItem(LS.url) && localStorage.getItem(LS.key));
}

// ---------- Связь с сервером ----------

async function api(body) {
  const url = localStorage.getItem(LS.url);
  const key = localStorage.getItem(LS.key);
  if (!url || !key) throw new Error('Сначала подключитесь во вкладке «Настройки».');
  // text/plain: браузер не делает preflight, Apps Script его не поддерживает. Ключ в теле, не в адресе.
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, key }),
      redirect: 'follow'
    });
  } catch {
    // Браузер пишет «Failed to fetch»: по-русски и понятно.
    throw new Error(navigator.onLine ? 'нет связи с сервером' : 'нет интернета');
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Сервер ответил не JSON (код ' + res.status + ').'); }
  if (data.error === 'forbidden') throw new Error('Ключ доступа не принят. Проверьте его в «Настройках».');
  rememberName(data.assistantName);
  // Чат, заметки, «Отменить» могли поменять планы: сохранённые на устройстве перезапросим при следующем открытии.
  if (!READ_ONLY.has(body.action) && window.JarvisPlanner) JarvisPlanner.invalidate();
  // То же для заметок: чат и «Отменить» могли их поменять.
  if (!READ_ONLY.has(body.action) && window.JarvisNotes) JarvisNotes.invalidate();
  return data;
}
const READ_ONLY = new Set(['ping', 'history', 'status', 'plans', 'notesList', 'notesTree', 'foldersAll', 'noteGet', 'noteSearch', 'agentCases', 'agentEval']);

// ---------- Вкладки ----------

function showTab(name) {
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + name));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $('title').textContent = TITLES[name];
  if (name === 'chat') scrollDown();
  if (name === 'settings' && isConnected()) loadModels();
  if (window.JarvisPlanner) JarvisPlanner.onTab(name);
  if (window.JarvisNotes) JarvisNotes.onTab(name);
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

// ---------- Чат: отображение ----------

function fmtSec(ms) {
  return (ms / 1000).toFixed(1).replace('.', ',') + ' с';
}

function scrollDown() {
  const m = $('messages');
  m.scrollTop = m.scrollHeight;
}

/**
 * Текст сообщения: только textContent, никогда как HTML. Ссылки http(s) становятся нажимаемыми
 * (элемент <a> с адресом из текста, открывается в новой вкладке).
 */
function fillText(span, text) {
  span.textContent = '';
  const s = String(text || '');
  const re = /https?:\/\/[^\s<>«»"']+[^\s<>«»"'.,;:!?)\]]/g;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) span.appendChild(document.createTextNode(s.slice(last, m.index)));
    span.appendChild(linkEl(m[0]));
    last = m.index + m[0].length;
  }
  if (last < s.length) span.appendChild(document.createTextNode(s.slice(last)));
}

/** Короткая подпись ссылки: сайт без «www.» и «↗», вместо длинного адреса. */
function linkLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') + ' ↗';
  } catch {
    return url;
  }
}

function linkEl(url, label) {
  const a = document.createElement('a');
  a.href = url;
  a.textContent = label || linkLabel(url);
  a.title = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

/** Пузырь сообщения. */
function bubble(cls, text, meta) {
  const div = document.createElement('div');
  div.className = 'msg ' + cls;
  const t = document.createElement('span');
  t.className = 'text';
  fillText(t, text);
  div.appendChild(t);
  const m = document.createElement('span');
  m.className = 'meta';
  div.appendChild(m);
  setMeta(div, meta);
  $('messages').appendChild(div);
  return div;
}

function setMeta(div, meta) {
  const m = div.querySelector('.meta');
  m.textContent = '';
  if (!meta) { m.hidden = true; return; }
  m.hidden = false;
  if (meta.status) {
    const b = document.createElement('span');
    b.className = 'badge ' + (meta.status === 'готово' ? 'ok' : meta.status === 'в работе' ? 'work' : meta.status === 'жду тебя' ? 'wait' : 'bad');
    b.textContent = meta.status;
    m.appendChild(b);
  }
  m.appendChild(document.createTextNode(meta.text || ''));
}

function renderHistory(list) {
  const box = $('messages');
  box.textContent = '';
  const personal = getPersonal();
  let lastDay = '';
  list.forEach((m) => {
    const day = String(m.time || '').slice(0, 10);
    if (day && day !== lastDay) {
      const sep = document.createElement('div');
      sep.className = 'day-sep';
      sep.textContent = day.split('-').reverse().join('.');
      box.appendChild(sep);
      lastDay = day;
    }
    const time = String(m.time || '').slice(11, 16);
    const div = bubble(m.role === 'assistant' ? 'bot' : 'me', JarvisPrivacy.restore(m.text, personal),
      { text: [time, m.model].filter(Boolean).join(' · ') });
    if (m.role === 'assistant' && m.actions && m.actions.length) addUndoButtons(div, m.actions.map((id) => ({ id })));
  });
  if (!list.length) bubble('local', 'Здесь пока пусто. Напишите что-нибудь, например: «смена в пятницу с 17 до 23, напомни за час».');
  scrollDown();
}

function cachedHistory() {
  try { return JSON.parse(localStorage.getItem(LS.history) || '[]'); } catch { return []; }
}

async function loadHistory() {
  if (!isConnected() || sending) return;
  try {
    const r = await api({ action: 'history' });
    if (!r.ok) return;
    localStorage.setItem(LS.history, JSON.stringify(r.messages));
    localStorage.setItem(LS.historyAt, new Date().toISOString());
    if (!sending) renderHistory(r.messages);
  } catch {
    /* без связи остаётся сохранённая история */
  }
  updateNet();
}

// ---------- Чат: отправка ----------

$('composer').onsubmit = (e) => {
  e.preventDefault();
  sendMessage();
};

$('input').addEventListener('keydown', (e) => {
  // На ПК Enter отправляет, Shift+Enter переносит строку. На телефоне Enter переносит строку.
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    sendMessage();
  }
});
$('input').addEventListener('input', autoGrow);
function autoGrow() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
  t.style.overflowY = t.scrollHeight > 160 ? 'auto' : 'hidden';
}

async function sendMessage() {
  const text = $('input').value.trim();
  if (!text || sending) return;
  if (!isConnected()) { showTab('settings'); return; }
  if (!navigator.onLine) {
    bubble('local', 'Нет интернета. Сообщение не отправлено, текст остался в поле ввода.');
    scrollDown();
    return;
  }

  const prep = JarvisPrivacy.buildChatBody(text, getPersonal(), crypto.randomUUID());
  if (!prep.ok) {
    // Ничего не отправлено. Текст остаётся в поле, чтобы его можно было исправить.
    bubble('local', prep.blocked.message);
    scrollDown();
    return;
  }

  $('input').value = '';
  autoGrow();
  const me = bubble('me', text, prep.replaced.length ? { text: 'заменено перед отправкой: ' + prep.replaced.join(', ') } : null);
  const bot = bubble('bot pending', 'В работе', { status: 'в работе' });
  scrollDown();
  await deliver(prep.body, me, bot);
}

/** Отправка с возможностью повторить тот же запрос (тот же номер: второй раз не выполнится). */
async function deliver(body, me, bot) {
  sending = true;
  $('send').disabled = true;
  const t0 = performance.now();
  try {
    const r = await api(body);
    const ms = performance.now() - t0;
    bot.classList.remove('pending');
    const reply = r.reply || r.error || r.message || 'Пустой ответ сервера.';
    fillText(bot.querySelector('.text'), JarvisPrivacy.restore(reply, getPersonal()));
    const parts = [];
    if (r.model) parts.push(r.model);
    parts.push(fmtSec(ms) + (r.serverMs ? ' (сервер ' + fmtSec(r.serverMs) + ')' : ''));
    if (r.remainingRequests !== null && r.remainingRequests !== undefined) parts.push('осталось ' + r.remainingRequests + ' запросов сегодня');
    if (r.duplicate) parts.push('повтор, второй раз не выполнялось');
    const fallback = (r.attempts || []).filter((a) => !a.ok).map((a) => a.model + ' (' + failReason(a.code) + ')');
    if (fallback.length && r.ok) parts.push('не ответили: ' + fallback.join(', '));
    setMeta(bot, { status: r.status || (r.ok ? 'готово' : 'не получилось'), text: parts.join(' · ') });
    if (r.offer && r.offer.options && r.offer.options.length) {
      // Варианты поручения: вопрос текстом, сами варианты карточками (текст с вариантами остаётся в истории).
      fillText(bot.querySelector('.text'), r.offer.question);
      addOffer(bot, r.offer);
    }
    if (r.prep) {
      fillText(bot.querySelector('.text'), 'Как записаться: ' + r.prep.name);
      addPrep(bot, r.prep);
    }
    if (r.confirms && r.confirms.length) addConfirmCards(bot, r.confirms);
    if (r.choices && r.choices.length && r.status === 'жду тебя') addChoices(bot, r.choices);
    if (r.actions && r.actions.length) addUndoButtons(bot, r.actions);
    if (r.events && r.events.length === 1) addReminderButtons(bot, r.events[0]);
    addNoteExtras(bot, r);
    // Ответ разговора можно сохранить заметкой. Уходит текст сервера (с метками), а не показанный с личными данными.
    if (r.kind === 'chat' && r.ok && r.reply) addSaveToNote(bot, r.reply);
    localStorage.setItem(LS.history, JSON.stringify(cachedHistory().concat(
      { time: nowStamp(), role: 'user', text: body.text },
      { time: nowStamp(), role: 'assistant', text: reply, model: r.model || '', actions: (r.actions || []).map((a) => a.id) }
    ).slice(-50)));
  } catch (err) {
    bot.classList.remove('pending');
    bot.querySelector('.text').textContent = 'Не получилось: ' + (navigator.onLine ? err.message : 'нет интернета') + '. Сообщение могло не дойти.';
    setMeta(bot, { status: 'не получилось', text: fmtSec(performance.now() - t0) });
    const retry = document.createElement('button');
    retry.className = 'retry secondary';
    retry.type = 'button';
    retry.textContent = 'Повторить';
    retry.onclick = () => {
      retry.remove();
      bot.classList.add('pending');
      bot.querySelector('.text').textContent = 'В работе';
      setMeta(bot, { status: 'в работе' });
      deliver(body, me, bot);
    };
    bot.appendChild(retry);
  } finally {
    sending = false;
    $('send').disabled = false;
    scrollDown();
  }
}

/** Почему модель не ответила, коротко. */
function failReason(code) {
  if (code === 429) return 'лимит, пауза';
  if (code === 503 || code === 502 || code === 500) return 'перегружена';
  if (code === 'format') return 'неверный ответ';
  if (code === 'timeout') return 'долго молчала';
  if (code === 401 || code === 403) return 'ключ не принят';
  if (code === 404) return 'модель не найдена';
  return 'ошибка ' + code;
}

// ---------- Поручения: варианты карточками и «как записаться» ----------

function sendChoice(text) {
  if (sending) return false;
  $('input').value = text;
  sendMessage();
  return true;
}

/** Варианты листаются вбок; у каждого оценка, отзывы, цена, адрес, ссылки и «Выбрать». */
function addOffer(div, offer) {
  div.classList.add('wide');
  const list = el('div', 'offer-list');
  const buttons = [];
  offer.options.forEach((o, i) => {
    const card = el('div', 'offer-card');
    card.appendChild(el('div', 'offer-num', (i + 1) + ' из ' + offer.options.length));
    card.appendChild(el('div', 'offer-name', o.name));
    if (o.rating) card.appendChild(el('div', 'offer-rating', '★ ' + o.rating));
    if (o.reviews) card.appendChild(el('div', 'offer-reviews', '«' + o.reviews + '»'));
    if (o.price) card.appendChild(el('div', 'offer-line', '💶 ' + o.price));
    if (o.address) card.appendChild(el('div', 'offer-line', '📍 ' + o.address));
    if (o.details) card.appendChild(el('div', 'offer-line', 'ℹ️ ' + o.details));
    if (o.phone) card.appendChild(el('div', 'offer-line', '📞 ' + o.phone));
    const links = el('div', 'offer-links');
    if (o.url) links.appendChild(linkEl(o.url, 'Сайт ↗'));
    if (o.booking_url) links.appendChild(linkEl(o.booking_url, 'Запись онлайн ↗'));
    if (!o.rating && !o.price) links.appendChild(el('span', 'hint', 'оценки и цены в найденном нет'));
    card.appendChild(links);
    const pick = smallButton('Выбрать', 'yes');
    pick.onclick = () => {
      if (sendChoice('Выбираю: ' + o.name)) buttons.forEach((b) => { b.disabled = true; });
    };
    buttons.push(pick);
    card.appendChild(pick);
    list.appendChild(card);
  });
  div.appendChild(list);
  if (offer.options.length > 1) div.appendChild(el('div', 'hint offer-hint', '← листай варианты →'));
}

/** Выбранный вариант: запись онлайн, звонок, маршрут, текст звонка и «Я записался». */
function addPrep(div, p) {
  const card = el('div', 'confirm prep');
  if (p.address) card.appendChild(el('div', 'offer-line', '📍 ' + p.address));
  const row = el('div', 'btn-row');
  const add = (label, url) => {
    const a = linkEl(url, label);
    a.className = 'btn-link';
    row.appendChild(a);
  };
  if (p.booking_url) add('📅 Записаться онлайн', p.booking_url);
  else if (p.url) add('🌐 Сайт', p.url);
  if (p.phone) add('📞 Позвонить', 'tel:' + p.phone.replace(/[^\d+]/g, ''));
  if (p.maps_url) add('🗺 Маршрут', p.maps_url);
  card.appendChild(row);
  if (p.call_text) {
    // Личные данные подставляет устройство: на сервер они не уходили.
    const text = JarvisPrivacy.restore(p.call_text, getPersonal());
    card.appendChild(el('div', 'hint', 'Текст звонка (по-немецки):'));
    card.appendChild(el('div', 'call-text', text));
    const copy = smallButton('📋 Скопировать текст');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = '✓ Скопировано';
      } catch {
        copy.textContent = 'Не скопировалось: выдели текст вручную';
      }
    };
    const r2 = el('div', 'btn-row');
    r2.appendChild(copy);
    card.appendChild(r2);
  }
  card.appendChild(el('div', 'hint', 'Записаться, пройти вход или капчу и оплатить можешь только ты. Потом нажми «Я записался» и допиши день и время.'));
  const done = smallButton('✅ Я записался', 'yes');
  done.onclick = () => {
    const input = $('input');
    input.value = 'Записался: ' + p.name + (p.address ? ', ' + p.address : '') + ', ';
    autoGrow();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const r3 = el('div', 'btn-row');
  r3.appendChild(done);
  card.appendChild(r3);
  div.appendChild(card);
}

// ---------- Карточки «Да / Нет» и кнопка «Отменить» ----------

function smallButton(text, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'retry ' + (cls || 'secondary');
  b.textContent = text;
  return b;
}

/** Ответ сервера на кнопку: новый пузырь со статусом. */
function showSideReply(r, t0) {
  const div = bubble('bot', JarvisPrivacy.restore(r.reply || r.error || 'Пустой ответ сервера.', getPersonal()),
    { status: r.status || (r.ok ? 'готово' : 'не получилось'), text: fmtSec(performance.now() - t0) });
  if (r.actions && r.actions.length) addUndoButtons(div, r.actions);
  scrollDown();
  return div;
}

/** Кнопки ответа под вопросом («Весь день», «Пропустить», варианты): нажатие отправляет текст кнопки. */
function addChoices(div, choices) {
  const row = document.createElement('div');
  row.className = 'btn-row';
  const buttons = choices.map((c) => {
    const b = smallButton(c, /^пропустить$/i.test(c) ? 'secondary' : 'yes');
    b.onclick = () => {
      if (sending) return;
      buttons.forEach((x) => { x.disabled = true; });
      $('input').value = c;
      sendMessage();
    };
    row.appendChild(b);
    return b;
  });
  div.appendChild(row);
}

/** Под созданным событием без напоминания: «Напомнить за 15 мин / за час / за день». */
function addReminderButtons(div, ev) {
  const row = document.createElement('div');
  row.className = 'btn-row';
  row.appendChild(el('span', 'hint', '⏰ Напомнить:'));
  const opts = [['за 15 мин', 15], ['за час', 60], ['за день', 1440]];
  const buttons = opts.map(([label, min]) => {
    const b = smallButton(label);
    const requestId = crypto.randomUUID(); // повтор после сбоя связи не выполнится второй раз
    b.onclick = async () => {
      buttons.forEach((x) => { x.disabled = true; });
      const t0 = performance.now();
      try {
        const r = await api({ action: 'eventReminder', requestId, id: ev.id, start: ev.start, minutes: min });
        showSideReply(r, t0);
        if (r.ok) { b.textContent = '✓ ' + label; return; }
      } catch (err) {
        bubble('local', 'Не получилось: ' + err.message);
      }
      buttons.forEach((x) => { x.disabled = false; });
    };
    row.appendChild(b);
    return b;
  });
  div.appendChild(row);
}

function addUndoButtons(div, actions) {
  const row = document.createElement('div');
  row.className = 'btn-row';
  actions.forEach((a, i) => {
    // Несколько действий: у каждой кнопки своя подпись (в истории подписей нет — номер, как в ответе «1) … 2) …»).
    const b = smallButton(actions.length > 1 ? (a.label ? 'Отменить: ' + a.label.split(',')[0] : 'Отменить ' + (i + 1)) : 'Отменить');
    b.onclick = async () => {
      b.disabled = true;
      const t0 = performance.now();
      try {
        const r = await api({ action: 'undo', actionId: a.id });
        showSideReply(r, t0);
        if (r.ok) { b.textContent = 'Отменено'; return; }
      } catch (err) {
        bubble('local', 'Отменить не получилось: ' + err.message);
      }
      b.disabled = false;
    };
    row.appendChild(b);
  });
  div.appendChild(row);
}

function addConfirmCards(div, confirms) {
  confirms.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'confirm';
    const q = document.createElement('div');
    q.textContent = c.text;
    card.appendChild(q);
    const row = document.createElement('div');
    row.className = 'btn-row';
    const yes = smallButton('Да', 'yes');
    const no = smallButton('Нет');
    const answer = async (val) => {
      yes.disabled = no.disabled = true;
      bubble('me', val ? 'Да' : 'Нет');
      const t0 = performance.now();
      try {
        const r = await api({ action: 'confirm', token: c.token, yes: val });
        showSideReply(r, t0);
        card.classList.add('answered');
        return;
      } catch (err) {
        bubble('local', 'Не получилось: ' + err.message);
      }
      yes.disabled = no.disabled = false;
    };
    yes.onclick = () => answer(true);
    no.onclick = () => answer(false);
    row.appendChild(yes);
    row.appendChild(no);
    card.appendChild(row);
    div.appendChild(card);
  });
}

// ---------- Заметки из чата: «Открыть», «Переместить», источники, «Сохранить в заметку» ----------

function openNoteButton(label, id) {
  const b = smallButton(label);
  b.onclick = () => { if (window.JarvisNotes) JarvisNotes.open(id); };
  return b;
}

/** Под ответом: у сохранённой заметки «Открыть» и «Переместить»; у найденных и у источников ответа — кнопки заметок. */
function addNoteExtras(div, r) {
  if (r.note && r.ok) {
    const row = document.createElement('div');
    row.className = 'btn-row';
    row.appendChild(openNoteButton('Открыть', r.note.id));
    if (r.moveTo && r.moveTo.length) {
      const mv = smallButton('Переместить');
      mv.onclick = () => {
        mv.hidden = true;
        div.appendChild(movePicker(r.note, r.moveTo));
        scrollDown();
      };
      row.appendChild(mv);
    }
    div.appendChild(row);
  }
  const list = (r.notes && r.notes.length ? r.notes : r.sources) || [];
  if (list.length) {
    const row = document.createElement('div');
    row.className = 'btn-row';
    list.forEach((n) => row.appendChild(openNoteButton('📝 ' + n.title, n.id)));
    div.appendChild(row);
  }
}

/** Выбор папки и «Перенести»: тот же noteMove, что на экране «Заметки», с «Отменить». */
function movePicker(note, targets) {
  const box = document.createElement('div');
  box.className = 'confirm';
  const q = document.createElement('div');
  q.textContent = 'Куда перенести «' + note.title + '»?';
  const sel = document.createElement('select');
  targets.forEach((t) => {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = t.path;
    sel.appendChild(o);
  });
  const row = document.createElement('div');
  row.className = 'btn-row';
  const go = smallButton('Перенести', 'yes');
  go.onclick = async () => {
    go.disabled = sel.disabled = true;
    const t0 = performance.now();
    try {
      const r = await api({ action: 'noteMove', requestId: crypto.randomUUID(), id: note.id, folderId: sel.value });
      showSideReply(r, t0);
      if (r.ok) { box.classList.add('answered'); return; }
    } catch (err) {
      bubble('local', 'Перенести не получилось: ' + err.message);
    }
    go.disabled = sel.disabled = false;
  };
  row.appendChild(go);
  box.appendChild(q);
  box.appendChild(sel);
  box.appendChild(row);
  return box;
}

function addSaveToNote(div, text) {
  const row = document.createElement('div');
  row.className = 'btn-row';
  const b = smallButton('Сохранить в заметку');
  const requestId = crypto.randomUUID(); // повтор после сбоя связи не создаст вторую заметку
  b.onclick = async () => {
    b.disabled = true;
    const t0 = performance.now();
    try {
      const r = await api({ action: 'noteRemember', requestId, text });
      addNoteExtras(showSideReply(r, t0), r);
      if (r.ok) { b.textContent = 'Сохранено'; return; }
    } catch (err) {
      bubble('local', 'Сохранить не получилось: ' + err.message);
    }
    b.disabled = false;
  };
  row.appendChild(b);
  div.appendChild(row);
}

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

// ---------- Без интернета ----------

function updateNet() {
  const off = !navigator.onLine;
  $('net').hidden = !off;
  $('net').textContent = off ? 'нет интернета' : '';
  $('send').disabled = off || sending;
  const at = localStorage.getItem(LS.historyAt);
  $('offline').hidden = !off;
  if (off) {
    $('offline').textContent = 'Нет интернета. ' + (at ? 'Показана история на ' + new Date(at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) + '. ' : '') + 'Отправка недоступна.';
  }
  $('connect-hint').hidden = isConnected();
}
window.addEventListener('online', () => { updateNet(); loadHistory(); });
window.addEventListener('offline', updateNet);
// Вернулись в приложение: подтянуть то, что написано с другого устройства.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  loadHistory();
  const active = document.querySelector('.tab.active');
  if (active && window.JarvisPlanner) JarvisPlanner.onTab(active.id.replace('tab-', ''), true);
  if (active && window.JarvisNotes) JarvisNotes.onTab(active.id.replace('tab-', ''), true);
});

// ---------- Настройки: подключение ----------

$('url').value = localStorage.getItem(LS.url) || '';
$('key').value = localStorage.getItem(LS.key) || '';

$('save-conn').onclick = () => {
  localStorage.setItem(LS.url, $('url').value.trim());
  localStorage.setItem(LS.key, $('key').value.trim());
  $('conn-result').className = 'hint ok';
  $('conn-result').textContent = 'Сохранено на этом устройстве.';
  updateNet();
  loadHistory();
};

$('ping').onclick = async () => {
  const out = $('conn-result');
  out.className = 'hint';
  out.textContent = 'Проверяю…';
  const t0 = performance.now();
  try {
    const r = await api({ action: 'ping' });
    out.className = r.ok ? 'hint ok' : 'hint bad';
    out.textContent = r.ok ? 'Связь есть. Время сервера ' + r.serverTime + ', ответ за ' + fmtSec(performance.now() - t0) + '.' : 'Ошибка: ' + (r.error || '');
  } catch (err) {
    out.className = 'hint bad';
    out.textContent = err.message;
  }
};

// ---------- Настройки: личные данные ----------

const PERSONAL_FIELDS = ['names', 'phones', 'emails', 'addresses', 'birthdates'];
(function fillPersonal() {
  const p = getPersonal();
  PERSONAL_FIELDS.forEach((f) => { $('p-' + f).value = p[f] || ''; });
})();

$('save-personal').onclick = () => {
  const p = {};
  PERSONAL_FIELDS.forEach((f) => { p[f] = $('p-' + f).value.trim(); });
  localStorage.setItem(LS.personal, JSON.stringify(p));
  $('personal-result').className = 'hint ok';
  $('personal-result').textContent = 'Сохранено только на этом устройстве. На другом устройстве введите отдельно.';
  probe();
};

function probe() {
  const text = $('probe').value;
  const out = $('probe-out');
  if (!text.trim()) { out.textContent = ''; return; }
  const r = JarvisPrivacy.buildChatBody(text, getPersonal(), 'probe-000000');
  out.textContent = r.ok ? r.body.text : 'НЕ ОТПРАВИТСЯ. ' + r.blocked.message;
}
$('probe').addEventListener('input', probe);

// ---------- Настройки: модели ----------
// Включение и порядок моделей записываются в Таблицу (лист «Модели» и «Настройки»).

let modelsState = null; // последний ответ сервера
let orderDraft = null; // порядок, который правят стрелками, до сохранения

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

async function loadModels() {
  const out = $('status-out');
  if (!modelsState) out.textContent = 'Загружаю…';
  try {
    const r = await api({ action: 'status' });
    if (!r.ok) throw new Error(r.error || 'ошибка');
    modelsState = r;
    orderDraft = { simple: r.routes.simple.slice(), complex: r.routes.complex.slice() };
    renderModels();
    fillEvalModels();
    if (window.JarvisPlanner) JarvisPlanner.showPrimary(r.readPrimary);
  } catch (err) {
    out.textContent = err.message;
  }
}
$('status').onclick = loadModels;

// ---------- Проверка мозга: набор типичных просьб ----------

function fillEvalModels() {
  const sel = $('eval-model');
  const keep = sel.value;
  sel.textContent = '';
  sel.appendChild(el('option', '', 'По цепочке (как в чате)')).value = '';
  modelsState.models.filter((m) => m.hasKey).forEach((m) => { sel.appendChild(el('option', '', m.label)).value = m.id; });
  sel.value = keep;
}

$('eval-run').onclick = async () => {
  const btn = $('eval-run');
  const out = $('eval-out');
  const model = $('eval-model').value;
  btn.disabled = true;
  out.textContent = 'Загружаю набор…';
  try {
    const list = await api({ action: 'agentCases' });
    if (!list.ok) throw new Error(list.error || 'ошибка');
    const total = list.cases.length;
    const box = el('div', 'eval-list');
    const head = el('p', 'hint', '');
    out.textContent = '';
    out.appendChild(head);
    out.appendChild(box);
    let good = 0;
    let done = 0;
    for (let from = 0; from < total; from += 5) {
      head.textContent = 'Проверяю ' + (from + 1) + '–' + Math.min(from + 5, total) + ' из ' + total + '…';
      const r = await api({ action: 'agentEval', from, count: 5, model });
      if (!r.ok) throw new Error(r.error || 'ошибка');
      r.results.forEach((x) => {
        done++;
        if (x.ok) good++;
        const row = el('div', 'eval-row ' + (x.ok ? 'ok' : 'bad'));
        row.appendChild(el('div', '', (x.ok ? '✅ ' : '❌ ') + x.text));
        row.appendChild(el('div', 'hint', '→ ' + (x.got || 'нет ответа') + (x.detail ? ': ' + x.detail : '') +
          (x.error ? ' (' + x.error + ')' : '') + ' · ' + (x.model || '') + ' · ' + fmtSec(x.ms) + (x.ok ? '' : ' · ждали: ' + x.expect.join(' или '))));
        box.appendChild(row);
      });
    }
    head.textContent = 'Верно ' + good + ' из ' + done + '.';
  } catch (err) {
    out.appendChild(el('p', 'hint', 'Не получилось: ' + err.message));
  }
  btn.disabled = false;
};

function modelState(m) {
  return !m.enabled ? 'выключена' : !m.hasKey ? 'нет ключа' : m.cooling ? 'пауза ~1 мин' : 'работает';
}

function renderModels() {
  const r = modelsState;
  const out = $('status-out');
  out.textContent = '';

  // Список моделей с переключателями.
  const list = el('div', 'models');
  r.models.forEach((m) => {
    const row = el('label', 'model-row' + (m.enabled ? '' : ' off'));
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = m.enabled;
    box.onchange = () => toggleModel(m.id, box.checked, box);
    row.appendChild(box);
    const info = el('span', 'model-info');
    info.appendChild(el('b', '', m.id));
    info.appendChild(el('span', 'model-sub', m.label));
    const today = 'сегодня ' + m.requests + (m.requestsPerDay ? ' из ' + m.requestsPerDay : '') + ' запр.' +
      (m.remainingRequests !== null ? ', осталось ' + m.remainingRequests : '') + (m.errors ? ', ошибок ' + m.errors : '');
    info.appendChild(el('span', 'model-sub', modelState(m) + ' · ' + today));
    row.appendChild(info);
    list.appendChild(row);
  });
  out.appendChild(list);

  // Порядок для простых и сложных просьб.
  [['simple', 'Порядок для простых просьб (записать, перенести, запомнить)'], ['complex', 'Порядок для сложных просьб (сравнить, спланировать, найти, написать)']].forEach(([route, title]) => {
    out.appendChild(el('h3', '', title));
    const ol = el('ol', 'order');
    orderDraft[route].forEach((id, i) => {
      const m = r.models.find((x) => x.id === id);
      const li = el('li', m && m.enabled && m.hasKey ? '' : 'off');
      li.appendChild(el('span', 'order-id', id + (m ? (m.enabled ? (m.hasKey ? '' : ' (нет ключа)') : ' (выключена)') : ' (нет в Таблице)')));
      const up = el('button', 'secondary arrow', '↑');
      up.type = 'button';
      up.disabled = i === 0;
      up.setAttribute('aria-label', 'Выше');
      up.onclick = () => moveModel(route, i, -1);
      const down = el('button', 'secondary arrow', '↓');
      down.type = 'button';
      down.disabled = i === orderDraft[route].length - 1;
      down.setAttribute('aria-label', 'Ниже');
      down.onclick = () => moveModel(route, i, 1);
      li.appendChild(up);
      li.appendChild(down);
      ol.appendChild(li);
    });
    out.appendChild(ol);
  });

  const changed = ['simple', 'complex'].some((k) => orderDraft[k].join() !== r.routes[k].join());
  const save = el('button', '', 'Сохранить порядок');
  save.type = 'button';
  save.disabled = !changed;
  save.onclick = saveOrder;
  out.appendChild(save);
  if (changed) {
    const reset = el('button', 'secondary', 'Отменить изменения порядка');
    reset.type = 'button';
    reset.onclick = () => { orderDraft = { simple: r.routes.simple.slice(), complex: r.routes.complex.slice() }; renderModels(); };
    out.appendChild(reset);
  }
  out.appendChild(el('p', 'hint', 'Расход за ' + r.date + ' (по дню в Вене). Изменения сразу записываются в Таблицу и действуют со следующего сообщения.'));
  const msg = el('p', 'hint');
  msg.id = 'models-msg';
  out.appendChild(msg);
}

function modelsMsg(text, ok) {
  const m = $('models-msg');
  if (m) { m.className = 'hint ' + (ok ? 'ok' : 'bad'); m.textContent = text; }
}

function moveModel(route, i, dir) {
  const a = orderDraft[route];
  const j = i + dir;
  if (j < 0 || j >= a.length) return;
  [a[i], a[j]] = [a[j], a[i]];
  renderModels();
}

async function toggleModel(id, enabled, box) {
  box.disabled = true;
  try {
    const r = await api({ action: 'setModels', enabled: { [id]: enabled } });
    if (!r.ok) throw new Error(r.error || 'ошибка');
    const draft = orderDraft;
    modelsState = r;
    orderDraft = draft; // несохранённый порядок не теряем
    renderModels();
    modelsMsg(id + (enabled ? ' включена.' : ' выключена.'), true);
  } catch (err) {
    box.checked = !enabled;
    box.disabled = false;
    modelsMsg('Не получилось: ' + err.message, false);
  }
}

async function saveOrder() {
  try {
    const r = await api({ action: 'setModels', routes: orderDraft });
    if (!r.ok) throw new Error(r.error || 'ошибка');
    modelsState = r;
    orderDraft = { simple: r.routes.simple.slice(), complex: r.routes.complex.slice() };
    renderModels();
    modelsMsg('Порядок сохранён.', true);
  } catch (err) {
    modelsMsg('Не получилось: ' + err.message, false);
  }
}

// ---------- Старт ----------

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => { /* без него работает, но не откроется без интернета */ });
  // Новая версия приложения скачана в фоне: предложить обновить. Сами не перезагружаем: можно потерять набранный текст.
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'jarvis-update') showUpdateBar(); });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showUpdateBar(); });
  // Сверить файлы приложения с сайтом: при открытии и при возвращении в приложение.
  const checkUpdate = () => { if (navigator.onLine && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'jarvis-check' }); };
  window.addEventListener('load', checkUpdate);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
}

function showUpdateBar() {
  if ($('update-bar')) return;
  const bar = el('div', 'update-bar');
  bar.id = 'update-bar';
  bar.appendChild(el('span', '', 'Есть новая версия приложения.'));
  const b = el('button', '', 'Обновить');
  b.type = 'button';
  b.onclick = () => location.reload();
  bar.appendChild(b);
  document.body.appendChild(bar);
}

applyName(localStorage.getItem(LS.name));
renderHistory(cachedHistory());
updateNet();
if (!isConnected()) showTab('settings');
loadHistory();
