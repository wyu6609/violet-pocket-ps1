// The packager replaces CONFIG with the fingerprint of the complete Pages build.
const build = CONFIG;
const scope = self.registration.scope;
const prefix = "violet-pocket-ps1-shell:" + scope + ":";
const cacheName = prefix + build.version;
const assets = new Map(build.paths.map(path => {
  const url = new URL(path, scope);
  return [url.pathname, url.href];
}));
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets.values()].map(url => new Request(url, {cache:"reload"})));
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = url.pathname === new URL(scope).pathname ? new URL("index.html", scope).pathname : url.pathname;
  const asset = assets.get(path);
  if (asset) event.respondWith((async () =>
    (await (await caches.open(cacheName)).match(asset)) || fetch(request))());
});
self.addEventListener("message", event => {
  if (event.data !== "offline-status" || !event.ports[0]) return;
  event.waitUntil((async () => {
    const keys = await (await caches.open(cacheName)).keys();
    const stored = new Set(keys.map(key => key.url));
    event.ports[0].postMessage({complete:[...assets.values()].every(url => stored.has(url)), disc:build.disc});
  })());
});
