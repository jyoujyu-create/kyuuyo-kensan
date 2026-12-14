// オフラインでも画面を開けるようにするための仕組み（Service Worker）
// アプリを更新したら VERSION を変えてください。
const VERSION = 'v17';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'js/app.js', 'js/calc.js', 'js/store.js', 'js/reader.js', 'js/importer.js', 'js/sheet.js', 'data/rates.js', 'data/tax-2026.js', 'data/tax-2027.js','data/kenpo-2026.js', 'vendor/xlsx.full.min.js', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// 自分のサイトのファイルだけ扱う（AIへの通信はキャッシュしない）
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  // cache: 'no-cache' … 毎回サーバーに新しい版がないか確かめる（古い画面が残らないように）
  // （画面のページそのものは、URLから作り直さないと設定できないため分けています）
  const fresh = e.request.mode === 'navigate' ? new Request(e.request.url, { cache: 'no-cache' }) : new Request(e.request, { cache: 'no-cache' });
  e.respondWith(fetch(fresh).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return res; }).catch(() => caches.match(e.request)));
});
