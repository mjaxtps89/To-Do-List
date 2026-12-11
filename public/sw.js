const CACHE_NAME = 'stellas-todo-v9'
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/app-icon-192.png',
  '/app-icon-512.png',
  '/apple-touch-icon.png',
  '/favicon-16.png',
  '/favicon-32.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((cacheName) => (
            (cacheName.startsWith('daylist-') || cacheName.startsWith('stellas-todo-'))
            && cacheName !== CACHE_NAME
          ))
          .map((cacheName) => caches.delete(cacheName)),
      ))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put('/', copy))
          return response
        })
        .catch(async () => (await caches.match('/')) || Response.error()),
    )
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
          }
          return response
        })
      }),
    )
  }
})

self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data?.json() || {}
  } catch {
    payload = {
      title: 'Task reminder',
      body: event.data?.text() || 'You have a task reminder.',
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Task reminder', {
      body: payload.body || 'You have a task reminder.',
      icon: '/app-icon-192.png',
      badge: '/app-icon-192.png',
      tag: payload.tag || 'task-reminder',
      renotify: true,
      requireInteraction: true,
      vibrate: [250, 100, 250],
      timestamp: Date.now(),
      data: { url: payload.url || '/' },
      actions: [
        { action: 'open', title: 'Open' },
        { action: 'dismiss', title: 'Dismiss' },
      ],
    }),
  )
})

function decodeBase64Url(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const base64 = (value + padding).replaceAll('-', '+').replaceAll('_', '/')
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
}

// Keep background reminders working when the browser rotates the push
// subscription (for example after clearing site data or an OS update).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const oldEndpoint = event.oldSubscription?.endpoint
      let subscription = event.newSubscription
      if (!subscription) {
        const configResponse = await fetch('/api/push-config')
        if (!configResponse.ok) return
        const { publicKey } = await configResponse.json()
        if (!publicKey) return
        subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeBase64Url(publicKey),
        })
      }

      await fetch('/api/push-subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription,
          oldEndpoint,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      })
    } catch (error) {
      console.error('Could not refresh the push subscription:', error)
    }
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  if (event.action === 'dismiss') return

  event.waitUntil((async () => {
    const url = new URL(event.notification.data?.url || '/', self.location.origin)
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin)
    if (existing) {
      await existing.focus()
      if ('navigate' in existing) await existing.navigate(url.href)
      return
    }
    await self.clients.openWindow(url.href)
  })())
})
