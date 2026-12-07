importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js');

const params = new URL(self.location.href).searchParams;
try {
  const config = JSON.parse(params.get('config') || '{}');
  firebase.initializeApp(config);
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage((payload) => {
    const title = payload.notification?.title || 'Talkgo 알림';
    self.registration.showNotification(title, {
      body: payload.notification?.body || '새 알림이 도착했습니다.',
      icon: '/favicon.svg',
      data: { url: payload.fcmOptions?.link || '/' },
    });
  });
} catch {
  // Missing Firebase config is handled by the foreground subscription flow.
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => client.url.startsWith(self.location.origin));
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  }));
});
