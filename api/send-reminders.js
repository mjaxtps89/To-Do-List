import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import process from 'node:process'
import { sendNotification } from 'web-push'
import { configureWebPush, getAdminClient } from '../server/push.js'

function isAuthorized(request) {
  const secret = process.env.PUSH_CRON_SECRET
  const authorization = request.headers.authorization || ''
  if (!secret || !authorization.startsWith('Bearer ')) return false

  const supplied = Buffer.from(authorization.slice(7))
  const expected = Buffer.from(secret)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function localMinute(timeZone, now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`
}

function formatAlarmTime(value) {
  const [hours, minutes] = value.slice(0, 5).split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return ''
  const suffix = hours >= 12 ? 'PM' : 'AM'
  const hour = hours % 12 || 12
  return `${hour}:${String(minutes).padStart(2, '0')} ${suffix}`
}

// How long the push service keeps an undelivered reminder. A longer window
// means a phone that was offline or powered off still gets the alarm when it
// reconnects, at the cost of receiving it late.
function getTtlSeconds() {
  const configured = Number(process.env.PUSH_TTL_SECONDS)
  if (Number.isFinite(configured) && configured > 0) return Math.floor(configured)
  return 6 * 60 * 60
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Method not allowed.' })
  }
  if (!isAuthorized(request)) return response.status(401).json({ error: 'Unauthorized.' })

  try {
    configureWebPush()
    const supabase = getAdminClient()
    const { data: tasks, error: taskError } = await supabase
      .from('tasks')
      .select('id, title, due_date, due_time, due_timezone, reminder_device_id')
      .eq('alarm_enabled', true)
      .eq('completed', false)
      .is('reminder_sent_at', null)
      .not('due_date', 'is', null)
      .not('due_time', 'is', null)
      .not('due_timezone', 'is', null)
      .not('reminder_device_id', 'is', null)
      .limit(1000)

    if (taskError) throw taskError
    if (!tasks.length) return response.status(200).json({ sent: 0 })

    const deviceIds = [...new Set(tasks.map((task) => task.reminder_device_id))]
    const { data: subscriptions, error: subscriptionError } = await supabase
      .from('push_subscriptions')
      .select('device_id, endpoint, subscription, device_timezone')
      .in('device_id', deviceIds)
      .limit(1000)
    if (subscriptionError) throw subscriptionError

    const subscriptionsByDevice = new Map()
    for (const subscription of subscriptions) {
      const current = subscriptionsByDevice.get(subscription.device_id) || []
      current.push(subscription)
      subscriptionsByDevice.set(subscription.device_id, current)
    }

    const now = new Date()
    const ttl = getTtlSeconds()
    let sent = 0
    const failures = []
    for (const task of tasks) {
      const taskSubscriptions = subscriptionsByDevice.get(task.reminder_device_id) || []
      const alarmTime = formatAlarmTime(task.due_time)
      let delivered = 0
      for (const item of taskSubscriptions) {
        const timeZone = item.device_timezone || task.due_timezone
        let isDue = false
        try {
          isDue = `${task.due_date}T${task.due_time.slice(0, 5)}` <= localMinute(timeZone, now)
        } catch (error) {
          console.error(`Invalid reminder timezone for task ${task.id}:`, error)
          continue
        }
        if (!isDue) continue

        try {
          await sendNotification(item.subscription, JSON.stringify({
            title: 'Task reminder',
            body: alarmTime ? `${task.title} · alarm set for ${alarmTime}` : task.title,
            tag: `task-reminder-${task.id}`,
            url: `/#task-${task.id}`,
          }), { TTL: ttl, urgency: 'high' })
          delivered += 1
        } catch (error) {
          if (error.statusCode === 404 || error.statusCode === 410) {
            const { error: deleteError } = await supabase
              .from('push_subscriptions')
              .delete()
              .eq('endpoint', item.endpoint)
            if (deleteError) console.error('Could not remove expired push subscription:', deleteError)
          } else {
            console.error(`Could not send reminder for task ${task.id}:`, error)
          }
          failures.push(task.id)
        }
      }

      if (delivered) {
        const { error: updateError } = await supabase
          .from('tasks')
          .update({ reminder_sent_at: new Date().toISOString() })
          .eq('id', task.id)
          .is('reminder_sent_at', null)
        if (updateError) {
          console.error(`Could not mark reminder sent for task ${task.id}:`, updateError)
          failures.push(task.id)
        } else {
          sent += 1
        }
      }
    }

    return response.status(200).json({ sent, failures: [...new Set(failures)] })
  } catch (error) {
    console.error('Could not process task reminders:', error)
    return response.status(500).json({ error: 'Could not process task reminders.' })
  }
}
