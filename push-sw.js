/* Уведомления листа ОРИТ (подключается к service worker через importScripts). Без звука-сирены: обычное уведомление. */
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { body: event.data ? event.data.text() : '' }; }
  const base = self.registration.scope;
  const q = new URLSearchParams();
  if (d.dayId) { q.set('pushDay', d.dayId); if (d.slot != null) q.set('slot', String(d.slot)); if (d.row) q.set('row', d.row); }
  const url = d.dayId ? base + '?' + q.toString() : base;
  event.waitUntil(self.registration.showNotification(d.title || 'Лист ОРИТ', {
    body: d.body || '',
    tag: d.tag || 'icu',
    renotify: false,
    icon: base + 'icon-192.png',
    badge: base + 'icon-192.png',
    data: { url, dayId: d.dayId || null, slot: d.slot ?? null, row: d.row || null },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || self.registration.scope;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
        await c.focus();
        c.postMessage({ type: 'icu-push-open', dayId: data.dayId, slot: data.slot, row: data.row });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
