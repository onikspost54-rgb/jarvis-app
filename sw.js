// Нужен, чтобы приложение открывалось без интернета и показывало сохранённые планы.
// Сначала сеть (обновления приходят сразу), без сети сохранённая копия.
// Запросы к Apps Script (другой адрес, POST) не трогает и не сохраняет.
'use strict';

const CACHE = 'jarvis-shell-v2';
const SHELL = ['./', 'index.html', 'app.css', 'privacy.js', 'dates.js', 'app.js', 'planner.js', 'notes.js'];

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
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html')))
  );
});
