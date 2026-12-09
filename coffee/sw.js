/* Coffee Journal service worker: keeps the app working offline.
   It caches only this site's own files. It never sends your brews anywhere: they live in IndexedDB.
   Bump VERSION whenever any file in PRECACHE changes, so phones pick up the new copy. */
const VERSION = "coffee-v2";
const PRECACHE = [
  "./",
  "index.html",
  "app.css",
  "app.js",
  "manifest.webmanifest",
  "icon.svg",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "apple-touch-icon.png",
  "privacy.html",
  "../assets/site.css",
  "../assets/favicon.svg",
  "../assets/apple-touch-icon.png",
  "../assets/fonts/SpaceGrotesk-Variable.woff2",
  "../assets/fonts/JetBrainsMono-Variable.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("coffee-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // The app is one page; links inside it only change the #hash.
    event.respondWith(
      caches.match(req, { ignoreSearch: true })
        .then((hit) => hit || fetch(req))
        .catch(() => caches.match("index.html"))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req))
  );
});
