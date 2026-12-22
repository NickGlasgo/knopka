"use strict";
// При любой правке файлов страницы поднять VERSION здесь и в app.js: иначе телефоны останутся на старой копии.
const VERSION = "2";
const CACHE = "knopka-" + VERSION;
const FILES = ["./", "app.js", "style.css", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  // Хранилище общее для всех страниц nickglasgo.github.io, поэтому удаляем только свои копии.
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("knopka-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.href.startsWith(self.registration.scope)) return;
  const what = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(
    caches.open(CACHE)
      .then(c => c.match(what, { ignoreSearch: true }))
      .then(hit => hit || fetch(e.request))
  );
});
