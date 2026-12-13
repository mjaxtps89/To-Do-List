import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addCalendarDays,
  createIcsCalendar,
  findEventConflicts,
  getEventOccurrences,
  parseIcsEvents,
} from './calendarUtils.js'

test('calendar day arithmetic handles month and year boundaries', () => {
  assert.equal(addCalendarDays('2024-12-31', 1), '2025-01-01')
  assert.equal(addCalendarDays('2024-03-01', -1), '2024-02-29')
  assert.equal(addCalendarDays('invalid', 1), '')
})

test('recurring events respect interval, end date, and cancelled exceptions', () => {
  const event = {
    id: 'event-1',
    event_date: '2025-01-01',
    title: 'Review',
    recurrence: { frequency: 'weekly', interval: 1, weekdays: [3], until: '2025-01-22' },
  }
  const exceptions = [{ event_id: 'event-1', occurrence_date: '2025-01-15', exception_type: 'cancelled' }]
  const occurrences = getEventOccurrences(event, '2025-01-01', '2025-01-31', exceptions)
  assert.deepEqual(occurrences.map((item) => item.occurrence_date), ['2025-01-01', '2025-01-08', '2025-01-22'])
})

test('conflict detection reports overlapping timed events but ignores the edited event', () => {
  const existing = [
    { id: 'one', event_date: '2025-06-02', start_time: '10:00', end_time: '11:00' },
    { id: 'two', event_date: '2025-06-02', start_time: '11:00', end_time: '12:00' },
  ]
  const conflicts = findEventConflicts(existing, {
    id: 'new',
    event_date: '2025-06-02',
    start_time: '10:30',
    end_time: '11:30',
  })
  assert.deepEqual(conflicts.map((item) => item.id), ['one', 'two'])
  assert.deepEqual(findEventConflicts(existing, { ...existing[0] }).map((item) => item.id), [])
})

test('ICS import and export preserve core event fields', () => {
  const imported = parseIcsEvents([
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Planning\\, review',
    'DTSTART:20250520T093000',
    'DTEND:20250520T103000',
    'LOCATION:Room 2',
    'DESCRIPTION:Bring\\nnotes',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n'))
  assert.equal(imported.length, 1)
  assert.equal(imported[0].title, 'Planning, review')
  assert.equal(imported[0].event_date, '2025-05-20')
  assert.equal(imported[0].start_time, '09:30')
  assert.equal(imported[0].location, 'Room 2')
  assert.equal(imported[0].description, 'Bring\nnotes')
  assert.deepEqual(imported[0].recurrence, undefined)
  assert.match(createIcsCalendar(imported), /SUMMARY:Planning\\, review/)
})

test('ICS recurrence rules round-trip weekly days and end conditions', () => {
  const [event] = parseIcsEvents([
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Weekly review',
    'DTSTART;VALUE=DATE:20250520',
    'DTEND;VALUE=DATE:20250521',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=6',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n'))
  assert.deepEqual(event.recurrence, {
    frequency: 'weekly',
    interval: 2,
    weekdays: [1, 3],
    until: '',
    count: 6,
  })
  assert.equal(event.end_date, '2025-05-20')
  assert.match(createIcsCalendar([event]), /RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=6/)
})
