self.addEventListener('push', (e) => {
  const { body, link } = e.data ? e.data.json() : { body: 'Something needs you.', link: '/inbox' }
  e.waitUntil(self.registration.showNotification('Baton', { body, icon: '/icon.svg', data: link }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(self.clients.openWindow(e.notification.data || '/inbox'))
})
