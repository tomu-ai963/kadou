'use strict';

// 稼働表の Service Worker: 通信がないときもページを開けるよう、画面一式を端末に控えておく。
// 方針はネットワーク優先（つながるときは常に最新を取り、控えを更新する。つながらないときだけ控えを使う）。
// 記録そのものは localStorage にあり、ここでは扱わない。
// 控えるファイルを増減したら CACHE の番号を上げる（古い控えは activate で消す）。
const CACHE = 'kadou-v1';
const SHELL = [
  '/',
  '/app.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 同じオリジンだけ扱う（Google Fonts などはブラウザに任せる）
  if (url.origin !== self.location.origin) return;

  // ページの表示は、どの URL でも控えの「/」に寄せる（オフライン時の受け皿）
  const isPage = req.mode === 'navigate';
  const key = isPage ? '/' : url.pathname;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      // リダイレクトを経た応答はページの表示に使えないので控えない
      if (res.ok && !res.redirected && (!isPage || url.pathname === '/')) {
        cache.put(key, res.clone());
      }
      return res;
    } catch (err) {
      const hit = await cache.match(key);
      if (hit) return hit;
      throw err;
    }
  })());
});
