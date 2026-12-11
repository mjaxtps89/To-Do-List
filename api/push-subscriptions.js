import {
  configureWebPush,
  getAdminClient,
  getDeviceId,
  isSupportedPushEndpoint,
  isTimeZone,
  parseBody,
} from '../server/push.js'

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    configureWebPush()
    const { deviceId: suppliedDeviceId, subscription, timeZone, oldEndpoint } = parseBody(request)
    const serializedSubscription = JSON.stringify(subscription)
    if (
      serializedSubscription.length > 8000
      || !subscription?.keys?.p256dh
      || !subscription?.keys?.auth
      || !isSupportedPushEndpoint(subscription.endpoint)
    ) {
      return response.status(400).json({ error: 'Invalid push subscription.' })
    }

    const supabase = getAdminClient()

    // A service worker can refresh a subscription without access to the page's
    // device id, so recover it from the subscription's previous endpoint.
    let deviceId = suppliedDeviceId
    if (!getDeviceId(deviceId) && typeof oldEndpoint === 'string' && oldEndpoint) {
      const { data: existing, error: lookupError } = await supabase
        .from('push_subscriptions')
        .select('device_id')
        .eq('endpoint', oldEndpoint)
        .maybeSingle()
      if (lookupError) throw lookupError
      if (existing) deviceId = existing.device_id
    }

    if (!getDeviceId(deviceId)) {
      return response.status(400).json({ error: 'Invalid push subscription.' })
    }

    const record = {
      device_id: deviceId,
      endpoint: subscription.endpoint,
      subscription,
      updated_at: new Date().toISOString(),
    }
    if (isTimeZone(timeZone)) record.device_timezone = timeZone

    const { error } = await supabase.from('push_subscriptions').upsert(record, { onConflict: 'endpoint' })

    if (error) {
      console.error('Could not save push subscription:', error)
      return response.status(500).json({ error: 'Could not save this device subscription.' })
    }

    if (typeof oldEndpoint === 'string' && oldEndpoint && oldEndpoint !== subscription.endpoint) {
      const { error: deleteError } = await supabase
        .from('push_subscriptions')
        .delete()
        .eq('endpoint', oldEndpoint)
      if (deleteError) console.error('Could not remove replaced push subscription:', deleteError)
    }

    return response.status(201).json({ registered: true })
  } catch (error) {
    console.error('Could not register push subscription:', error)
    return response.status(503).json({ error: 'Push subscription service is not configured.' })
  }
}
