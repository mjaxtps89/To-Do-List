function parseDate(value) {
  const [year, month, day] = String(value).split('-').map(Number)
  if (!year || !month || !day) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : null
}

function dateString(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function addCalendarDays(value, amount) {
  const date = parseDate(value)
  if (!date) return ''
  date.setUTCDate(date.getUTCDate() + amount)
  return dateString(date)
}

function matchesRecurrence(eventDate, date, rule) {
  const origin = parseDate(eventDate)
  if (!origin || !rule || !rule.frequency || rule.frequency === 'none') return date === eventDate

  const current = parseDate(date)
  if (!current || current < origin) return false
  const interval = Math.max(1, Number(rule.interval) || 1)
  const dayDifference = Math.round((current - origin) / 86400000)
  const weekDifference = Math.floor((dayDifference + origin.getUTCDay()) / 7)
  const monthDifference = (current.getUTCFullYear() - origin.getUTCFullYear()) * 12
    + current.getUTCMonth() - origin.getUTCMonth()
  const weekdayList = Array.isArray(rule.weekdays) && rule.weekdays.length
    ? rule.weekdays.map(Number)
    : [origin.getUTCDay()]

  if (rule.frequency === 'daily') return dayDifference % interval === 0
  if (rule.frequency === 'weekdays') return current.getUTCDay() > 0 && current.getUTCDay() < 6
  if (rule.frequency === 'weekly') {
    return weekDifference % interval === 0 && weekdayList.includes(current.getUTCDay())
  }
  if (rule.frequency === 'monthly') {
    return monthDifference % interval === 0 && current.getUTCDate() === origin.getUTCDate()
  }
  if (rule.frequency === 'yearly') {
    return (current.getUTCFullYear() - origin.getUTCFullYear()) % interval === 0
      && current.getUTCMonth() === origin.getUTCMonth()
      && current.getUTCDate() === origin.getUTCDate()
  }
  return false
}

export function getEventOccurrences(event, rangeStart, rangeEnd, exceptions = []) {
  const first = parseDate(event.event_date)
  const start = parseDate(rangeStart)
  const end = parseDate(rangeEnd)
  if (!first || !start || !end || end < start || end < first) return []

  const rule = event.recurrence || { frequency: 'none' }
  const until = rule.until && parseDate(rule.until)
  const maxOccurrences = Number(rule.count) > 0 ? Number(rule.count) : Infinity
  const exceptionMap = new Map(
    exceptions
      .filter((exception) => exception.event_id === event.id)
      .map((exception) => [exception.occurrence_date, exception]),
  )
  const occurrences = []
  let occurrenceCount = 0
  let date = event.event_date
  const maximumDays = 366 * 100

  for (let offset = 0; offset <= maximumDays && date <= rangeEnd; offset += 1) {
    if (matchesRecurrence(event.event_date, date, rule)) {
      if (until && parseDate(date) > until) break
      occurrenceCount += 1
      if (occurrenceCount > maxOccurrences) break
      if (date >= rangeStart) {
        const exception = exceptionMap.get(date)
        if (exception?.exception_type !== 'cancelled') {
          occurrences.push({
            ...event,
            ...(exception?.override_data || {}),
            event_date: date,
            occurrence_date: date,
            is_recurring_instance: date !== event.event_date,
          })
        }
      }
    }
    date = addCalendarDays(date, 1)
  }

  const includedDates = new Set(occurrences.map((item) => item.occurrence_date))
  for (const [occurrenceDate, exception] of exceptionMap) {
    const movedDate = exception.override_data?.event_date
    if (exception.exception_type === 'override'
      && movedDate >= rangeStart
      && movedDate <= rangeEnd
      && !includedDates.has(occurrenceDate)) {
      occurrences.push({
        ...event,
        ...exception.override_data,
        event_date: movedDate,
        occurrence_date: occurrenceDate,
        is_recurring_instance: true,
      })
    }
  }

  return occurrences
}

function eventDateTime(event, end = false) {
  const date = end ? (event.end_date || event.event_date) : event.event_date
  const time = end ? (event.end_time || event.start_time) : event.start_time
  return `${date}T${time || (end ? '23:59' : '00:00')}`
}

export function findEventConflicts(events, candidate) {
  if (!candidate.event_date) return []
  const candidateStart = Date.parse(eventDateTime(candidate))
  const candidateEnd = Date.parse(eventDateTime(candidate, true))
  if (!Number.isFinite(candidateStart) || !Number.isFinite(candidateEnd) || candidateEnd < candidateStart) return []

  return events.filter((event) => {
    if (event.id === candidate.id || event.status === 'cancelled') return false
    const eventStart = Date.parse(eventDateTime(event))
    const eventEnd = Date.parse(eventDateTime(event, true))
    return Number.isFinite(eventStart)
      && Number.isFinite(eventEnd)
      && candidateStart < eventEnd
      && eventStart < candidateEnd
  })
}

function unescapeIcs(value = '') {
  return value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\')
}

function parseIcsDate(value = '') {
  const datePart = value.slice(0, 8)
  if (!/^\d{8}$/.test(datePart)) return null
  const timePart = value.slice(9, 15)
  let eventDate = `${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6, 8)}`
  let startTime = /^\d{6}$/.test(timePart) ? `${timePart.slice(0, 2)}:${timePart.slice(2, 4)}` : ''
  if (/^\d{6}Z$/.test(value.slice(9)) && startTime) {
    const instant = new Date(`${eventDate}T${timePart.slice(0, 2)}:${timePart.slice(2, 4)}:${timePart.slice(4, 6)}Z`)
    eventDate = `${instant.getFullYear()}-${String(instant.getMonth() + 1).padStart(2, '0')}-${String(instant.getDate()).padStart(2, '0')}`
    startTime = `${String(instant.getHours()).padStart(2, '0')}:${String(instant.getMinutes()).padStart(2, '0')}`
  }
  return { eventDate, startTime, allDay: !startTime }
}

function parseIcsRecurrence(value = '') {
  const attributes = Object.fromEntries(value.split(';').map((part) => {
    const [key, ...rest] = part.split('=')
    return [key?.toUpperCase(), rest.join('=')]
  }))
  const frequency = {
    DAILY: attributes.BYDAY === 'MO,TU,WE,TH,FR' ? 'weekdays' : 'daily',
    WEEKLY: 'weekly',
    MONTHLY: 'monthly',
    YEARLY: 'yearly',
  }[attributes.FREQ]
  if (!frequency) return null
  const weekdayValues = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
  const until = /^\d{8}/.test(attributes.UNTIL || '')
    ? `${attributes.UNTIL.slice(0, 4)}-${attributes.UNTIL.slice(4, 6)}-${attributes.UNTIL.slice(6, 8)}`
    : ''
  return {
    frequency,
    interval: Math.max(1, Number(attributes.INTERVAL) || 1),
    weekdays: (attributes.BYDAY || '').split(',').map((day) => weekdayValues[day.slice(-2)]).filter(Number.isInteger),
    until,
    count: Number(attributes.COUNT) || '',
  }
}

export function parseIcsEvents(source) {
  const lines = String(source)
    .replace(/\r\n[ \t]/g, '')
    .replace(/\n[ \t]/g, '')
    .split(/\r?\n/)
  const events = []
  let current = null

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {}
      continue
    }
    if (line === 'END:VEVENT') {
      if (current?.title && current?.event_date) events.push(current)
      current = null
      continue
    }
    if (!current) continue
    const separator = line.indexOf(':')
    if (separator < 0) continue
    const property = line.slice(0, separator).split(';')[0].toUpperCase()
    const value = line.slice(separator + 1)

    if (property === 'SUMMARY') current.title = unescapeIcs(value).slice(0, 200)
    if (property === 'DESCRIPTION') current.description = unescapeIcs(value).slice(0, 4000)
    if (property === 'LOCATION') current.location = unescapeIcs(value).slice(0, 500)
    if (property === 'RRULE') current.recurrence = parseIcsRecurrence(value)
    if (property === 'DTSTART') {
      const parsed = parseIcsDate(value)
      if (parsed) Object.assign(current, { event_date: parsed.eventDate, start_time: parsed.startTime, all_day: parsed.allDay })
    }
    if (property === 'DTEND') {
      const parsed = parseIcsDate(value)
      if (parsed) Object.assign(current, {
        end_date: current.all_day && parsed.allDay ? addCalendarDays(parsed.eventDate, -1) : parsed.eventDate,
        end_time: parsed.startTime,
      })
    }
  }

  return events
}

function escapeIcs(value = '') {
  return String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

function icsDate(date) {
  return String(date || '').replaceAll('-', '')
}

export function createIcsCalendar(events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Stella Calendar//EN', 'CALSCALE:GREGORIAN']
  for (const event of events) {
    if (!event.event_date || !event.title) continue
    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${event.id || `${event.event_date}-${encodeURIComponent(event.title)}`}@stella-calendar`)
    lines.push(`DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`)
    if (event.all_day) {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(event.event_date)}`)
      lines.push(`DTEND;VALUE=DATE:${icsDate(addCalendarDays(event.end_date || event.event_date, 1))}`)
    } else {
      lines.push(`DTSTART:${icsDate(event.event_date)}T${String(event.start_time || '0900').replace(':', '')}00`)
      const endDate = event.end_date || event.event_date
      lines.push(`DTEND:${icsDate(endDate)}T${String(event.end_time || '1000').replace(':', '')}00`)
    }
    lines.push(`SUMMARY:${escapeIcs(event.title)}`)
    if (event.description) lines.push(`DESCRIPTION:${escapeIcs(event.description)}`)
    if (event.location) lines.push(`LOCATION:${escapeIcs(event.location)}`)
    if (event.recurrence?.frequency && event.recurrence.frequency !== 'none') {
      const frequency = {
        daily: 'DAILY',
        weekdays: 'DAILY',
        weekly: 'WEEKLY',
        monthly: 'MONTHLY',
        yearly: 'YEARLY',
      }[event.recurrence.frequency]
      const rule = [`FREQ=${frequency}`]
      if (Number(event.recurrence.interval) > 1) rule.push(`INTERVAL=${Number(event.recurrence.interval)}`)
      if (event.recurrence.frequency === 'weekdays') rule.push('BYDAY=MO,TU,WE,TH,FR')
      if (event.recurrence.frequency === 'weekly' && event.recurrence.weekdays?.length) {
        const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
        rule.push(`BYDAY=${event.recurrence.weekdays.map((day) => weekdays[Number(day)]).filter(Boolean).join(',')}`)
      }
      if (event.recurrence.until) rule.push(`UNTIL=${icsDate(event.recurrence.until)}`)
      if (Number(event.recurrence.count) > 0) rule.push(`COUNT=${Number(event.recurrence.count)}`)
      lines.push(`RRULE:${rule.join(';')}`)
    }
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return `${lines.join('\r\n')}\r\n`
}
