// Нужен, чтобы приложение открывалось сразу и без интернета.
// Файлы приложения берутся из сохранённой копии мгновенно, свежая версия скачивается в фоне
// и действует со следующего открытия. Без сети работает сохранённая копия.
// Запросы к Apps Script (другой адрес, POST) не трогает и не сохраняет.
'use strict';

const CACHE = 'jarvis-shell-v3';
const SHELL = ['./', 'index.html', 'app.css', 'privacy.js', 'dates.js', 'app.js', 'plans-store.js', 'planner.js', 'notes.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const fresh = fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  });
  e.waitUntil(fresh.catch(() => null));
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fresh)
      .catch(() => caches.match('index.html'))
      .then((res) => res || caches.match('index.html'))
  );
});
