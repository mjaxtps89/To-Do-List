import { sendNotification } from 'web-push'
import { configureWebPush, getAdminClient, getDeviceId, parseBody } from '../server/push.js'

const lastSentByDevice = new Map()
const MIN_INTERVAL_MS = 10_000

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }

  try {
    configureWebPush()
    const { deviceId } = parseBody(request)
    if (!getDeviceId(deviceId)) {
      return response.status(400).json({ error: 'Invalid device id.' })
    }

    const lastSent = lastSentByDevice.get(deviceId) || 0
    if (Date.now() - lastSent < MIN_INTERVAL_MS) {
      return response.status(429).json({ error: 'Please wait a few seconds between test notifications.' })
    }
    lastSentByDevice.set(deviceId, Date.now())

    const supabase = getAdminClient()
    const { data: subscriptions, error: subscriptionError } = await supabase
      .from('push_subscriptions')
      .select('endpoint, subscription')
      .eq('device_id', deviceId)
      .limit(20)
    if (subscriptionError) throw subscriptionError

    if (!subscriptions.length) {
      return response.status(404).json({
        error: 'This phone is not registered yet. Allow notifications, then save an alarm on this phone first.',
      })
    }

    let sent = 0
    for (const item of subscriptions) {
      try {
        await sendNotification(item.subscription, JSON.stringify({
          title: 'Test notification',
          body: 'If you can see this with the app closed or the screen locked, background reminders are working.',
          tag: 'daylist-test-notification',
          url: '/',
        }), { TTL: 300, urgency: 'high' })
        sent += 1
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          const { error: deleteError } = await supabase
            .from('push_subscriptions')
            .delete()
            .eq('endpoint', item.endpoint)
          if (deleteError) console.error('Could not remove expired push subscription:', deleteError)
        } else {
          console.error('Could not send test notification:', error)
        }
      }
    }

    if (!sent) {
      return response.status(502).json({ error: 'Could not deliver the test notification. Check the push setup.' })
    }

    return response.status(200).json({ sent })
  } catch (error) {
    console.error('Could not send test notification:', error)
    return response.status(503).json({ error: 'Push notifications are not configured on the server.' })
  }
}
