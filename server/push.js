import process from 'node:process'
import { createClient } from '@supabase/supabase-js'
import { setVapidDetails } from 'web-push'

export function getAdminClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) throw new Error('Supabase server credentials are not configured.')

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

export function configureWebPush() {
  const publicKey = process.env.VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT
  if (!publicKey || !privateKey || !subject) {
    throw new Error('Web Push VAPID environment variables are not configured.')
  }

  setVapidDetails(subject, publicKey, privateKey)
  return publicKey
}

export function parseBody(request) {
  if (typeof request.body === 'string') return JSON.parse(request.body)
  return request.body || {}
}

export function getDeviceId(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

export function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export function isSupportedPushEndpoint(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return false
    return url.hostname === 'fcm.googleapis.com'
      || url.hostname.endsWith('.push.services.mozilla.com')
      || url.hostname.endsWith('.notify.windows.com')
      || url.hostname.endsWith('.push.apple.com')
  } catch {
    return false
  }
}
