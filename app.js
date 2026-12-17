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
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...body, key }),
    redirect: 'follow'
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Сервер ответил не JSON (код ' + res.status + ').'); }
  if (data.error === 'forbidden') throw new Error('Ключ доступа не принят. Проверьте его в «Настройках».');
  rememberName(data.assistantName);
  return data;
}

// ---------- Вкладки ----------

function showTab(name) {
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + name));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $('title').textContent = TITLES[name];
  if (name === 'chat') scrollDown();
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

/** Пузырь сообщения. Только textContent: текст никогда не вставляется как HTML. */
function bubble(cls, text, meta) {
  const div = document.createElement('div');
  div.className = 'msg ' + cls;
  const t = document.createElement('span');
  t.className = 'text';
  t.textContent = text;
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
    b.className = 'badge ' + (meta.status === 'готово' ? 'ok' : meta.status === 'в работе' ? 'work' : 'bad');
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
    bubble(m.role === 'assistant' ? 'bot' : 'me', JarvisPrivacy.restore(m.text, personal),
      { text: [time, m.model].filter(Boolean).join(' · ') });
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
    bot.querySelector('.text').textContent = JarvisPrivacy.restore(reply, getPersonal());
    const parts = [];
    if (r.model) parts.push(r.model);
    parts.push(fmtSec(ms));
    if (r.remainingRequests !== null && r.remainingRequests !== undefined) parts.push('осталось ' + r.remainingRequests + ' запросов сегодня');
    if (r.duplicate) parts.push('повтор, второй раз не выполнялось');
    const fallback = (r.attempts || []).filter((a) => !a.ok).map((a) => a.model);
    if (fallback.length && r.ok) parts.push('не ответили: ' + fallback.join(', '));
    setMeta(bot, { status: r.status || (r.ok ? 'готово' : 'не получилось'), text: parts.join(' · ') });
    localStorage.setItem(LS.history, JSON.stringify(cachedHistory().concat(
      { time: nowStamp(), role: 'user', text: body.text },
      { time: nowStamp(), role: 'assistant', text: reply, model: r.model || '' }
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
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadHistory(); });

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

$('status').onclick = async () => {
  const out = $('status-out');
  out.textContent = 'Загружаю…';
  try {
    const r = await api({ action: 'status' });
    if (!r.ok) throw new Error(r.error || 'ошибка');
    out.textContent = '';
    const order = document.createElement('p');
    order.className = 'hint';
    order.textContent = 'Простое: ' + r.routes.simple.join(' → ') + '\nСложное: ' + r.routes.complex.join(' → ');
    order.style.whiteSpace = 'pre-wrap';
    out.appendChild(order);
    const table = document.createElement('table');
    const head = table.insertRow();
    ['Модель', 'Состояние', 'Сегодня', 'Осталось'].forEach((h) => {
      const th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    });
    r.models.forEach((m) => {
      const row = table.insertRow();
      const state = !m.enabled ? 'выключена' : !m.hasKey ? 'нет ключа' : m.cooling ? 'пауза' : 'работает';
      const today = m.requests + (m.requestsPerDay ? ' из ' + m.requestsPerDay : '') + ' запр.' +
        (m.tokens ? ', ' + m.tokens + ' ток.' : '') + (m.errors ? ', ошибок ' + m.errors : '');
      [m.id + '\n' + m.label, state, today, m.remainingRequests === null ? '—' : String(m.remainingRequests)].forEach((v) => {
        const td = row.insertCell();
        td.textContent = v;
        td.style.whiteSpace = 'pre-wrap';
      });
    });
    out.appendChild(table);
    const d = document.createElement('p');
    d.className = 'hint';
    d.textContent = 'Расход за ' + r.date + ' (по дню в Вене).';
    out.appendChild(d);
  } catch (err) {
    out.textContent = err.message;
  }
};

// ---------- Старт ----------

applyName(localStorage.getItem(LS.name));
renderHistory(cachedHistory());
updateNet();
if (!isConnected()) showTab('settings');
loadHistory();
