import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import {
  addCalendarDays,
  createIcsCalendar,
  findEventConflicts,
  getEventOccurrences,
  parseIcsEvents,
} from './calendarUtils.js'

const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const dateObject = (value) => new Date(`${value}T12:00:00`)
const dateValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const defaultTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const categoryDefaults = [
  ['Work', '#6f83d5'], ['Office Work', '#7b8ee0'], ['Meetings', '#8e75d4'], ['Project Deadlines', '#ce6d78'],
  ['Personal', '#63a68b'], ['Shopping', '#d99965'], ['Family Activities', '#d580a7'], ['Education', '#5596ae'],
  ['Health', '#5aab98'], ['Social', '#d27e62'], ['Finance', '#748c51'], ['Travel', '#4a9aad'],
  ['Birthday', '#c878a0'], ['Anniversary', '#ce718b'], ['Holiday', '#ddaa54'], ['Important Date', '#d27668'],
  ['Other', '#9b84ea'],
]
const reminderChoices = [
  [0, 'At event time'], [5, '5 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'],
  [60, '1 hour before'], [120, '2 hours before'], [1440, '1 day before'], [10080, '1 week before'],
]
const views = [
  ['day', 'Day'], ['week', 'Week'], ['workweek', 'Work week'], ['month', 'Month'], ['year', 'Year'], ['agenda', 'Agenda'],
]
const tabs = [
  ['overview', 'Overview'], ['calendar', 'Calendar'], ['tasks', 'My Tasks'], ['time', 'Time Blocking'],
  ['recurring', 'Recurring'], ['important', 'Important dates'], ['meetings', 'Meetings'],
  ['reminders', 'Reminders'], ['reports', 'Reports'], ['settings', 'Settings'],
]
const primaryTabs = new Set(['overview', 'calendar', 'tasks'])
const DEFAULT_SETTINGS = {
  first_day_of_week: 0,
  default_view: 'month',
  time_format: '12h',
  timezone: defaultTimezone(),
  default_event_duration: 60,
  default_reminder_minutes: 15,
  show_weekends: true,
  working_hours_start: '09:00',
  working_hours_end: '17:00',
  theme: 'system',
}

function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60000).toISOString()
}

function recurrenceDefault() {
  return { frequency: 'none', interval: 1, weekdays: [], until: '', count: '' }
}

function eventDefault(date, settings) {
  const endMinutes = (9 * 60) + Math.max(5, Number(settings.default_event_duration) || 60)
  return {
    title: '',
    description: '',
    event_date: date,
    start_time: '09:00',
    end_date: addCalendarDays(date, Math.floor(endMinutes / 1440)),
    end_time: `${String(Math.floor(endMinutes / 60) % 24).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`,
    all_day: false,
    category: 'Personal',
    color: '#63a68b',
    priority: 'medium',
    status: 'scheduled',
    location: '',
    timezone: settings.timezone || defaultTimezone(),
    recurrence: recurrenceDefault(),
    reminder_minutes: settings.default_reminder_minutes ? [Number(settings.default_reminder_minutes)] : [],
    participants_text: '',
    attachments_text: '',
  }
}

function taskDefault(date, settings) {
  return {
    title: '',
    description: '',
    category: 'Personal',
    start_date: date,
    due_date: date,
    start_time: '',
    estimated_duration_minutes: '',
    priority: 'medium',
    status: 'not_started',
    recurrence: recurrenceDefault(),
    reminder_minutes: settings.default_reminder_minutes ? [Number(settings.default_reminder_minutes)] : [],
    checklist: [],
    assigned_person: '',
    notes: '',
  }
}

function recurrenceRule(form) {
  return {
    frequency: form.frequency || 'none',
    interval: Math.max(1, Number(form.interval) || 1),
    weekdays: (form.weekdays || []).map(Number),
    until: form.until || null,
    count: Number(form.count) > 0 ? Number(form.count) : null,
  }
}

function recurrenceDescription(rule = {}) {
  if (!rule.frequency || rule.frequency === 'none') return 'Does not repeat'
  const interval = Math.max(1, Number(rule.interval) || 1)
  const label = {
    daily: interval === 1 ? 'Daily' : `Every ${interval} days`,
    weekdays: 'Every weekday',
    weekly: interval === 1 ? 'Weekly' : `Every ${interval} weeks`,
    monthly: interval === 1 ? 'Monthly' : `Every ${interval} months`,
    yearly: interval === 1 ? 'Yearly' : `Every ${interval} years`,
  }[rule.frequency] || 'Custom'
  return `${label}${rule.until ? ` until ${rule.until}` : ''}${rule.count ? ` · ${rule.count} times` : ''}`
}

function formatTime(value, format = '12h') {
  if (!value) return 'All day'
  const [hours, minutes] = value.slice(0, 5).split(':').map(Number)
  if (format === '24h') return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function displayDate(value, options = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return dateObject(value).toLocaleDateString(undefined, options)
}

function dateRange(view, selectedDate, firstDay) {
  const selected = dateObject(selectedDate)
  if (view === 'day') return [selectedDate, selectedDate]
  if (view === 'month') {
    const start = new Date(selected.getFullYear(), selected.getMonth(), 1)
    const offset = (start.getDay() - firstDay + 7) % 7
    start.setDate(start.getDate() - offset)
    return [dateValue(start), addCalendarDays(dateValue(start), 41)]
  }
  if (view === 'year') return [`${selected.getFullYear()}-01-01`, `${selected.getFullYear()}-12-31`]
  if (view === 'agenda') return [selectedDate, addCalendarDays(selectedDate, 30)]
  if (view === 'workweek') {
    const monday = new Date(selected)
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
    return [dateValue(monday), addCalendarDays(dateValue(monday), 4)]
  }
  const start = new Date(selected)
  const offset = (start.getDay() - firstDay + 7) % 7
  start.setDate(start.getDate() - offset)
  const end = new Date(start)
  end.setDate(end.getDate() + (view === 'workweek' ? 4 : 6))
  if (view === 'workweek' && start.getDay() === 0) start.setDate(start.getDate() + 1)
  return [dateValue(start), dateValue(end)]
}

function visibleDays(view, selectedDate, firstDay, showWeekends) {
  const [start] = dateRange(view, selectedDate, firstDay)
  const count = view === 'day' ? 1 : view === 'workweek' ? 5 : view === 'month' ? 42 : view === 'week' ? 7 : 31
  const days = Array.from({ length: count }, (_, index) => addCalendarDays(start, index))
  return view === 'workweek' || (view === 'week' && !showWeekends)
    ? days.filter((date) => ![0, 6].includes(dateObject(date).getDay()))
    : days
}

function parseParticipants(value) {
  return String(value || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const [name, email, role, attendance] = line.split(',').map((part) => part.trim())
    return { name: name || line, email: email || '', role: role || 'participant', attendance: attendance || 'invited' }
  })
}

function participantsText(value = []) {
  return value.map((participant) => [participant.name, participant.email, participant.role, participant.attendance]
    .filter(Boolean).join(', ')).join('\n')
}

function parseAttachments(value) {
  return String(value || '').split('\n').map((line) => line.trim()).filter(Boolean).map((url) => ({ url, name: url }))
}

function attachmentsText(value = []) {
  return value.map((attachment) => attachment.url).filter(Boolean).join('\n')
}

function toLocalDateTime(value) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function downloadFile(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function reminderDate(event, occurrenceDate, minutesBefore) {
  const start = new Date(`${occurrenceDate}T${event.start_time || '09:00'}:00`)
  return new Date(start.getTime() - minutesBefore * 60000).toISOString()
}

function CalendarWorkspace({ userId }) {
  const [events, setEvents] = useState([])
  const [categories, setCategories] = useState([])
  const [tasks, setTasks] = useState([])
  const [reminders, setReminders] = useState([])
  const [blocks, setBlocks] = useState([])
  const [eventExceptions, setEventExceptions] = useState([])
  const [taskExceptions, setTaskExceptions] = useState([])
  const [budgetRules, setBudgetRules] = useState([])
  const [settings, setSettings] = useState(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [integrationWarning, setIntegrationWarning] = useState('')
  const [activeTab, setActiveTab] = useState('overview')
  const [view, setView] = useState('month')
  const [selectedDate, setSelectedDate] = useState(today)
  const [eventForm, setEventForm] = useState(null)
  const [eventTarget, setEventTarget] = useState(null)
  const [editScope, setEditScope] = useState('occurrence')
  const [conflictWarning, setConflictWarning] = useState(null)
  const [taskForm, setTaskForm] = useState(null)
  const [editingTask, setEditingTask] = useState(null)
  const [blockForm, setBlockForm] = useState(null)
  const [categoryForm, setCategoryForm] = useState({ name: '', color: '#9b84ea', icon: '' })
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('earliest')
  const [taskFilter, setTaskFilter] = useState('all')
  const [reminderPermission, setReminderPermission] = useState(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  )
  const [draggedOccurrence, setDraggedOccurrence] = useState(null)
  const fileInput = useRef(null)
  const [settingsDraft, setSettingsDraft] = useState(settings)

  useEffect(() => {
    let active = true
    async function loadCalendar() {
      setLoading(true)
      setError('')
      try {
      const results = await Promise.all([
        supabase.from('calendar_events').select('*').order('event_date').order('start_time'),
        supabase.from('calendar_categories').select('*').order('sort_order').order('name'),
        supabase.from('calendar_tasks').select('*').order('due_date'),
        supabase.from('calendar_reminders').select('*').order('remind_at', { ascending: true }).limit(200),
        supabase.from('calendar_time_blocks').select('*').order('start_at'),
        supabase.from('calendar_event_exceptions').select('*'),
        supabase.from('calendar_task_exceptions').select('*'),
        supabase.from('calendar_settings').select('*').eq('user_id', userId).maybeSingle(),
        supabase.from('budget_recurring').select('id,title,category,kind,amount,currency,next_due_on,frequency,active').eq('active', true),
      ])
      if (!active) return
      const [eventsResult, categoriesResult, tasksResult, remindersResult, blocksResult, eventExceptionsResult, taskExceptionsResult, settingsResult, budgetResult] = results
      const primaryError = results.slice(0, 8).find((result) => result.error)?.error
      if (primaryError) {
        console.error('Could not load calendar data:', primaryError)
        setError('Calendar setup is incomplete. Run the latest supabase/schema.sql, then reload the calendar.')
      } else {
        setEvents(eventsResult.data || [])
        setCategories(categoriesResult.data || [])
        setTasks(tasksResult.data || [])
        setReminders(remindersResult.data || [])
        setBlocks(blocksResult.data || [])
        setEventExceptions(eventExceptionsResult.data || [])
        setTaskExceptions(taskExceptionsResult.data || [])
        const loadedSettings = { ...DEFAULT_SETTINGS, ...(settingsResult.data || {}) }
        setSettings(loadedSettings)
        setSettingsDraft(loadedSettings)
        setView(loadedSettings.default_view || 'month')
        if (!(categoriesResult.data || []).length) {
          const defaults = categoryDefaults.map(([name, color], sort_order) => ({
            user_id: userId, name, color, sort_order, is_default: true,
          }))
          const seeded = await supabase.from('calendar_categories').upsert(defaults, {
            onConflict: 'user_id,name',
            ignoreDuplicates: true,
          })
          if (seeded.error) {
            console.error('Could not initialize calendar categories:', seeded.error)
            setError('Calendar categories could not be initialized. Check the latest supabase/schema.sql.')
          } else {
            const refreshed = await supabase.from('calendar_categories').select('*').order('sort_order').order('name')
            if (refreshed.error) {
              console.error('Could not refresh calendar categories:', refreshed.error)
              setError('Calendar categories could not be loaded. Please reload the calendar.')
            } else {
              setCategories(refreshed.data || [])
            }
          }
        }
      }
      if (budgetResult.error) {
        console.warn('Calendar could not load recurring budget dates:', budgetResult.error)
        setIntegrationWarning('Budget due dates are unavailable. Apply the latest budget schema to show them here.')
      } else {
        setBudgetRules(budgetResult.data || [])
      }
      } catch (loadError) {
        if (!active) return
        console.error('Could not load calendar data:', loadError)
        setError('Calendar data could not be loaded. Check your connection and the latest supabase/schema.sql.')
      } finally {
        if (active) setLoading(false)
      }
    }

    if (userId) loadCalendar()
    return () => { active = false }
  }, [userId])

  const [rangeStart, rangeEnd] = dateRange(view, selectedDate, Number(settings.first_day_of_week) || 0)
  const recurringEvents = useMemo(
    () => events.flatMap((event) => getEventOccurrences(event, rangeStart, rangeEnd, eventExceptions)),
    [events, rangeStart, rangeEnd, eventExceptions],
  )
  const visibleEvents = useMemo(() => {
    const query = search.trim().toLowerCase()
    return recurringEvents.filter((event) => {
      if (categoryFilter !== 'all' && event.category !== categoryFilter) return false
      if (statusFilter !== 'all' && event.status !== statusFilter) return false
      if (priorityFilter !== 'all' && event.priority !== priorityFilter) return false
      if (query && ![event.title, event.description, event.location, event.category, ...(event.participants || []).map((person) => `${person.name} ${person.email}`)]
        .join(' ').toLowerCase().includes(query)) return false
      return true
    }).sort((a, b) => {
      const first = `${a.event_date}T${a.start_time || '00:00'}`
      const second = `${b.event_date}T${b.start_time || '00:00'}`
      return sortOrder === 'latest' ? second.localeCompare(first) : first.localeCompare(second)
    })
  }, [recurringEvents, search, categoryFilter, statusFilter, priorityFilter, sortOrder])
  const visibleTasks = useMemo(() => {
    const query = search.trim().toLowerCase()
    return tasks.filter((task) => {
      if (taskFilter !== 'all' && task.status !== taskFilter) return false
      if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false
      if (categoryFilter !== 'all' && task.category !== categoryFilter) return false
      if (query && ![task.title, task.description, task.category, task.assigned_person, task.notes].join(' ').toLowerCase().includes(query)) return false
      return true
    }).sort((a, b) => (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31'))
  }, [tasks, taskFilter, priorityFilter, categoryFilter, search])
  const selectedEvents = visibleEvents.filter((event) => event.event_date === selectedDate)
  const upcomingEvents = useMemo(
    () => events.flatMap((event) => getEventOccurrences(event, today(), addCalendarDays(today(), 30), eventExceptions))
      .filter((event) => event.status !== 'cancelled')
      .sort((a, b) => `${a.event_date}T${a.start_time || '00:00'}`.localeCompare(`${b.event_date}T${b.start_time || '00:00'}`)),
    [events, eventExceptions],
  )
  const importantEvents = useMemo(() => {
    const importantNames = new Set(['birthday', 'anniversary', 'holiday', 'important date'])
    return events.filter((event) => importantNames.has(event.category.toLowerCase()))
      .flatMap((event) => getEventOccurrences(event, today(), addCalendarDays(today(), 365), eventExceptions))
      .sort((a, b) => a.event_date.localeCompare(b.event_date))
  }, [events, eventExceptions])
  const meetingEvents = useMemo(() => events.filter((event) => (
    event.category.toLowerCase().includes('meeting')
    || (event.participants || []).length > 0
  )).sort((a, b) => `${a.event_date}T${a.start_time || ''}`.localeCompare(`${b.event_date}T${b.start_time || ''}`)), [events])
  const expandedTasks = useMemo(() => tasks.flatMap((task) => {
    if (!task.due_date) return []
    return getEventOccurrences({
      ...task,
      event_date: task.due_date,
      recurrence: task.recurrence || { frequency: 'none' },
    }, rangeStart, rangeEnd, taskExceptions.map((exception) => ({
      ...exception,
      event_id: exception.task_id,
      exception_type: exception.exception_type,
      override_data: exception.override_data,
    }))).map((occurrence) => ({
      ...task,
      ...occurrence,
      id: task.id,
      occurrence_date: occurrence.occurrence_date,
      is_recurring_instance: occurrence.occurrence_date !== task.due_date,
    }))
  }), [tasks, rangeStart, rangeEnd, taskExceptions])
  const todaysTasks = tasks.filter((task) => task.due_date === today() && !['completed', 'cancelled'].includes(task.status))
  const overdueTasks = tasks.filter((task) => task.due_date < today() && !['completed', 'cancelled'].includes(task.status))
  const completedTasks = tasks.filter((task) => task.status === 'completed')
  const pendingReminders = reminders.filter((reminder) => ['delivered', 'snoozed'].includes(reminder.status))
  const timeBlockConflicts = useMemo(() => {
    const sorted = [...blocks].sort((a, b) => a.start_at.localeCompare(b.start_at))
    return sorted.flatMap((block, index) => sorted.slice(index + 1)
      .filter((next) => next.start_at < block.end_at && next.end_at > block.start_at)
      .map((next) => [block.id, next.id]))
  }, [blocks])

  function setField(setter, event) {
    const { name, value } = event.target
    setter((current) => ({ ...current, [name]: value }))
  }

  async function refreshEvents() {
    const [eventResult, exceptionResult] = await Promise.all([
      supabase.from('calendar_events').select('*').order('event_date').order('start_time'),
      supabase.from('calendar_event_exceptions').select('*'),
    ])
    if (eventResult.error) throw eventResult.error
    if (exceptionResult.error) throw exceptionResult.error
    setEvents(eventResult.data || [])
    setEventExceptions(exceptionResult.data || [])
  }

  async function refreshTasks() {
    const [taskResult, exceptionResult] = await Promise.all([
      supabase.from('calendar_tasks').select('*').order('due_date'),
      supabase.from('calendar_task_exceptions').select('*'),
    ])
    if (taskResult.error) throw taskResult.error
    if (exceptionResult.error) throw exceptionResult.error
    setTasks(taskResult.data || [])
    setTaskExceptions(exceptionResult.data || [])
  }

  async function replaceReminders(targetType, id, record) {
    const targetColumn = targetType === 'event' ? 'event_id' : 'task_id'
    const removal = await supabase.from('calendar_reminders').delete().eq(targetColumn, id).in('status', ['pending', 'snoozed'])
    if (removal.error) throw removal.error
    const offsets = (record.reminder_minutes || []).map(Number).filter((value) => Number.isInteger(value) && value >= 0)
    if (!offsets.length) return
    const firstDate = today()
    const endDate = addCalendarDays(firstDate, 90)
    const occurrences = targetType === 'event'
      ? getEventOccurrences(record, firstDate, endDate, eventExceptions)
      : record.due_date
        ? getEventOccurrences({ ...record, event_date: record.due_date }, firstDate, endDate, taskExceptions.map((exception) => ({
          ...exception, event_id: exception.task_id,
        })))
        : []
    const rows = occurrences.flatMap((occurrence) => offsets.map((minutes_before) => ({
      user_id: userId,
      [targetColumn]: id,
      occurrence_date: occurrence.occurrence_date,
      minutes_before,
      remind_at: reminderDate(record, occurrence.occurrence_date, minutes_before),
      channel: 'in_app',
      status: 'pending',
    })))
    if (rows.length) {
      const inserted = await supabase.from('calendar_reminders').insert(rows)
      if (inserted.error) throw inserted.error
    }
    const refreshed = await supabase.from('calendar_reminders').select('*').order('remind_at', { ascending: true }).limit(200)
    if (refreshed.error) throw refreshed.error
    setReminders(refreshed.data || [])
  }

  async function persistEvent(values) {
    if (saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      let savedEvent
      const target = eventTarget?.record
      const occurrenceDate = eventTarget?.occurrenceDate
      if (!target) {
        const result = await supabase.from('calendar_events')
          .insert({ ...values, user_id: userId })
          .select('*')
          .single()
        if (result.error) throw result.error
        savedEvent = result.data
      } else if (editScope === 'occurrence' && (target.recurrence?.frequency || 'none') !== 'none') {
        const result = await supabase.from('calendar_event_exceptions').upsert({
          user_id: userId,
          event_id: target.id,
          occurrence_date: occurrenceDate,
          exception_type: 'override',
          override_data: values,
        }, { onConflict: 'event_id,occurrence_date' })
        if (result.error) throw result.error
        savedEvent = { ...target, ...values, event_date: occurrenceDate }
      } else if (editScope === 'future' && occurrenceDate && occurrenceDate !== target.event_date) {
        const priorDate = addCalendarDays(occurrenceDate, -1)
        const shortened = {
          ...(target.recurrence || recurrenceDefault()),
          until: priorDate,
          count: null,
        }
        const update = await supabase.from('calendar_events').update({ recurrence: shortened, updated_at: new Date().toISOString() }).eq('id', target.id)
        if (update.error) throw update.error
        const result = await supabase.from('calendar_events').insert({
          ...values,
          user_id: userId,
          event_date: occurrenceDate,
          series_id: target.series_id || target.id,
        }).select('*').single()
        if (result.error) throw result.error
        savedEvent = result.data
      } else {
        const result = await supabase.from('calendar_events')
          .update({ ...values, updated_at: new Date().toISOString() })
          .eq('id', target.id)
          .select('*')
          .single()
        if (result.error) throw result.error
        savedEvent = result.data
      }
      await refreshEvents()
      if (savedEvent?.id) await replaceReminders('event', savedEvent.id, savedEvent)
      setEventForm(null)
      setEventTarget(null)
      setConflictWarning(null)
      setNotice('Event saved.')
    } catch (saveError) {
      console.error('Could not save calendar event:', saveError)
      setError(`Could not save the event. ${saveError.message || 'Check the latest supabase/schema.sql and try again.'}`)
    } finally {
      setSaving(false)
    }
  }

  async function submitEvent(event) {
    event.preventDefault()
    if (!eventForm) return
    const recurrence = recurrenceRule(eventForm.recurrence || recurrenceDefault())
    const values = {
      title: eventForm.title.trim(),
      description: (eventForm.description || '').trim(),
      event_date: eventForm.event_date,
      start_time: eventForm.all_day ? null : eventForm.start_time || null,
      end_date: eventForm.end_date || eventForm.event_date,
      end_time: eventForm.all_day ? null : eventForm.end_time || null,
      all_day: Boolean(eventForm.all_day),
      category: eventForm.category || 'Other',
      color: eventForm.color || '#9b84ea',
      priority: eventForm.priority || 'medium',
      status: eventForm.status || 'scheduled',
      location: (eventForm.location || '').trim(),
      timezone: eventForm.timezone || settings.timezone || defaultTimezone(),
      recurrence,
      reminder_minutes: (eventForm.reminder_minutes || []).map(Number),
      participants: parseParticipants(eventForm.participants_text),
      attachments: parseAttachments(eventForm.attachments_text),
    }
    if (!values.title || !values.event_date || values.end_date < values.event_date) {
      setError('Enter an event title and a valid date range.')
      return
    }
    if (!values.all_day && values.end_date === values.event_date && values.start_time && values.end_time && values.end_time <= values.start_time) {
      setError('The event end time must be later than its start time.')
      return
    }
    const conflictEvents = events.flatMap((record) => {
      const instances = getEventOccurrences(record, values.event_date, values.end_date, eventExceptions)
      if (record.event_date < values.event_date && record.end_date >= values.event_date) {
        instances.push({ ...record })
      }
      return instances
    })
    const conflicts = findEventConflicts(conflictEvents, { ...values, id: eventTarget?.record?.id })
    if (conflicts.length) {
      setConflictWarning({ values, conflicts })
      return
    }
    await persistEvent(values)
  }

  function openNewEvent(date = selectedDate) {
    setEventTarget(null)
    setEditScope('series')
    setConflictWarning(null)
    setEventForm(eventDefault(date, settings))
    setActiveTab('calendar')
  }

  function openEvent(event) {
    const record = events.find((item) => item.id === event.id)
    if (!record) return
    const effective = { ...record, ...event }
    setEventTarget({ record, occurrenceDate: event.occurrence_date || event.event_date })
    setEditScope((record.recurrence?.frequency || 'none') === 'none' ? 'series' : 'occurrence')
    setEventForm({
      ...eventDefault(effective.event_date, settings),
      ...effective,
      start_time: effective.start_time?.slice(0, 5) || '',
      end_time: effective.end_time?.slice(0, 5) || '',
      end_date: effective.end_date || effective.event_date,
      recurrence: {
        ...recurrenceDefault(),
        ...(record.recurrence || {}),
        until: record.recurrence?.until || '',
        count: record.recurrence?.count || '',
      },
      participants_text: participantsText(effective.participants || []),
      attachments_text: attachmentsText(effective.attachments || []),
      reminder_minutes: effective.reminder_minutes || [],
    })
    setConflictWarning(null)
    setActiveTab('calendar')
  }

  async function deleteEvent(event, scope = event.is_recurring_instance ? 'occurrence' : 'series') {
    if (!window.confirm('Delete this event?')) return
    setError('')
    try {
      const record = events.find((item) => item.id === event.id)
      const recurring = record && (record.recurrence?.frequency || 'none') !== 'none'
      const occurrenceDate = event.occurrence_date || event.event_date
      if (recurring && scope === 'occurrence') {
        const result = await supabase.from('calendar_event_exceptions').upsert({
          user_id: userId,
          event_id: record.id,
          occurrence_date: occurrenceDate,
          exception_type: 'cancelled',
          override_data: {},
        }, { onConflict: 'event_id,occurrence_date' })
        if (result.error) throw result.error
        await refreshEvents()
      } else if (recurring && scope === 'future' && occurrenceDate !== record.event_date) {
        const result = await supabase.from('calendar_events').update({
          recurrence: { ...(record.recurrence || recurrenceDefault()), until: addCalendarDays(occurrenceDate, -1), count: null },
          updated_at: new Date().toISOString(),
        }).eq('id', record.id)
        if (result.error) throw result.error
        await refreshEvents()
      } else {
        const result = await supabase.from('calendar_events').delete().eq('id', event.id)
        if (result.error) throw result.error
        setEvents((current) => current.filter((item) => item.id !== event.id))
      }
      setNotice('Event deleted.')
      setEventForm(null)
      setEventTarget(null)
    } catch (deleteError) {
      console.error('Could not delete calendar event:', deleteError)
      setError('Could not delete this event. Please try again.')
    }
  }

  async function duplicateEvent(event) {
    const nextDate = addCalendarDays(event.event_date, 1)
    const values = { ...event, event_date: nextDate, end_date: nextDate, title: `${event.title} (copy)`, recurrence: recurrenceDefault() }
    delete values.id
    delete values.created_at
    delete values.updated_at
    const result = await supabase.from('calendar_events').insert({ ...values, user_id: userId }).select('*').single()
    if (result.error) {
      console.error('Could not duplicate calendar event:', result.error)
      setError('Could not duplicate this event. Please try again.')
      return
    }
    setEvents((current) => [...current, result.data])
    setNotice('Event duplicated.')
  }

  async function handleDrop(targetDate) {
    if (!draggedOccurrence || draggedOccurrence.event_date === targetDate) return
    const record = events.find((event) => event.id === draggedOccurrence.id)
    if (!record) return
    setError('')
    try {
      if (record.recurrence?.frequency && record.recurrence.frequency !== 'none') {
        const result = await supabase.from('calendar_event_exceptions').upsert({
          user_id: userId,
          event_id: record.id,
          occurrence_date: draggedOccurrence.occurrence_date,
          exception_type: 'override',
          override_data: { event_date: targetDate },
        }, { onConflict: 'event_id,occurrence_date' })
        if (result.error) throw result.error
        await refreshEvents()
      } else {
        const result = await supabase.from('calendar_events').update({
          event_date: targetDate,
          end_date: targetDate,
          updated_at: new Date().toISOString(),
        }).eq('id', record.id).select('*').single()
        if (result.error) throw result.error
        setEvents((current) => current.map((event) => event.id === record.id ? result.data : event))
      }
      setNotice('Event rescheduled.')
    } catch (dropError) {
      console.error('Could not reschedule calendar event:', dropError)
      setError('Could not reschedule this event. Please try again.')
    } finally {
      setDraggedOccurrence(null)
    }
  }

  async function saveTask(event) {
    event.preventDefault()
    if (!taskForm || saving) return
    if (!taskForm.title.trim()) {
      setError('Enter a task title.')
      return
    }
    if (taskForm.start_date && taskForm.due_date && taskForm.due_date < taskForm.start_date) {
      setError('A task due date cannot be earlier than its start date.')
      return
    }
    if (taskForm.recurrence?.frequency !== 'none' && !taskForm.due_date) {
      setError('Set a due date before making a task recurring.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const values = {
        title: taskForm.title.trim(),
        description: (taskForm.description || '').trim(),
        category: taskForm.category || 'Personal',
        start_date: taskForm.start_date || null,
        due_date: taskForm.due_date || null,
        start_time: taskForm.start_time || null,
        estimated_duration_minutes: Number(taskForm.estimated_duration_minutes) || null,
        priority: taskForm.priority || 'medium',
        status: taskForm.status || 'not_started',
        recurrence: recurrenceRule(taskForm.recurrence || recurrenceDefault()),
        reminder_minutes: (taskForm.reminder_minutes || []).map(Number),
        checklist: (taskForm.checklist || []).filter((item) => item.text.trim()),
        assigned_person: (taskForm.assigned_person || '').trim(),
        notes: (taskForm.notes || '').trim(),
        completed_at: taskForm.status === 'completed' ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }
      const result = editingTask
        ? await supabase.from('calendar_tasks').update(values).eq('id', editingTask.id).select('*').single()
        : await supabase.from('calendar_tasks').insert({ ...values, user_id: userId }).select('*').single()
      if (result.error) throw result.error
      await refreshTasks()
      await replaceReminders('task', result.data.id, result.data)
      setTaskForm(null)
      setEditingTask(null)
      setNotice('Task saved.')
    } catch (saveError) {
      console.error('Could not save calendar task:', saveError)
      setError(`Could not save the task. ${saveError.message || 'Check the latest schema and try again.'}`)
    } finally {
      setSaving(false)
    }
  }

  async function toggleTaskStatus(task, occurrenceDate = task.due_date) {
    const completed = task.status !== 'completed'
    const status = completed ? 'completed' : 'in_progress'
    setError('')
    try {
      if (task.is_recurring_instance) {
        const result = await supabase.from('calendar_task_exceptions').upsert({
          user_id: userId,
          task_id: task.id,
          occurrence_date: occurrenceDate,
          exception_type: 'override',
          override_data: { status, completed_at: completed ? new Date().toISOString() : null },
        }, { onConflict: 'task_id,occurrence_date' })
        if (result.error) throw result.error
        await refreshTasks()
      } else {
        const result = await supabase.from('calendar_tasks').update({
          status,
          completed_at: completed ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        }).eq('id', task.id).select('*').single()
        if (result.error) throw result.error
        setTasks((current) => current.map((item) => item.id === task.id ? result.data : item))
      }
    } catch (updateError) {
      console.error('Could not update calendar task:', updateError)
      setError('Could not update this task. Please try again.')
    }
  }

  async function deleteTask(task) {
    if (!window.confirm(`Delete “${task.title}”?`)) return
    const result = await supabase.from('calendar_tasks').delete().eq('id', task.id)
    if (result.error) {
      console.error('Could not delete calendar task:', result.error)
      setError('Could not delete this task. Please try again.')
      return
    }
    setTasks((current) => current.filter((item) => item.id !== task.id))
  }

  async function duplicateTask(task) {
    const values = {
      ...task,
      user_id: userId,
      title: `${task.title} (copy)`,
      status: 'not_started',
      completed_at: null,
      recurrence: recurrenceDefault(),
      reminder_minutes: [],
      created_at: undefined,
      updated_at: new Date().toISOString(),
    }
    delete values.id
    const result = await supabase.from('calendar_tasks').insert(values).select('*').single()
    if (result.error) {
      console.error('Could not duplicate calendar task:', result.error)
      setError('Could not duplicate this task. Please try again.')
      return
    }
    setTasks((current) => [...current, result.data])
    setNotice('Task duplicated.')
  }

  async function toggleChecklist(task, index) {
    const checklist = (task.checklist || []).map((item, itemIndex) => itemIndex === index
      ? { ...item, completed: !item.completed }
      : item)
    const result = await supabase.from('calendar_tasks').update({ checklist, updated_at: new Date().toISOString() })
      .eq('id', task.id).select('*').single()
    if (result.error) {
      console.error('Could not update task checklist:', result.error)
      setError('Could not update the checklist. Please try again.')
      return
    }
    setTasks((current) => current.map((item) => item.id === task.id ? result.data : item))
  }

  async function saveTimeBlock(event) {
    event.preventDefault()
    if (!blockForm || saving) return
    const startAt = new Date(blockForm.start_at)
    const endAt = new Date(blockForm.end_at)
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) {
      setError('Time block end must be later than its start.')
      return
    }
    const conflicts = blocks.filter((block) => block.id !== blockForm.id
      && new Date(block.start_at) < endAt
      && new Date(block.end_at) > startAt)
    if (conflicts.length && !window.confirm(`This overlaps ${conflicts.length} existing time block(s). Save anyway?`)) return
    setSaving(true)
    setError('')
    try {
      const values = {
        title: blockForm.title.trim(),
        description: (blockForm.description || '').trim(),
        category: blockForm.category || 'Personal',
        start_at: startAt.toISOString(),
        end_at: endAt.toISOString(),
        event_id: blockForm.event_id || null,
        task_id: blockForm.task_id || null,
        is_break: Boolean(blockForm.is_break),
        updated_at: new Date().toISOString(),
      }
      const result = blockForm.id
        ? await supabase.from('calendar_time_blocks').update(values).eq('id', blockForm.id).select('*').single()
        : await supabase.from('calendar_time_blocks').insert({ ...values, user_id: userId }).select('*').single()
      if (result.error) throw result.error
      setBlocks((current) => blockForm.id
        ? current.map((item) => item.id === blockForm.id ? result.data : item)
        : [...current, result.data].sort((a, b) => a.start_at.localeCompare(b.start_at)))
      setBlockForm(null)
      setNotice('Time block saved.')
    } catch (saveError) {
      console.error('Could not save time block:', saveError)
      setError('Could not save this time block. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function deleteTimeBlock(block) {
    const result = await supabase.from('calendar_time_blocks').delete().eq('id', block.id)
    if (result.error) {
      console.error('Could not delete time block:', result.error)
      setError('Could not delete this time block. Please try again.')
      return
    }
    setBlocks((current) => current.filter((item) => item.id !== block.id))
  }

  async function saveCategory(event) {
    event.preventDefault()
    const name = categoryForm.name.trim()
    if (!name) return
    const values = {
      user_id: userId,
      name,
      color: categoryForm.color,
      icon: categoryForm.icon.trim(),
      sort_order: categories.length + 1,
      is_default: Boolean(categoryForm.is_default),
    }
    const result = categoryForm.id
      ? await supabase.from('calendar_categories').update({
        name: values.name, color: values.color, icon: values.icon,
      }).eq('id', categoryForm.id).select('*').single()
      : await supabase.from('calendar_categories').insert(values).select('*').single()
    if (result.error) {
      console.error('Could not add calendar category:', result.error)
      setError(result.error.code === '23505' ? 'That category already exists.' : 'Could not add the category.')
      return
    }
    setCategories((current) => [...current, result.data].sort((a, b) => a.sort_order - b.sort_order))
    setCategoryForm({ name: '', color: '#9b84ea', icon: '' })
    setNotice(categoryForm.id ? 'Category updated.' : 'Category added.')
  }

  async function toggleCategory(category) {
    const result = await supabase.from('calendar_categories').update({ enabled: !category.enabled })
      .eq('id', category.id).select('*').single()
    if (result.error) {
      console.error('Could not update calendar category:', result.error)
      setError('Could not update the category.')
      return
    }
    setCategories((current) => current.map((item) => item.id === category.id ? result.data : item))
  }

  async function deleteCategory(category) {
    if (category.is_default) return
    if (events.some((event) => event.category === category.name)
      || tasks.some((task) => task.category === category.name)
      || blocks.some((block) => block.category === category.name)) {
      setError('This category is used by existing calendar data. Reassign it before deleting it.')
      return
    }
    const result = await supabase.from('calendar_categories').delete().eq('id', category.id)
    if (result.error) {
      console.error('Could not delete calendar category:', result.error)
      setError('Could not delete this category.')
      return
    }
    setCategories((current) => current.filter((item) => item.id !== category.id))
  }

  async function saveSettings(event) {
    event.preventDefault()
    const values = {
      ...settingsDraft,
      first_day_of_week: Number(settingsDraft.first_day_of_week),
      default_event_duration: Number(settingsDraft.default_event_duration),
      default_reminder_minutes: Number(settingsDraft.default_reminder_minutes),
      updated_at: new Date().toISOString(),
    }
    const result = await supabase.from('calendar_settings').upsert({ user_id: userId, ...values }, { onConflict: 'user_id' }).select('*').single()
    if (result.error) {
      console.error('Could not save calendar settings:', result.error)
      setError('Could not save calendar settings. Please try again.')
      return
    }
    setSettings(result.data)
    setSettingsDraft(result.data)
    setView(result.data.default_view)
    setNotice('Calendar settings saved.')
  }

  useEffect(() => {
    if (!userId) return undefined
    const poll = async () => {
      const result = await supabase.from('calendar_reminders').select('*')
        .eq('user_id', userId)
        .in('status', ['pending', 'snoozed'])
        .lte('remind_at', new Date().toISOString())
        .limit(30)
      if (result.error) {
        console.error('Could not check calendar reminders:', result.error)
        return
      }
      if (!result.data?.length) return
      const deliveredAt = new Date().toISOString()
      const ids = result.data.map((item) => item.id)
      const update = await supabase.from('calendar_reminders').update({ status: 'delivered', delivered_at: deliveredAt })
        .in('id', ids).select('*')
      if (update.error) {
        console.error('Could not mark reminders as delivered:', update.error)
        setError('A reminder could not be delivered. Please refresh the calendar.')
        return
      }
      setReminders((current) => [
        ...(update.data || []),
        ...current.filter((item) => !ids.includes(item.id)),
      ].slice(0, 200))
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        for (const reminder of result.data) {
          const event = events.find((item) => item.id === reminder.event_id)
          const task = tasks.find((item) => item.id === reminder.task_id)
          new Notification('Calendar reminder', {
            body: event?.title || task?.title || 'You have a scheduled reminder.',
            tag: `calendar-reminder-${reminder.id}`,
          })
        }
      }
    }
    const firstPoll = window.setTimeout(poll, 0)
    const timer = window.setInterval(poll, 60000)
    return () => {
      window.clearTimeout(firstPoll)
      window.clearInterval(timer)
    }
  }, [userId, events, tasks])

  async function snoozeReminder(reminder) {
    const snoozedUntil = minutesFromNow(10)
    const result = await supabase.from('calendar_reminders')
      .update({ status: 'snoozed', remind_at: snoozedUntil, snoozed_until: snoozedUntil })
      .eq('id', reminder.id).select('*').single()
    if (result.error) {
      console.error('Could not snooze reminder:', result.error)
      setError('Could not snooze this reminder.')
      return
    }
    setReminders((current) => current.map((item) => item.id === reminder.id ? result.data : item))
  }

  async function markReminderRead(reminder) {
    const result = await supabase.from('calendar_reminders').update({ status: 'read' })
      .eq('id', reminder.id).select('*').single()
    if (result.error) {
      console.error('Could not mark reminder read:', result.error)
      setError('Could not update this reminder.')
      return
    }
    setReminders((current) => current.map((item) => item.id === reminder.id ? result.data : item))
  }

  async function enableNotifications() {
    if (typeof Notification === 'undefined') {
      setReminderPermission('unsupported')
      return
    }
    const permission = await Notification.requestPermission()
    setReminderPermission(permission)
  }

  function changeView(nextView) {
    setView(nextView)
    setSettingsDraft((current) => ({ ...current, default_view: nextView }))
  }

  function navigateDate(direction) {
    const current = dateObject(selectedDate)
    if (view === 'month') current.setMonth(current.getMonth() + direction)
    else if (view === 'year') current.setFullYear(current.getFullYear() + direction)
    else current.setDate(current.getDate() + direction * (view === 'day' ? 1 : 7))
    setSelectedDate(dateValue(current))
  }

  function showToday() {
    setSelectedDate(today())
  }

  function toggleReminderChoice(setter, form, value) {
    const current = form.reminder_minutes || []
    setter((previous) => ({
      ...previous,
      reminder_minutes: current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value].sort((a, b) => a - b),
    }))
  }

  function updateRecurrence(setter, form, key, value) {
    setter((previous) => ({ ...previous, recurrence: { ...(form.recurrence || recurrenceDefault()), [key]: value } }))
  }

  function renderRecurrence(form, setter) {
    const recurrence = form.recurrence || recurrenceDefault()
    return (
      <div className="calendar-form-section">
        <label>Repeat
          <select value={recurrence.frequency} onChange={(event) => updateRecurrence(setter, form, 'frequency', event.target.value)}>
            <option value="none">Does not repeat</option><option value="daily">Every day</option>
            <option value="weekdays">Every weekday</option><option value="weekly">Every week</option>
            <option value="monthly">Every month</option><option value="yearly">Every year</option>
          </select>
        </label>
        {recurrence.frequency !== 'none' && recurrence.frequency !== 'weekdays' && (
          <label>Repeat every
            <input type="number" min="1" max="99" value={recurrence.interval || 1}
              onChange={(event) => updateRecurrence(setter, form, 'interval', event.target.value)} />
          </label>
        )}
        {recurrence.frequency === 'weekly' && (
          <fieldset className="calendar-weekday-picker">
            <legend>Repeat on</legend>
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, index) => (
              <label key={day}><input type="checkbox" checked={(recurrence.weekdays || []).map(Number).includes(index)}
                onChange={(event) => updateRecurrence(setter, form, 'weekdays', event.target.checked
                  ? [...(recurrence.weekdays || []).map(Number), index]
                  : (recurrence.weekdays || []).map(Number).filter((value) => value !== index))} />{day}</label>
            ))}
          </fieldset>
        )}
        {recurrence.frequency !== 'none' && (
          <>
            <label>Ends on<input type="date" value={recurrence.until || ''} onChange={(event) => updateRecurrence(setter, form, 'until', event.target.value)} /></label>
            <label>Or after occurrences<input type="number" min="1" value={recurrence.count || ''} onChange={(event) => updateRecurrence(setter, form, 'count', event.target.value)} placeholder="No limit" /></label>
          </>
        )}
      </div>
    )
  }

  function renderReminderChoices(form, setter) {
    const selected = (form.reminder_minutes || []).map(Number)
    return (
      <fieldset className="calendar-reminder-choices">
        <legend>Reminders</legend>
        {reminderChoices.map(([value, label]) => (
          <label key={value}><input type="checkbox" checked={selected.includes(value)}
            onChange={() => toggleReminderChoice(setter, form, value)} />{label}</label>
        ))}
      </fieldset>
    )
  }

  function openTask(task = null) {
    setEditingTask(task)
    setTaskForm(task ? {
      ...task,
      start_time: task.start_time?.slice(0, 5) || '',
      estimated_duration_minutes: task.estimated_duration_minutes || '',
      recurrence: { ...recurrenceDefault(), ...(task.recurrence || {}), until: task.recurrence?.until || '' },
      reminder_minutes: task.reminder_minutes || [],
    } : taskDefault(selectedDate, settings))
    setActiveTab('tasks')
  }

  async function importIcs(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setError('')
    try {
      const imported = parseIcsEvents(await file.text())
      const known = new Set(events.map((item) => `${item.title}|${item.event_date}|${item.start_time || ''}`))
      const rows = imported.filter((item) => !known.has(`${item.title}|${item.event_date}|${item.start_time || ''}`))
        .map((item) => ({
          ...eventDefault(item.event_date, settings),
          ...item,
          user_id: userId,
          recurrence: item.recurrence || recurrenceDefault(),
          reminder_minutes: [],
          category: 'Other',
          color: '#9b84ea',
          priority: 'medium',
          status: 'scheduled',
          timezone: settings.timezone,
          participants: [],
          attachments: [],
        }))
      if (!rows.length) {
        setNotice(imported.length ? 'No new events found in this ICS file.' : 'The ICS file did not contain valid events.')
        return
      }
      const result = await supabase.from('calendar_events').insert(rows).select('*')
      if (result.error) throw result.error
      setEvents((current) => [...current, ...(result.data || [])])
      setNotice(`Imported ${result.data?.length || 0} event(s).`)
    } catch (importError) {
      console.error('Could not import calendar file:', importError)
      setError('Could not import this ICS file. Check that it is a valid iCalendar export.')
    } finally {
      event.target.value = ''
    }
  }

  function exportIcs() {
    const output = createIcsCalendar(events)
    downloadFile(`calendar-${selectedDate}.ics`, output, 'text/calendar;charset=utf-8')
  }

  function exportCsv() {
    const columns = ['Date', 'Start time', 'End date', 'End time', 'Title', 'Category', 'Status', 'Priority', 'Location', 'Description']
    const rows = events.map((event) => [
      event.event_date, event.start_time || '', event.end_date || event.event_date, event.end_time || '',
      event.title, event.category, event.status, event.priority, event.location, event.description,
    ])
    const csv = [columns, ...rows].map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n')
    downloadFile(`calendar-report-${today()}.csv`, `\uFEFF${csv}`, 'text/csv;charset=utf-8')
  }

  const dates = visibleDays(view, selectedDate, Number(settings.first_day_of_week) || 0, settings.show_weekends)
  const eventItemsForDate = (date) => visibleEvents.filter((event) => event.event_date === date)
  const taskItemsForDate = (date) => expandedTasks.filter((task) => task.occurrence_date === date)
  const financeDueDates = budgetRules.flatMap((rule) => {
    const frequency = ['weekly', 'monthly', 'yearly'].includes(rule.frequency) ? rule.frequency : 'none'
    return getEventOccurrences({
      id: `budget-${rule.id}`,
      title: rule.title || rule.category,
      category: 'Finance',
      event_date: rule.next_due_on,
      recurrence: { frequency, interval: 1 },
    }, rangeStart, rangeEnd).map((occurrence) => ({ ...rule, next_due_on: occurrence.event_date }))
  })
  const titleRange = view === 'month'
    ? dateObject(selectedDate).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : view === 'year' ? dateObject(selectedDate).getFullYear()
      : view === 'day' ? displayDate(selectedDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : `${displayDate(rangeStart)} – ${displayDate(rangeEnd, { month: 'short', day: 'numeric', year: 'numeric' })}`

  function renderEventItem(event, compact = false) {
    return (
      <article
        className={`calendar-event-card ${compact ? 'is-compact' : ''} status-${event.status || 'scheduled'}`}
        key={`${event.id}-${event.occurrence_date || event.event_date}`}
        draggable
        onDragStart={(drag) => {
          drag.dataTransfer.setData('text/plain', `${event.id}|${event.occurrence_date || event.event_date}`)
          setDraggedOccurrence(event)
        }}
        onDragEnd={() => setDraggedOccurrence(null)}
      >
        <button className="calendar-event-open" type="button" onClick={() => openEvent(event)}>
          <i className="calendar-event-mark" style={{ backgroundColor: event.color || '#9b84ea' }} />
          <span><strong>{event.title}</strong><small>{event.all_day ? 'All day' : formatTime(event.start_time, settings.time_format)}{event.location ? ` · ${event.location}` : ''}</small></span>
        </button>
      </article>
    )
  }

  function renderTaskItem(task) {
    const completed = task.status === 'completed'
    return (
      <article className={`calendar-task-row ${completed ? 'is-completed' : ''}`} key={`${task.id}-${task.occurrence_date || task.due_date}`}>
        <label className="calendar-task-check"><input type="checkbox" checked={completed} onChange={() => toggleTaskStatus(task, task.occurrence_date || task.due_date)} /><span>{task.title}</span></label>
        <span className={`calendar-priority priority-${task.priority}`}>{task.priority}</span>
        <button className="text-button" type="button" onClick={() => openTask(tasks.find((item) => item.id === task.id))}>Edit</button>
      </article>
    )
  }

  function renderCalendarGrid() {
    if (view === 'year') {
      const year = dateObject(selectedDate).getFullYear()
      return <div className="calendar-year-grid">{Array.from({ length: 12 }, (_, monthIndex) => {
        const first = new Date(year, monthIndex, 1)
        const monthStart = dateValue(first)
        const monthEnd = dateValue(new Date(year, monthIndex + 1, 0))
        const count = events.flatMap((event) => getEventOccurrences(event, monthStart, monthEnd, eventExceptions)).length
        return <button className="calendar-year-month" type="button" key={monthIndex} onClick={() => {
          setSelectedDate(monthStart)
          changeView('month')
        }}><strong>{first.toLocaleDateString(undefined, { month: 'long' })}</strong><span>{count} event{count === 1 ? '' : 's'}</span><small>{categories.slice(0, 4).map((category) => <i key={category.id} style={{ backgroundColor: category.color }} />)}</small></button>
      })}</div>
    }
    if (view === 'agenda') {
      return <div className="calendar-agenda-list">
        {visibleEvents.length ? visibleEvents.map((event) => <div className="calendar-agenda-row" key={`${event.id}-${event.occurrence_date}`}>
          <time>{displayDate(event.event_date)}<small>{formatTime(event.start_time, settings.time_format)}</small></time>{renderEventItem(event)}
        </div>) : <p className="tools-empty">No events match this date range.</p>}
      </div>
    }
    if (view === 'month') {
      const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      const orderedWeekdays = [...weekdays.slice(Number(settings.first_day_of_week) || 0), ...weekdays.slice(0, Number(settings.first_day_of_week) || 0)]
      const monthDays = Array.from({ length: 42 }, (_, index) => addCalendarDays(rangeStart, index))
      return <div className="calendar-month-wrap">
        <div className="calendar-weekday-row">{orderedWeekdays.map((day) => <span key={day}>{day}</span>)}</div>
        <div className="calendar-month-grid">
          {monthDays.map((date) => {
            const dayEvents = eventItemsForDate(date).slice(0, 3)
            const dayTasks = taskItemsForDate(date)
            const financeItems = financeDueDates.filter((rule) => rule.next_due_on === date)
            return <div key={date} className={`calendar-month-cell ${date.startsWith(`${dateObject(selectedDate).getFullYear()}-${String(dateObject(selectedDate).getMonth() + 1).padStart(2, '0')}`) ? '' : 'is-outside'} ${date === today() ? 'is-today' : ''} ${date === selectedDate ? 'is-selected' : ''}`}
              onDragOver={(drag) => drag.preventDefault()} onDrop={(drop) => { drop.preventDefault(); handleDrop(date) }}>
              <button type="button" className="calendar-cell-date" onClick={() => setSelectedDate(date)}>{dateObject(date).getDate()}</button>
              <div className="calendar-cell-events">{dayEvents.map((event) => renderEventItem(event, true))}{dayTasks.slice(0, 1).map((task) => <span key={task.id} className="calendar-task-chip">{task.title}</span>)}{financeItems.map((rule) => <span key={rule.id} className="calendar-finance-chip">{rule.title || rule.category}</span>)}{eventItemsForDate(date).length > 3 && <small>+{eventItemsForDate(date).length - 3} more</small>}</div>
            </div>
          })}
        </div>
      </div>
    }
    return <div className={`calendar-schedule-grid ${view === 'day' ? 'is-day' : ''} ${view === 'workweek' ? 'is-workweek' : ''}`}>
      {dates.map((date) => <section key={date} className={`calendar-schedule-day ${date === today() ? 'is-today' : ''} ${date === selectedDate ? 'is-selected' : ''}`}
        onDragOver={(drag) => drag.preventDefault()} onDrop={(drop) => { drop.preventDefault(); handleDrop(date) }}>
        <button className="calendar-schedule-date" type="button" onClick={() => setSelectedDate(date)}><strong>{displayDate(date)}</strong><small>{eventItemsForDate(date).length} events · {taskItemsForDate(date).length} tasks</small></button>
        {eventItemsForDate(date).map((event) => renderEventItem(event))}
        {taskItemsForDate(date).map((task) => renderTaskItem(task))}
        {financeDueDates.filter((rule) => rule.next_due_on === date).map((rule) => <div className="calendar-finance-chip" key={rule.id}>Finance · {rule.title || rule.category}</div>)}
        {!eventItemsForDate(date).length && !taskItemsForDate(date).length && <p className="calendar-day-empty">Nothing scheduled</p>}
      </section>)}
    </div>
  }

  const filteredReminders = pendingReminders.sort((a, b) => (b.delivered_at || b.remind_at).localeCompare(a.delivered_at || a.remind_at))
  const eventStats = {
    total: events.length,
    upcoming: upcomingEvents.filter((event) => event.event_date >= today()).length,
    completed: events.filter((event) => event.status === 'completed').length,
    cancelled: events.filter((event) => event.status === 'cancelled').length,
    tasks: tasks.length,
    done: completedTasks.length,
    overdue: overdueTasks.length,
  }
  const completionRate = eventStats.tasks ? Math.round(eventStats.done / eventStats.tasks * 100) : 0

  return (
    <div className={`workspace-tools calendar-workspace ${settings.theme === 'dark' ? 'is-dark' : ''}`}>
      <div className="page-heading tools-heading">
        <div><div className="date-eyebrow">MY WORKSPACE</div><h1>Calendar</h1><p className="page-subtitle">Plan events, tasks, reminders, and time in one place.</p></div>
        <div className="calendar-heading-actions"><button className="cancel-button" type="button" onClick={exportIcs}>Export ICS</button><button className="save-button" type="button" onClick={() => openNewEvent()}>New event</button></div>
      </div>
      <nav className="calendar-tabs" aria-label="Calendar sections">
        {tabs.filter(([id]) => primaryTabs.has(id)).map(([id, label]) => <button key={id} type="button" className={activeTab === id ? 'is-active' : ''} onClick={() => setActiveTab(id)}>{label}</button>)}
        <label className="calendar-more-tabs">More
          <select aria-label="More calendar sections" value={primaryTabs.has(activeTab) ? '' : activeTab} onChange={(event) => event.target.value && setActiveTab(event.target.value)}>
            <option value="">More options…</option>
            {tabs.filter(([id]) => !primaryTabs.has(id)).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
        </label>
      </nav>
      {loading && <p className="tools-feedback">Loading your calendar…</p>}
      {error && <p className="storage-error" role="alert">{error}</p>}
      {integrationWarning && <p className="calendar-integration-warning" role="status">{integrationWarning}</p>}
      {notice && <p className="calendar-success" role="status">{notice}</p>}

      {activeTab === 'overview' && (
        <>
          <section className="calendar-stat-grid">
            <article><span>Events</span><strong>{eventStats.total}</strong><small>{eventStats.upcoming} upcoming</small></article>
            <article><span>Tasks completed</span><strong>{completionRate}%</strong><small>{eventStats.done} of {eventStats.tasks}</small></article>
            <article className={eventStats.overdue ? 'has-alert' : ''}><span>Overdue tasks</span><strong>{eventStats.overdue}</strong><small>Need attention</small></article>
            <article><span>Reminders</span><strong>{filteredReminders.length}</strong><small>Unread or snoozed</small></article>
          </section>
          <div className="calendar-overview-grid">
            <section className="tools-panel">
              <div className="calendar-panel-heading"><h2>Today’s agenda</h2><button className="text-button" type="button" onClick={() => { setSelectedDate(today()); setActiveTab('calendar'); changeView('day') }}>Open day view</button></div>
              {upcomingEvents.filter((event) => event.event_date === today()).slice(0, 8).map((event) => renderEventItem(event))}
              {todaysTasks.map((task) => renderTaskItem(task))}
              {!upcomingEvents.some((event) => event.event_date === today()) && !todaysTasks.length && <p className="tools-empty">Nothing is scheduled for today.</p>}
              <button className="text-button" type="button" onClick={() => openNewEvent(today())}>Quick add event</button>
              <button className="text-button" type="button" onClick={() => openTask()}>Quick add task</button>
            </section>
            <section className="tools-panel">
              <div className="calendar-panel-heading"><h2>Upcoming</h2><button className="text-button" type="button" onClick={() => { setSelectedDate(today()); setActiveTab('calendar'); changeView('agenda') }}>Open agenda</button></div>
              {upcomingEvents.slice(0, 8).map((event) => <div className="calendar-upcoming-row" key={`${event.id}-${event.occurrence_date}`}><time>{displayDate(event.event_date)} · {formatTime(event.start_time, settings.time_format)}</time>{renderEventItem(event)}</div>)}
              {overdueTasks.length > 0 && <div className="calendar-overdue"><strong>Overdue tasks</strong>{overdueTasks.slice(0, 4).map((task) => renderTaskItem(task))}</div>}
              {!upcomingEvents.length && !overdueTasks.length && <p className="tools-empty">Your upcoming events and deadlines will appear here.</p>}
            </section>
          </div>
        </>
      )}

      {activeTab === 'important' && (
        <section className="tools-panel">
          <div className="calendar-panel-heading"><h2>Important dates</h2><button className="save-button" type="button" onClick={() => { setEventForm({ ...eventDefault(selectedDate, settings), category: 'Important Date' }); setEventTarget(null); setActiveTab('calendar') }}>Add important date</button></div>
          <p className="calendar-help">Birthdays, anniversaries, holidays, and custom dates can repeat yearly.</p>
          {importantEvents.map((event) => <div className="calendar-agenda-row" key={`${event.id}-${event.occurrence_date}`}><time>{displayDate(event.event_date)}<small>{event.category}</small></time>{renderEventItem(event)}</div>)}
          {!importantEvents.length && <p className="tools-empty">Add an event with the Birthday, Anniversary, Holiday, or Important Date category.</p>}
        </section>
      )}

      {activeTab === 'meetings' && (
        <section className="tools-panel">
          <div className="calendar-panel-heading"><h2>Meetings</h2><button className="save-button" type="button" onClick={() => { setEventForm({ ...eventDefault(selectedDate, settings), category: 'Meetings' }); setEventTarget(null); setActiveTab('calendar') }}>Schedule meeting</button></div>
          {meetingEvents.map((event) => <article className="calendar-task-card" key={event.id}>
            <strong>{event.title}</strong><small>{displayDate(event.event_date)} · {formatTime(event.start_time, settings.time_format)} · {event.status}</small>
            {event.location && <small>{event.location}</small>}
            {(event.participants || []).map((person, index) => <small key={`${event.id}-person-${index}`}>{person.name}{person.email ? ` · ${person.email}` : ''} · {person.role} · {person.attendance}</small>)}
            <button className="text-button" type="button" onClick={() => openEvent(event)}>Manage meeting</button>
          </article>)}
          {!meetingEvents.length && <p className="tools-empty">Schedule an event with the Meetings category or add participants.</p>}
        </section>
      )}

      {activeTab === 'calendar' && (
        <>
          <section className="tools-panel calendar-panel">
            <div className="calendar-toolbar calendar-pro-toolbar">
              <button className="cancel-button" type="button" onClick={() => navigateDate(-1)} aria-label="Previous period">‹</button>
              <h2>{titleRange}</h2>
              <button className="cancel-button" type="button" onClick={() => navigateDate(1)} aria-label="Next period">›</button>
              <button className="text-button" type="button" onClick={showToday}>Today</button>
              <select aria-label="Calendar view" value={view} onChange={(event) => changeView(event.target.value)}>{views.map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select>
              <button className="cancel-button" type="button" onClick={() => fileInput.current?.click()}>Import ICS</button>
              <input ref={fileInput} className="calendar-file-input" type="file" accept=".ics,text/calendar" onChange={importIcs} />
            </div>
            <div className="calendar-filters">
              <label>Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Events, locations, people…" /></label>
              <label>Category<select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{categories.filter((category) => category.enabled).map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</select></label>
              <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option>{['scheduled', 'confirmed', 'completed', 'cancelled', 'rescheduled'].map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
              <label>Priority<select value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}><option value="all">All priorities</option>{['critical', 'high', 'medium', 'low'].map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
              <label>Sort<select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}><option value="earliest">Earliest upcoming</option><option value="latest">Latest first</option></select></label>
            </div>
            {renderCalendarGrid()}
          </section>
          <div className="calendar-detail-grid">
            <section className="tools-panel">
              <div className="calendar-panel-heading"><h2>{displayDate(selectedDate, { weekday: 'long', month: 'long', day: 'numeric' })}</h2><button className="text-button" type="button" onClick={() => openNewEvent(selectedDate)}>Add event</button></div>
              {selectedEvents.map((event) => <div className="calendar-event-detail" key={`${event.id}-${event.occurrence_date}`}>
                {renderEventItem(event)}
                <div className="calendar-event-actions"><button className="text-button" type="button" onClick={() => duplicateEvent(event)}>Duplicate</button><button className="delete-task" type="button" onClick={() => deleteEvent(event)} aria-label={`Delete ${event.title}`}>Delete</button></div>
                <p>{event.description}</p><small>{event.category} · {event.priority} · {event.status}{event.location ? ` · ${event.location}` : ''}</small>
                {event.participants?.length > 0 && <small>Participants: {event.participants.map((person) => person.name).join(', ')}</small>}
                {event.attachments?.map((attachment) => <a key={attachment.url} href={attachment.url} target="_blank" rel="noreferrer">{attachment.name}</a>)}
                {(event.recurrence?.frequency || 'none') !== 'none' && <small>{recurrenceDescription(event.recurrence)}</small>}
              </div>)}
              {financeDueDates.filter((rule) => rule.next_due_on === selectedDate).map((rule) => <div className="calendar-finance-chip" key={rule.id}>Budget due · {rule.title || rule.category}</div>)}
              {selectedEvents.length === 0 && !financeDueDates.some((rule) => rule.next_due_on === selectedDate) && <p className="tools-empty">Nothing planned for this day yet.</p>}
              {taskItemsForDate(selectedDate).map((task) => renderTaskItem(task))}
            </section>
            <section className="tools-panel calendar-event-form-panel">
              {eventForm ? (
                <>
                  <div className="calendar-panel-heading"><h2>{eventTarget ? 'Edit event' : 'Create event'}</h2><button className="text-button" type="button" onClick={() => { setEventForm(null); setEventTarget(null); setConflictWarning(null) }}>Close</button></div>
                  <form className="calendar-form" onSubmit={submitEvent}>
                    <label className="calendar-field-wide">Title<input required maxLength={200} name="title" value={eventForm.title} onChange={(event) => setField(setEventForm, event)} placeholder="Event title" /></label>
                    <label>Category<select value={eventForm.category} onChange={(event) => setEventForm((current) => ({ ...current, category: event.target.value, color: categories.find((item) => item.name === event.target.value)?.color || current.color }))}>{categories.filter((category) => category.enabled).map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</select></label>
                    <label>Status<select name="status" value={eventForm.status} onChange={(event) => setField(setEventForm, event)}>{['scheduled', 'confirmed', 'completed', 'cancelled', 'rescheduled'].map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
                    <label>Priority<select name="priority" value={eventForm.priority} onChange={(event) => setField(setEventForm, event)}>{['critical', 'high', 'medium', 'low'].map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
                    <label>Start date<input type="date" required name="event_date" value={eventForm.event_date} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label>Start time<input type="time" name="start_time" disabled={eventForm.all_day} value={eventForm.start_time || ''} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label>End date<input type="date" name="end_date" min={eventForm.event_date} value={eventForm.end_date || eventForm.event_date} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label>End time<input type="time" name="end_time" disabled={eventForm.all_day} value={eventForm.end_time || ''} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label className="calendar-checkbox-label"><input type="checkbox" checked={eventForm.all_day} onChange={(event) => setEventForm((current) => ({ ...current, all_day: event.target.checked }))} />All-day event</label>
                    <label>Location<input name="location" value={eventForm.location || ''} onChange={(event) => setField(setEventForm, event)} placeholder="Location or link" /></label>
                    <label>Color<input type="color" name="color" value={eventForm.color} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label>Time zone<input name="timezone" value={eventForm.timezone || ''} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label className="calendar-field-wide">Description<textarea name="description" rows={3} value={eventForm.description || ''} onChange={(event) => setField(setEventForm, event)} /></label>
                    <label className="calendar-field-wide">Participants <small>One per line: Name, email, role, attendance</small><textarea rows={2} value={eventForm.participants_text || ''} onChange={(event) => setEventForm((current) => ({ ...current, participants_text: event.target.value }))} placeholder={'Name, email@example.com, organizer, invited'} /></label>
                    <label className="calendar-field-wide">Attachment links <small>One URL per line</small><textarea rows={2} value={eventForm.attachments_text || ''} onChange={(event) => setEventForm((current) => ({ ...current, attachments_text: event.target.value }))} placeholder="https://…" /></label>
                    <div className="calendar-field-wide">{renderRecurrence(eventForm, setEventForm)}</div>
                    <div className="calendar-field-wide">{renderReminderChoices(eventForm, setEventForm)}</div>
                    {eventTarget && (eventTarget.record.recurrence?.frequency || 'none') !== 'none' && <label className="calendar-field-wide">Edit scope<select value={editScope} onChange={(event) => setEditScope(event.target.value)}><option value="occurrence">This occurrence only</option><option value="future">This and future occurrences</option><option value="series">Entire series</option></select></label>}
                    {conflictWarning && <div className="calendar-conflict-warning" role="alert"><strong>Schedule conflict</strong><span>This overlaps {conflictWarning.conflicts.map((item) => item.title).join(', ')}. You can still save it.</span><button className="save-button" type="button" disabled={saving} onClick={() => persistEvent(conflictWarning.values)}>Save anyway</button></div>}
                    <div className="calendar-form-actions calendar-field-wide"><button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : eventTarget ? 'Save changes' : 'Create event'}</button>                    {eventTarget && <button className="delete-task" type="button" onClick={() => deleteEvent({ ...eventTarget.record, occurrence_date: eventTarget.occurrenceDate, is_recurring_instance: eventTarget.occurrenceDate !== eventTarget.record.event_date }, editScope)}>Delete</button>}</div>
                  </form>
                </>
              ) : <><h2>Event details</h2><p className="tools-empty">Select an event or add a new one. Drag an event to another date to reschedule it.</p><button className="save-button" type="button" onClick={() => openNewEvent(selectedDate)}>Create event</button></>}
            </section>
          </div>
        </>
      )}

      {activeTab === 'tasks' && (
        <div className="calendar-detail-grid">
          <section className="tools-panel">
            <div className="calendar-panel-heading"><h2>My tasks <span className="task-total">{visibleTasks.length}</span></h2><button className="save-button" type="button" onClick={() => openTask()}>New task</button></div>
            <div className="calendar-filters"><label>Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tasks, notes, assignee…" /></label><label>Status<select value={taskFilter} onChange={(event) => setTaskFilter(event.target.value)}><option value="all">All tasks</option>{['not_started', 'in_progress', 'on_hold', 'completed', 'cancelled'].map((status) => <option key={status} value={status}>{status.replace('_', ' ')}</option>)}</select></label><label>Category<select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{categories.filter((category) => category.enabled).map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</select></label></div>
            <div className="calendar-task-list">{visibleTasks.map((task) => <article className={`calendar-task-card ${task.status === 'completed' ? 'is-completed' : ''}`} key={task.id}>
              <div className="calendar-task-card-head"><label className="calendar-task-check"><input type="checkbox" checked={task.status === 'completed'} onChange={() => toggleTaskStatus(task)} /><strong>{task.title}</strong></label><span className={`calendar-priority priority-${task.priority}`}>{task.priority}</span></div>
              <p>{task.description}</p><small>{task.due_date ? `Due ${displayDate(task.due_date)}${task.start_time ? ` · ${formatTime(task.start_time, settings.time_format)}` : ''}` : 'No deadline'} · {task.status.replace('_', ' ')}{task.assigned_person ? ` · ${task.assigned_person}` : ''}</small>
              {(task.checklist || []).map((item, index) => <label className="calendar-checklist-row" key={item.id || index}><input type="checkbox" checked={item.completed} onChange={() => toggleChecklist(task, index)} />{item.text}</label>)}
              <div className="calendar-event-actions"><button className="text-button" type="button" onClick={() => openTask(task)}>Edit</button><button className="text-button" type="button" onClick={() => duplicateTask(task)}>Duplicate</button><button className="delete-task" type="button" onClick={() => deleteTask(task)}>Delete</button></div>
            </article>)}</div>
            {!visibleTasks.length && <p className="tools-empty">No tasks match these filters.</p>}
          </section>
          {taskForm && <section className="tools-panel">
            <div className="calendar-panel-heading"><h2>{editingTask ? 'Edit task' : 'Create task'}</h2><button className="text-button" type="button" onClick={() => { setTaskForm(null); setEditingTask(null) }}>Close</button></div>
            <form className="calendar-form" onSubmit={saveTask}>
              <label className="calendar-field-wide">Title<input required maxLength={200} value={taskForm.title} onChange={(event) => setTaskForm((current) => ({ ...current, title: event.target.value }))} /></label>
              <label>Category<select value={taskForm.category} onChange={(event) => setTaskForm((current) => ({ ...current, category: event.target.value }))}>{categories.filter((item) => item.enabled).map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>
              <label>Priority<select value={taskForm.priority} onChange={(event) => setTaskForm((current) => ({ ...current, priority: event.target.value }))}>{['critical', 'high', 'medium', 'low'].map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
              <label>Status<select value={taskForm.status} onChange={(event) => setTaskForm((current) => ({ ...current, status: event.target.value }))}>{['not_started', 'in_progress', 'on_hold', 'completed', 'cancelled'].map((status) => <option key={status} value={status}>{status.replace('_', ' ')}</option>)}</select></label>
              <label>Start date<input type="date" value={taskForm.start_date || ''} onChange={(event) => setTaskForm((current) => ({ ...current, start_date: event.target.value }))} /></label>
              <label>Due date<input type="date" value={taskForm.due_date || ''} onChange={(event) => setTaskForm((current) => ({ ...current, due_date: event.target.value }))} /></label>
              <label>Start time<input type="time" value={taskForm.start_time || ''} onChange={(event) => setTaskForm((current) => ({ ...current, start_time: event.target.value }))} /></label>
              <label>Estimated minutes<input type="number" min="1" max="10080" value={taskForm.estimated_duration_minutes || ''} onChange={(event) => setTaskForm((current) => ({ ...current, estimated_duration_minutes: event.target.value }))} /></label>
              <label>Assigned person<input value={taskForm.assigned_person || ''} onChange={(event) => setTaskForm((current) => ({ ...current, assigned_person: event.target.value }))} /></label>
              <label className="calendar-field-wide">Description<textarea rows={2} value={taskForm.description || ''} onChange={(event) => setTaskForm((current) => ({ ...current, description: event.target.value }))} /></label>
              <div className="calendar-field-wide calendar-checklist-editor"><span>Checklist</span>{(taskForm.checklist || []).map((item, index) => <div key={item.id || index}><input type="checkbox" checked={item.completed} onChange={(event) => setTaskForm((current) => ({ ...current, checklist: current.checklist.map((entry, entryIndex) => entryIndex === index ? { ...entry, completed: event.target.checked } : entry) }))} /><input value={item.text} aria-label={`Checklist item ${index + 1}`} onChange={(event) => setTaskForm((current) => ({ ...current, checklist: current.checklist.map((entry, entryIndex) => entryIndex === index ? { ...entry, text: event.target.value } : entry) }))} /><button className="text-button" type="button" onClick={() => setTaskForm((current) => ({ ...current, checklist: current.checklist.filter((_, entryIndex) => entryIndex !== index) }))}>Remove</button></div>)}<button className="text-button" type="button" onClick={() => setTaskForm((current) => ({ ...current, checklist: [...current.checklist, { id: crypto.randomUUID(), text: '', completed: false }] }))}>Add checklist item</button></div>
              <label className="calendar-field-wide">Notes<textarea rows={2} value={taskForm.notes || ''} onChange={(event) => setTaskForm((current) => ({ ...current, notes: event.target.value }))} /></label>
              <div className="calendar-field-wide">{renderRecurrence(taskForm, setTaskForm)}</div>
              <div className="calendar-field-wide">{renderReminderChoices(taskForm, setTaskForm)}</div>
              <button className="save-button calendar-field-wide" type="submit" disabled={saving}>{saving ? 'Saving…' : editingTask ? 'Save task' : 'Create task'}</button>
            </form>
          </section>}
        </div>
      )}

      {activeTab === 'time' && (
        <div className="calendar-detail-grid">
          <section className="tools-panel">
            <div className="calendar-panel-heading"><h2>Time blocks</h2><button className="save-button" type="button" onClick={() => setBlockForm({ title: '', description: '', category: 'Personal', start_at: `${selectedDate}T09:00`, end_at: `${selectedDate}T10:00`, is_break: false })}>Add time block</button></div>
            <p className="calendar-help">Plan focused work, routines, breaks, and available time. Overlaps are warned about but allowed.</p>
            {timeBlockConflicts.length > 0 && <p className="calendar-conflict-warning" role="status">{timeBlockConflicts.length} overlapping time-block pair(s) detected.</p>}
            <div className="calendar-task-list">{blocks.map((block) => <article className="calendar-task-card" key={block.id}>
              <div className="calendar-task-card-head"><strong>{block.title}{block.is_break ? ' · Break' : ''}</strong><span>{displayDate(toLocalDateTime(block.start_at).slice(0, 10))}</span></div>
              <p>{new Date(block.start_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} – {new Date(block.end_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {block.category}</p>
              <small>{block.description}</small>
              <div className="calendar-event-actions"><button className="text-button" type="button" onClick={() => setBlockForm({ ...block, start_at: toLocalDateTime(block.start_at), end_at: toLocalDateTime(block.end_at) })}>Edit</button><button className="delete-task" type="button" onClick={() => deleteTimeBlock(block)}>Delete</button></div>
            </article>)}</div>
            {!blocks.length && <p className="tools-empty">Create a time block to start planning your day.</p>}
          </section>
          {blockForm && <section className="tools-panel"><div className="calendar-panel-heading"><h2>{blockForm.id ? 'Edit time block' : 'New time block'}</h2><button className="text-button" type="button" onClick={() => setBlockForm(null)}>Close</button></div>
            <form className="calendar-form" onSubmit={saveTimeBlock}>
              <label className="calendar-field-wide">Title<input required value={blockForm.title} onChange={(event) => setBlockForm((current) => ({ ...current, title: event.target.value }))} /></label>
              <label>Start<input required type="datetime-local" value={blockForm.start_at} onChange={(event) => setBlockForm((current) => ({ ...current, start_at: event.target.value }))} /></label>
              <label>End<input required type="datetime-local" value={blockForm.end_at} onChange={(event) => setBlockForm((current) => ({ ...current, end_at: event.target.value }))} /></label>
              <label>Category<select value={blockForm.category} onChange={(event) => setBlockForm((current) => ({ ...current, category: event.target.value }))}>{categories.filter((item) => item.enabled).map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>
              <label>Link event<select value={blockForm.event_id || ''} onChange={(event) => setBlockForm((current) => ({ ...current, event_id: event.target.value }))}><option value="">None</option>{events.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
              <label>Link task<select value={blockForm.task_id || ''} onChange={(event) => setBlockForm((current) => ({ ...current, task_id: event.target.value }))}><option value="">None</option>{tasks.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
              <label className="calendar-checkbox-label"><input type="checkbox" checked={blockForm.is_break} onChange={(event) => setBlockForm((current) => ({ ...current, is_break: event.target.checked }))} />Break period</label>
              <label className="calendar-field-wide">Description<textarea value={blockForm.description} onChange={(event) => setBlockForm((current) => ({ ...current, description: event.target.value }))} /></label>
              <button className="save-button calendar-field-wide" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save time block'}</button>
            </form>
          </section>}
        </div>
      )}

      {activeTab === 'recurring' && (
        <section className="tools-panel">
          <h2>Recurring schedules</h2>
          <p className="calendar-help">Occurrences are generated from each series and exceptions are stored separately.</p>
          <div className="calendar-task-list">{events.filter((event) => event.recurrence?.frequency && event.recurrence.frequency !== 'none').map((event) => <article className="calendar-task-card" key={event.id}>
            <strong>{event.title}</strong><small>{event.category} · {displayDate(event.event_date)} · {recurrenceDescription(event.recurrence)}</small><button className="text-button" type="button" onClick={() => openEvent({ ...event, occurrence_date: event.event_date })}>Edit series</button>
          </article>)}
          {tasks.filter((task) => task.recurrence?.frequency && task.recurrence.frequency !== 'none').map((task) => <article className="calendar-task-card" key={task.id}>
            <strong>{task.title}</strong><small>Task · {task.due_date || 'No date'} · {recurrenceDescription(task.recurrence)}</small><button className="text-button" type="button" onClick={() => openTask(task)}>Edit task</button>
          </article>)}</div>
          {!events.some((event) => event.recurrence?.frequency && event.recurrence.frequency !== 'none') && !tasks.some((task) => task.recurrence?.frequency && task.recurrence.frequency !== 'none') && <p className="tools-empty">No recurring schedules yet.</p>}
        </section>
      )}

      {activeTab === 'reminders' && (
        <section className="tools-panel">
          <div className="calendar-panel-heading"><h2>Reminders and notifications</h2><button className="cancel-button" type="button" onClick={enableNotifications}>{reminderPermission === 'granted' ? 'Browser notifications enabled' : 'Enable browser notifications'}</button></div>
          <p className="calendar-help">In-app reminders are checked while the calendar is open. Browser notifications require permission; background delivery requires a configured push service.</p>
          {reminderPermission === 'denied' && <p className="calendar-integration-warning">Browser notifications are blocked in your browser settings.</p>}
          {filteredReminders.map((reminder) => {
            const event = events.find((item) => item.id === reminder.event_id)
            const task = tasks.find((item) => item.id === reminder.task_id)
            return <article className="calendar-task-card" key={reminder.id}>
              <strong>{event?.title || task?.title || 'Calendar reminder'}</strong>
              <small>{reminder.status} · {new Date(reminder.remind_at).toLocaleString()}</small>
              <div className="calendar-event-actions"><button className="text-button" type="button" onClick={() => snoozeReminder(reminder)}>Snooze 10 min</button><button className="text-button" type="button" onClick={() => markReminderRead(reminder)}>Mark read</button></div>
            </article>
          })}
          {!filteredReminders.length && <p className="tools-empty">No unread reminders.</p>}
        </section>
      )}

      {activeTab === 'reports' && (
        <>
          <section className="calendar-stat-grid">
            <article><span>Total events</span><strong>{eventStats.total}</strong><small>{eventStats.completed} completed · {eventStats.cancelled} cancelled</small></article>
            <article><span>Tasks</span><strong>{eventStats.tasks}</strong><small>{eventStats.done} completed</small></article>
            <article><span>Overdue</span><strong>{eventStats.overdue}</strong><small>Incomplete tasks past due</small></article>
            <article><span>Completion</span><strong>{completionRate}%</strong><small>Task completion rate</small></article>
          </section>
          <section className="tools-panel">
            <div className="calendar-panel-heading"><h2>Calendar reports</h2><div><button className="cancel-button" type="button" onClick={exportCsv}>Export CSV</button><button className="save-button" type="button" onClick={() => window.print()}>Print / Save PDF</button></div></div>
            <h3>Events by category</h3>
            <div className="calendar-report-list">{categories.map((category) => {
              const count = events.filter((event) => event.category === category.name).length
              return count ? <div key={category.id}><span>{category.name}</span><i><b style={{ width: `${Math.max(4, count / Math.max(eventStats.total, 1) * 100)}%`, backgroundColor: category.color }} /></i><strong>{count}</strong></div> : null
            })}</div>
            <h3>Time allocation</h3>
            <p>{blocks.reduce((sum, block) => sum + Math.max(0, new Date(block.end_at) - new Date(block.start_at)), 0) / 3600000} total planned hours across time blocks.</p>
          </section>
        </>
      )}

      {activeTab === 'settings' && (
        <div className="calendar-detail-grid">
          <section className="tools-panel"><h2>Calendar preferences</h2>
            <form className="calendar-form" onSubmit={saveSettings}>
              <label>Default view<select value={settingsDraft.default_view} onChange={(event) => setSettingsDraft((current) => ({ ...current, default_view: event.target.value }))}>{views.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
              <label>First day of week<select value={settingsDraft.first_day_of_week} onChange={(event) => setSettingsDraft((current) => ({ ...current, first_day_of_week: event.target.value }))}><option value="0">Sunday</option><option value="1">Monday</option><option value="6">Saturday</option></select></label>
              <label>Time format<select value={settingsDraft.time_format} onChange={(event) => setSettingsDraft((current) => ({ ...current, time_format: event.target.value }))}><option value="12h">12-hour</option><option value="24h">24-hour</option></select></label>
              <label>Time zone<input value={settingsDraft.timezone} onChange={(event) => setSettingsDraft((current) => ({ ...current, timezone: event.target.value }))} /></label>
              <label>Default event duration (minutes)<input type="number" min="5" max="1440" value={settingsDraft.default_event_duration} onChange={(event) => setSettingsDraft((current) => ({ ...current, default_event_duration: event.target.value }))} /></label>
              <label>Default reminder (minutes)<input type="number" min="0" value={settingsDraft.default_reminder_minutes} onChange={(event) => setSettingsDraft((current) => ({ ...current, default_reminder_minutes: event.target.value }))} /></label>
              <label>Working day starts<input type="time" value={settingsDraft.working_hours_start} onChange={(event) => setSettingsDraft((current) => ({ ...current, working_hours_start: event.target.value }))} /></label>
              <label>Working day ends<input type="time" value={settingsDraft.working_hours_end} onChange={(event) => setSettingsDraft((current) => ({ ...current, working_hours_end: event.target.value }))} /></label>
              <label>Theme<select value={settingsDraft.theme} onChange={(event) => setSettingsDraft((current) => ({ ...current, theme: event.target.value }))}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
              <label className="calendar-checkbox-label"><input type="checkbox" checked={settingsDraft.show_weekends} onChange={(event) => setSettingsDraft((current) => ({ ...current, show_weekends: event.target.checked }))} />Show weekends</label>
              <button className="save-button calendar-field-wide" type="submit">Save settings</button>
            </form>
          </section>
          <section className="tools-panel"><h2>Categories</h2>
            <form className="calendar-category-form" onSubmit={saveCategory}><input required maxLength={60} value={categoryForm.name} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} placeholder={categoryForm.id ? 'Edit category' : 'New category'} /><input aria-label="Category color" type="color" value={categoryForm.color} onChange={(event) => setCategoryForm((current) => ({ ...current, color: event.target.value }))} /><input maxLength={4} value={categoryForm.icon} onChange={(event) => setCategoryForm((current) => ({ ...current, icon: event.target.value }))} placeholder="Icon" /><button className="save-button" type="submit">{categoryForm.id ? 'Save' : 'Add'}</button>{categoryForm.id && <button className="text-button" type="button" onClick={() => setCategoryForm({ name: '', color: '#9b84ea', icon: '' })}>Cancel</button>}</form>
            <div className="calendar-category-list">{categories.map((category) => <div key={category.id} className={!category.enabled ? 'is-disabled' : ''}><span><i style={{ backgroundColor: category.color }} />{category.icon} {category.name}</span><button className="text-button" type="button" onClick={() => setCategoryForm({ id: category.id, is_default: category.is_default, name: category.name, color: category.color, icon: category.icon })}>Edit</button><button className="text-button" type="button" onClick={() => toggleCategory(category)}>{category.enabled ? 'Disable' : 'Enable'}</button>{!category.is_default && <button className="delete-task" type="button" onClick={() => deleteCategory(category)} aria-label={`Delete ${category.name}`}>Delete</button>}</div>)}</div>
            <div className="calendar-integration-note"><strong>Import and export</strong><p>Use ICS for calendar file exchange, CSV for reports, or print to save a PDF. Google and Outlook sync require their own OAuth credentials and are not connected yet.</p></div>
          </section>
        </div>
      )}
    </div>
  )
}

export default CalendarWorkspace
