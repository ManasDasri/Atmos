const CACHE = "atmos-v8";

const SHELL = ["./", "style.css", "app.js", "aqi.js", "blend.js", "card.js", "day.js", "dither.js", "far.js", "map.js", "orb.js", "search.js", "tell.js",
  "fonts/sans.woff2", "fonts/serif.woff2", "india.json", "icons/mark.webp", "data/now.json", "data/skill.json"];

// The first visit loads before this worker is in charge, so fetch the app again to make it open offline straight away.
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
});
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
));

// Network first, last good copy when offline. Keys drop any ?query, so each file keeps one copy.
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
