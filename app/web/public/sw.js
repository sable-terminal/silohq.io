// Silo's service worker (D309): Web Push, and nothing else. It caches nothing and answers no
// request: every page and call goes to the network as it would without it.
//
// A push carries a title, a count and a link within Silo, never a record value (D85). It is
// shown as one notification, replacing the last, and the app's badge set to the count; opening
// it focuses Silo where it is open (or opens it) at the link.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title !== '' ? data.title.slice(0, 100) : 'Silo';
  const body = typeof data.body === 'string' ? data.body.slice(0, 200) : '';
  const link = typeof data.link === 'string' && data.link.startsWith('/') && !data.link.startsWith('//') ? data.link : '/notifications/';
  const shown = self.registration.showNotification(title, {
    body, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', tag: 'silo', renotify: true, data: { link },
  });
  const badged = typeof data.badge === 'number' && 'setAppBadge' in self.navigator
    ? self.navigator.setAppBadge(Math.max(0, Math.floor(data.badge))).catch(() => undefined) : Promise.resolve();
  event.waitUntil(Promise.all([shown, badged]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.link ?? '/', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
    if (open !== undefined) {
      await open.focus();
      if ('navigate' in open) await open.navigate(url).catch(() => undefined);
      return;
    }
    await self.clients.openWindow(url);
  })());
});
