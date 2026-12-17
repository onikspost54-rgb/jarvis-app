// Нужен, чтобы приложение открывалось сразу и без интернета.
// Файлы приложения берутся из сохранённой копии мгновенно; в фоне каждый файл сверяется с сайтом
// (cache: 'no-cache': мимо 10-минутного кеша браузера у GitHub Pages, с проверкой по ETag).
// Если файл изменился, копия обновляется и приложение показывает «Есть новая версия» с кнопкой «Обновить».
// Без сети работает сохранённая копия. Запросы к Apps Script (другой адрес, POST) не трогает и не сохраняет.
'use strict';

const CACHE = 'jarvis-shell-v5';
const SHELL = ['./', 'index.html', 'app.css', 'privacy.js', 'dates.js', 'app.js', 'plans-store.js', 'planner.js', 'notes-store.js', 'notes.js'];

self.addEventListener('install', (e) => {
  // cache: 'reload': при установке брать файлы с сайта, а не из кеша браузера (иначе можно сохранить старые).
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** Тот же файл? По ETag или времени изменения; если сайт их не дал, по содержимому. */
async function same(a, b) {
  const tag = (r) => r.headers.get('etag') || r.headers.get('last-modified');
  if (tag(a) && tag(b)) return tag(a) === tag(b);
  const [x, y] = await Promise.all([a.clone().text(), b.clone().text()]);
  return x === y;
}

async function notifyUpdate() {
  const list = await self.clients.matchAll({ type: 'window' });
  list.forEach((c) => c.postMessage({ type: 'jarvis-update' }));
}

/** Скачать файл с сайта мимо кеша браузера; если он не такой, как сохранённый, обновить копию. true: изменился. */
async function revalidate(url, cachedRes) {
  // По адресу, а не по исходному запросу: запрос открытия страницы (navigate) так пересобрать нельзя.
  const res = await fetch(url, { cache: 'no-cache', credentials: 'same-origin' });
  if (!res.ok) return { res, changed: false };
  const changed = !!cachedRes && !(await same(cachedRes, res));
  const c = await caches.open(CACHE);
  await c.put(url, res.clone());
  return { res, changed };
}

// Приложение при открытии и при возвращении просит сверить все свои файлы с сайтом:
// браузер может взять файл из своей памяти, не спросив этот service worker.
self.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'jarvis-check') return;
  e.waitUntil(Promise.all(SHELL.map(async (u) => {
    const url = new URL(u, self.registration.scope).href;
    try { return (await revalidate(url, await caches.match(url, { ignoreSearch: true }))).changed; } catch (err) { return false; }
  })).then((list) => { if (list.some(Boolean)) notifyUpdate(); }));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const url = req.url.split('#')[0].split('?')[0];
  const cached = caches.match(req, { ignoreSearch: true });
  const fresh = cached.then((old) => revalidate(url, old)).then((r) => {
    if (r.changed) notifyUpdate();
    return r.res;
  });
  e.waitUntil(fresh.catch(() => null));
  e.respondWith(
    cached.then((hit) => hit || fresh)
      .catch(() => caches.match('index.html'))
      .then((res) => res || caches.match('index.html'))
  );
});
