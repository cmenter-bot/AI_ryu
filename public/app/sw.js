// 앱 화면 파일만 캐시 (점검 데이터와 사진은 항상 서버에서 받음)
const CACHE = 'maru-app-v5';
const SHELL = ['/app/', '/app/app.js', '/app/offline.js', '/app/camera.js', '/app/app.css', '/shared/common.js', '/shared/base.css', '/app/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  // 네트워크 우선, 끊기면 캐시
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
