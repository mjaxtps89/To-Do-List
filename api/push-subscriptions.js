import {
  configureWebPush,
  getAdminClient,
  getDeviceId,
  isSupportedPushEndpoint,
  parseBody,
} from '../server/push.js'

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    configureWebPush()
    const { deviceId, subscription } = parseBody(request)
    const serializedSubscription = JSON.stringify(subscription)
    if (
      !getDeviceId(deviceId)
      || serializedSubscription.length > 8000
      || !subscription?.keys?.p256dh
      || !subscription?.keys?.auth
      || !isSupportedPushEndpoint(subscription.endpoint)
    ) {
      return response.status(400).json({ error: 'Invalid push subscription.' })
    }

    const supabase = getAdminClient()
    const { error } = await supabase.from('push_subscriptions').upsert({
      device_id: deviceId,
      endpoint: subscription.endpoint,
      subscription,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'endpoint' })

    if (error) {
      console.error('Could not save push subscription:', error)
      return response.status(500).json({ error: 'Could not save this device subscription.' })
    }

    return response.status(201).json({ registered: true })
  } catch (error) {
    console.error('Could not register push subscription:', error)
    return response.status(503).json({ error: 'Push subscription service is not configured.' })
  }
}
