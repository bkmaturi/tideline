/* Service worker: offline support + serves .ics files for calendar apps. */
importScripts('shared.js');

const CACHE = 'tideline-v7';
const ASSETS = [
  './', 'index.html', 'styles.css', 'app.js', 'shared.js', 'sync.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache so every new version stores fresh files
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function readState() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('tideline', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const q = r.result.transaction('kv').objectStore('kv').get('state');
      q.onsuccess = () => resolve(q.result || { tasks: [] });
      q.onerror = () => reject(q.error);
    };
  });
}

async function icsResponse(which) {
  const state = await readState();
  const today = Shared.ymd(new Date());
  const tasks = which === 'upcoming'
    ? state.tasks.filter((t) => t.due && t.due >= today && t.status !== 'done')
    : state.tasks.filter((t) => t.id === which);
  if (!tasks.length) return new Response('Task not found', { status: 404 });
  return new Response(Shared.buildIcs(tasks), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="tideline.ics"',
      'Cache-Control': 'no-store',
    },
  });
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put('index.html', res.clone());
    return res; // may be a redirect to the sign-in page, which the browser follows
  } catch {
    return (await cache.match('index.html')) || Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req, { ignoreSearch: true });
  const fresh = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  }).catch(() => cached);
  return cached || fresh;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const m = url.pathname.match(/\/cal\/([\w-]+)\.ics$/);
  if (m) { e.respondWith(icsResponse(m[1])); return; }
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req)); return; }
  e.respondWith(staleWhileRevalidate(req));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) =>
    cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
