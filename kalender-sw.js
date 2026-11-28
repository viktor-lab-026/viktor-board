// Service Worker für den Kalender – nur Push-Mitteilungen, kein Caching.
// Payload (JSON): { title, body, url, tag, event_id }.
// Bewusst ohne fetch-Handler: alle Anfragen gehen ganz normal ans Netz.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

const DEFAULT_URL = "./kalender.html";

self.addEventListener("push", event => {
  let data = {};
  if (event.data) {
    try { data = event.data.json() || {}; }
    catch (e) { data = { body: event.data.text() }; }
  }
  const title = (data.title && String(data.title)) || "Kalender";
  const options = {
    body: data.body ? String(data.body) : "",
    icon: "icon-512.png",
    badge: "apple-touch-icon.png",
    lang: "de",
    data: { url: data.url ? String(data.url) : DEFAULT_URL, event_id: data.event_id || null }
  };
  // gleicher tag = neue Mitteilung ersetzt die alte zum selben Termin
  if (data.tag) { options.tag = String(data.tag); options.renotify = true; }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || DEFAULT_URL;
  let target;
  try { target = new URL(raw, self.registration.scope); }
  catch (e) { target = new URL(DEFAULT_URL, self.registration.scope); }

  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Schon ein Kalender-Tab offen? Dann den nach vorne holen und neu laden lassen.
    for (const win of wins) {
      let u;
      try { u = new URL(win.url); } catch (e) { continue; }
      if (u.origin === target.origin && u.pathname.endsWith("/kalender.html")) {
        try { win.postMessage({ type: "kalender-refresh" }); } catch (e) {}
        if ("focus" in win) return win.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(target.href);
  })());
});
