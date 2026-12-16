const CACHE = "atmos-v7";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
));

// Network first, last good copy when offline. The ?t= on data files is dropped so each keeps one copy, not one per hour.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const key = url.origin + url.pathname;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }) // revalidate, so code and data from different deploys never mix
      .then(async (res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)));
        }
        return res.ok ? res : (await caches.match(key)) ?? res;
      })
      .catch(() => caches.match(key).then((hit) => hit ?? Response.error())),
  );
});
