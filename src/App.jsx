import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import { cancelNativeAlarm, isAndroidNativeApp, scheduleNativeAlarm } from './lib/nativeClockAlarm'
import UserProfiles from './UserProfiles.jsx'
import WorkspaceTools from './WorkspaceTools.jsx'
import './App.css'

const categories = ['Personal', 'Work', 'Study']
const priorities = ['Low', 'Medium', 'High']
const workspaceSystems = [
  { id: 'budget', label: 'Budget Tracker', icon: 'budget' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'notepad', label: 'Notepad', icon: 'note' },
  { id: 'flashcards', label: 'Flashcards', icon: 'cards' },
]
const taskColumns = 'id, title, category, priority, due_date, due_time, due_timezone, reminder_device_id, reminder_sent_at, alarm_enabled, completed'
const firedAlarms = new Set()
let reminderAudioContext
let currentDeviceId

function getDeviceId() {
  if (currentDeviceId) return currentDeviceId

  const storedId = window.localStorage.getItem('daylist-push-device-id')
  if (storedId) {
    currentDeviceId = storedId
    return currentDeviceId
  }

  currentDeviceId = window.crypto.randomUUID()
  window.localStorage.setItem('daylist-push-device-id', currentDeviceId)
  return currentDeviceId
}

function decodeBase64Url(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const base64 = (value + padding).replaceAll('-', '+').replaceAll('_', '/')
  return Uint8Array.from(window.atob(base64), (character) => character.charCodeAt(0))
}

async function ensurePushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !window.isSecureContext) {
    throw new Error('Background notifications need the installed app on a secure HTTPS connection.')
  }

  const registration = await navigator.serviceWorker.ready
  const configResponse = await fetch('/api/push-config')
  if (!configResponse.ok) {
    throw new Error('Background notifications are not configured on the deployed app yet.')
  }
  const { publicKey } = await configResponse.json()
  if (!publicKey) throw new Error('Background notifications are not configured on the deployed app yet.')

  const applicationServerKey = decodeBase64Url(publicKey)
  let subscription = await registration.pushManager.getSubscription()
  const currentKey = subscription?.options.applicationServerKey
  const currentKeyBytes = currentKey ? new Uint8Array(currentKey) : null
  const currentKeyMatches = currentKeyBytes?.length === applicationServerKey.length
    && currentKeyBytes.every((byte, index) => byte === applicationServerKey[index])
  if (subscription && !currentKeyMatches) {
    await subscription.unsubscribe()
    subscription = null
  }

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    })
  }

  const response = await fetch('/api/push-subscriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: getDeviceId(), subscription }),
  })
  if (!response.ok) {
    throw new Error('Could not register this phone for background notifications.')
  }
}

async function unlockReminderAudio() {
  if (!window.AudioContext) return false

  try {
    reminderAudioContext ??= new window.AudioContext()
    if (reminderAudioContext.state === 'suspended') {
      await reminderAudioContext.resume()
    }
    return reminderAudioContext.state === 'running'
  } catch (error) {
    console.error('Could not enable reminder sound:', error)
    return false
  }
}

async function playReminderSound() {
  if (!await unlockReminderAudio()) return false

  const context = reminderAudioContext
  const startAt = context.currentTime
  const notes = [659, 784, 988, 659, 784, 988]
  const offsets = [0, 0.24, 0.48, 0.9, 1.14, 1.38]

  notes.forEach((frequency, index) => {
    const start = startAt + offsets[index]
    const oscillator = context.createOscillator()
    const volume = context.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(frequency, start)
    volume.gain.setValueAtTime(0.0001, start)
    volume.gain.exponentialRampToValueAtTime(0.18, start + 0.025)
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.2)
    oscillator.connect(volume)
    volume.connect(context.destination)
    oscillator.start(start)
    oscillator.stop(start + 0.21)
  })
  return true
}

async function showTaskReminder(task) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return

  const options = {
    body: task.title,
    tag: `task-reminder-${task.id}`,
    icon: '/app-icon-192.png',
    badge: '/app-icon-192.png',
    data: { url: '/' },
    silent: false,
    vibrate: [250, 100, 250],
  }
  const registration = 'serviceWorker' in navigator
    ? await navigator.serviceWorker.getRegistration()
    : null

  if (registration?.showNotification) {
    await registration.showNotification('Task reminder', options)
  } else {
    new Notification('Task reminder', options)
  }
}

function todayString() {
  const date = new Date()
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return localDate.toISOString().slice(0, 10)
}

function mapTask(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    priority: row.priority,
    dueDate: row.due_date || '',
    dueTime: row.due_time?.slice(0, 5) || '',
    alarmEnabled: row.alarm_enabled,
    completed: row.completed,
  }
}

function getTaskLoadError(error) {
  if (error.code === '42703') {
    const column = error.message.match(/column tasks\.([a-z_]+) does not exist/i)?.[1]
    return column
      ? `Your Supabase tasks table is missing the "${column}" column. Run the latest supabase/schema.sql in Supabase SQL Editor, then reload this page.`
      : 'Your Supabase tasks table is missing a required column. Run the latest supabase/schema.sql in Supabase SQL Editor, then reload this page.'
  }

  if (error.code === '42P01') {
    return 'The public.tasks table does not exist. Run supabase/schema.sql in Supabase SQL Editor, then reload this page.'
  }

  if (error.code === '42501') {
    return 'Supabase denied access to tasks. Make sure you are signed in as an approved user and have run the latest supabase/schema.sql.'
  }

  return `Could not load tasks: ${error.message}${error.code ? ` (${error.code})` : ''}`
}

function Icon({ name, size = 18 }) {
  const paths = {
    all: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    today: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    upcoming: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01" /></>,
    budget: <><circle cx="12" cy="12" r="9" /><path d="M16 8.5c-.7-.7-1.6-1-3-1-1.7 0-3 .8-3 2s1.3 2 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.3-.3-3-1M13 6v12" /></>,
    note: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></>,
    cards: <><rect x="4" y="4" width="14" height="16" rx="2" /><path d="M8 8h6M8 12h6M8 16h3M8 2h12a2 2 0 0 1 2 2v14" /></>,
    eye: <><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" /><circle cx="12" cy="12" r="2.5" /></>,
    eyeOff: <><path d="m3 3 18 18M10.6 6.2A10.7 10.7 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.1 3.6M6.2 6.2C3.5 8 2 12 2 12s3.6 6 10 6c1 0 1.9-.2 2.8-.5" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>,
    completed: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" /></>,
    people: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    close: <path d="m18 6-12 12M6 6l12 12" />,
    edit: <><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z" /></>,
    install: <><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 17v3h14v-3" /></>,
    admin: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M20 8v6m-3-3h6" /></>,
    logout: <><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6" /><path d="M10 11v5m4-5v5" /></>,
    moon: <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>,
    sparkle: <><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z" /><path d="m19 14 1.2 2.8L23 18l-2.8 1.2L19 22l-1.2-2.8L15 18l2.8-1.2L19 14Z" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

function GirlLogo() {
  return <img className="girl-logo" src="/app-icon-192.png" alt="" aria-hidden="true" />
}

function formatDueDate(date) {
  if (!date) return null
  const due = new Date(`${date}T00:00:00`)
  const today = new Date(`${todayString()}T00:00:00`)
  const difference = Math.round((due - today) / 86400000)
  if (difference === 0) return 'Today'
  if (difference === 1) return 'Tomorrow'
  return due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function formatDueTime(time) {
  if (!time) return null
  const [hours, minutes] = time.split(':').map(Number)
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })
}

function getInstallInstructions() {
  const isAppleMobile = /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isLocalAddress = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)

  if (!window.isSecureContext) {
    return 'This address is not secure for app installation. Deploy the app to an HTTPS website, then open that HTTPS link on your phone. A computer’s localhost or 127.0.0.1 address only works on that computer; a phone needs the deployed website address.'
  }

  if (import.meta.env.DEV && isLocalAddress) {
    return 'This is the local development version, which is not configured for phone installation. Deploy the production app to an HTTPS website, then open that HTTPS link on your phone.'
  }

  if (isAppleMobile) {
    return 'In Safari, tap Share, scroll down, then choose Add to Home Screen.'
  }
  if (/android/i.test(navigator.userAgent)) {
    return 'Open this page in Chrome, tap the menu (⋮), then choose Install app or Add to Home screen.'
  }
  return 'Open your browser menu and choose Install app or Add to Home screen. Installation is available when this site is served over HTTPS.'
}

function getSavedTheme() {
  try {
    const savedTheme = localStorage.getItem('stellas-todo-theme')
    return savedTheme === 'red' || savedTheme === 'pink' ? 'red' : 'blue'
  } catch (error) {
    console.error('Could not read the saved theme:', error)
    return 'blue'
  }
}

function App() {
  const [tasks, setTasks] = useState([])
  const [theme, setTheme] = useState(getSavedTheme)
  const [tasksLoading, setTasksLoading] = useState(false)
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [profileError, setProfileError] = useState('')
  const [profileLoadAttempt, setProfileLoadAttempt] = useState(0)
  const [authLoading, setAuthLoading] = useState(Boolean(supabase))
  const [authMode, setAuthMode] = useState('signin')
  const [authForm, setAuthForm] = useState({
    email: '',
    username: '',
    displayName: '',
    birthday: '',
    password: '',
    confirmPassword: '',
  })
  const [showPassword, setShowPassword] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [authMessage, setAuthMessage] = useState('')
  const [adminUsers, setAdminUsers] = useState([])
  const [adminLoading, setAdminLoading] = useState(false)
  const [adminHasLoaded, setAdminHasLoaded] = useState(false)
  const [adminError, setAdminError] = useState('')
  const [adminNotice, setAdminNotice] = useState('')
  const [adminActionUserId, setAdminActionUserId] = useState(null)
  const [adminSearch, setAdminSearch] = useState('')
  const [adminStatusFilter, setAdminStatusFilter] = useState('all')
  const [showAdmin, setShowAdmin] = useState(false)
  const [installPrompt, setInstallPrompt] = useState(() => window.__daylistInstallPrompt || null)
  const [isInstalled, setIsInstalled] = useState(() => (
    window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  ))
  const [showInstallHelp, setShowInstallHelp] = useState(false)
  const [activeView, setActiveView] = useState('All tasks')
  const [activeSystem, setActiveSystem] = useState(null)
  const [activeCategory, setActiveCategory] = useState(null)
  const [search, setSearch] = useState('')
  const [isAdding, setIsAdding] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState(null)
  const [isSavingTasks, setIsSavingTasks] = useState(false)
  const [isDeletingAll, setIsDeletingAll] = useState(false)
  const [appError, setAppError] = useState('')
  const [activeReminder, setActiveReminder] = useState(null)
  const [newTask, setNewTask] = useState({
    title: '',
    category: 'Personal',
    priority: 'Medium',
    dueDate: todayString(),
    dueTime: '',
    alarmEnabled: false,
  })
  const sessionUserId = session?.user?.id
  const sessionUserEmail = session?.user?.email ?? ''
  const sessionUserMetadata = session?.user?.user_metadata

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const themeColor = document.querySelector('meta[name="theme-color"]')
    if (themeColor) themeColor.content = theme === 'red' ? '#bd6873' : '#6384b0'

    try {
      localStorage.setItem('stellas-todo-theme', theme)
    } catch (error) {
      console.error('Could not save the selected theme:', error)
    }
  }, [theme])

  useEffect(() => {
    function handleBeforeInstallPrompt(event) {
      event.preventDefault()
      window.__daylistInstallPrompt = event
      setInstallPrompt(event)
    }

    function handleAppInstalled() {
      setIsInstalled(true)
      window.__daylistInstallPrompt = null
      setInstallPrompt(null)
      setShowInstallHelp(false)
    }

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
    window.addEventListener('appinstalled', handleAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
      window.removeEventListener('appinstalled', handleAppInstalled)
    }
  }, [])

  useEffect(() => {
    if (!showInstallHelp) return undefined

    function handleEscape(event) {
      if (event.key === 'Escape') setShowInstallHelp(false)
    }

    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [showInstallHelp])

  useEffect(() => {
    if (!supabase) return undefined

    let isCurrent = true
    async function loadSession() {
      try {
        const { data, error } = await supabase.auth.getSession()
        if (!isCurrent) return
        if (error) console.error('Could not read session:', error)
        setSession(data.session ?? null)
      } finally {
        if (isCurrent) setAuthLoading(false)
      }
    }

    loadSession()
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setAuthLoading(false)
      if (!nextSession) {
        setProfile(null)
        setProfileError('')
        setTasks([])
        setTasksLoading(false)
        setAdminUsers([])
        setAdminHasLoaded(false)
        setShowAdmin(false)
      }
    })

    return () => {
      isCurrent = false
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!supabase) return undefined
    const userId = sessionUserId
    const userEmail = sessionUserEmail
    if (!userId) return undefined

    let isCurrent = true
    async function loadProfile() {
      setProfile(null)
      setProfileError('')
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, username, display_name, birthday, role, status')
        .eq('id', userId)
        .maybeSingle()

      if (!isCurrent) return
      if (error) {
        console.error('Could not load profile:', error)
        setProfileError('Could not load your account profile. Check that the latest supabase/schema.sql has been applied, then try again.')
        return
      }
      if (data) {
        setProfile(data)
      } else {
        const username = sessionUserMetadata?.username || `user_${userId.slice(0, 8)}`
        const fallback = {
          id: userId,
          email: userEmail,
          username,
          display_name: sessionUserMetadata?.display_name || username,
          birthday: sessionUserMetadata?.birthday || null,
          role: 'user',
          status: 'pending',
        }
        const { data: inserted, error: insertError } = await supabase
          .from('profiles')
          .insert(fallback)
          .select('id, email, username, display_name, birthday, role, status')
          .single()

        if (!isCurrent) return
        if (insertError) {
          console.error('Could not create missing profile:', insertError)
          setProfileError('Could not create your account profile. Check that the latest supabase/schema.sql has been applied, then try again.')
          return
        }
        setProfile(inserted)
      }
    }

    loadProfile()
    return () => { isCurrent = false }
  }, [sessionUserId, sessionUserEmail, sessionUserMetadata, profileLoadAttempt])

  useEffect(() => {
    if (!supabase) return undefined
    if (!sessionUserId || profile?.status !== 'approved') {
      return undefined
    }

    let isCurrent = true
    async function loadTasks() {
      // Yield once so the loading state update is not coupled to the effect's render.
      await Promise.resolve()
      if (!isCurrent) return
      setTasksLoading(true)
      try {
        const { data, error } = await supabase
          .from('tasks')
          .select(taskColumns)
          .order('created_at', { ascending: false })

        if (!isCurrent) return
        if (error) {
          console.error('Could not load Supabase tasks:', error)
          setAppError(getTaskLoadError(error))
        } else {
          setTasks(data.map(mapTask))
          setAppError('')
        }
      } catch (error) {
        if (!isCurrent) return
        console.error('Could not connect to Supabase:', error)
        setAppError('Could not connect to Supabase. Check your connection and project settings.')
      } finally {
        if (isCurrent) setTasksLoading(false)
      }
    }

    loadTasks()
    return () => {
      isCurrent = false
    }
  }, [sessionUserId, profile?.status])

  useEffect(() => {
    if (isAndroidNativeApp()) return undefined

    const timers = []
    const tasksWithAlarms = tasks.filter((task) => (
      task.alarmEnabled
      && !task.completed
      && task.dueDate
      && task.dueTime
      && !firedAlarms.has(`${task.id}-${task.dueDate}-${task.dueTime}`)
    ))

    tasksWithAlarms.forEach((task) => {
      const dueAt = new Date(`${task.dueDate}T${task.dueTime}`).getTime()
      if (!Number.isFinite(dueAt) || dueAt <= Date.now()) return

      const alarmKey = `${task.id}-${task.dueDate}-${task.dueTime}`
      const timer = { id: null }
      const showReminder = async () => {
        const remaining = dueAt - Date.now()
        if (remaining > 0) {
          timer.id = window.setTimeout(showReminder, Math.min(remaining, 2 ** 31 - 1))
          return
        }
        if (firedAlarms.has(alarmKey)) return
        firedAlarms.add(alarmKey)
        setActiveReminder(task)

        try {
          const played = await playReminderSound()
          if (!played) {
            setAppError('Reminder is showing, but sound is blocked. Tap “Test sound” once to enable audio in this browser.')
          }
        } catch (error) {
          console.error('Could not play task reminder sound:', error)
        }
        try {
          await showTaskReminder(task)
        } catch (error) {
          console.error('Could not show task reminder notification:', error)
          setAppError('Could not show a task reminder. Check notification permission in your browser settings.')
        }
      }

      timer.id = window.setTimeout(showReminder, Math.min(dueAt - Date.now(), 2 ** 31 - 1))
      timers.push(timer)
    })

    return () => timers.forEach(({ id }) => window.clearTimeout(id))
  }, [tasks])

  const counts = useMemo(() => ({
    today: tasks.filter((task) => !task.completed && task.dueDate === todayString()).length,
    upcoming: tasks.filter((task) => !task.completed && task.dueDate > todayString()).length,
    all: tasks.filter((task) => !task.completed).length,
    completed: tasks.filter((task) => task.completed).length,
  }), [tasks])

  const filteredTasks = useMemo(() => {
    const query = search.trim().toLowerCase()
    return tasks
      .filter((task) => {
        if (activeView === 'Today' && (task.completed || task.dueDate !== todayString())) return false
        if (activeView === 'Upcoming' && (task.completed || !task.dueDate || task.dueDate <= todayString())) return false
        if (activeView === 'Completed' && !task.completed) return false
        if (activeView === 'All tasks' && task.completed) return false
        if (activeCategory && task.category !== activeCategory) return false
        if (query && !task.title.toLowerCase().includes(query)) return false
        return true
      })
      .sort((a, b) => {
        if (a.completed !== b.completed) return Number(a.completed) - Number(b.completed)
        if (!a.dueDate) return 1
        if (!b.dueDate) return -1
        return a.dueDate.localeCompare(b.dueDate)
      })
  }, [activeView, activeCategory, search, tasks])

  const completedCount = tasks.filter((task) => task.completed).length
  const progress = tasks.length ? Math.round((completedCount / tasks.length) * 100) : 0
  const newTaskCount = newTask.title.split(/\r?\n/).filter((title) => title.trim()).length
  const isEditingTask = editingTaskId !== null
  const supportsAndroidClockAlarms = isAndroidNativeApp()
  const heading = activeSystem
    ? workspaceSystems.find((system) => system.id === activeSystem)?.label
    : activeCategory || activeView

  function startAddingTask() {
    setActiveSystem(null)
    setEditingTaskId(null)
    setNewTask({
      title: '',
      category: 'Personal',
      priority: 'Medium',
      dueDate: todayString(),
      dueTime: '',
      alarmEnabled: false,
    })
    setIsAdding(true)
  }

  function startEditingTask(task) {
    setEditingTaskId(task.id)
    setNewTask({
      title: task.title,
      category: task.category,
      priority: task.priority,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      alarmEnabled: task.alarmEnabled,
    })
    setIsAdding(true)
  }

  function closeTaskForm() {
    setIsAdding(false)
    setEditingTaskId(null)
  }

  async function handleAlarmChange(enabled) {
    if (!enabled) {
      setNewTask((current) => ({ ...current, alarmEnabled: false }))
      return
    }

    try {
      await unlockReminderAudio()
      setNewTask((current) => ({ ...current, alarmEnabled: true }))
      setAppError('')

      if (supportsAndroidClockAlarms) return

      if (typeof Notification !== 'undefined') {
        let permission = Notification.permission
        if (permission === 'default') permission = await Notification.requestPermission()
        if (permission === 'granted') {
          try {
            await ensurePushSubscription()
          } catch (error) {
            console.error('Could not register background notifications:', error)
            setAppError(`Alarm enabled while the app is open. Background notifications are unavailable: ${error.message}`)
          }
        } else {
          setAppError('Alarm sound works while the app is open. Allow notifications in browser settings for alerts while the screen is locked.')
        }
      }
    } catch (error) {
      console.error('Could not enable task notifications:', error)
      setAppError(error.message || 'Could not enable notifications. Check your browser settings and try again.')
    }
  }

  async function testReminderSound() {
    const played = await playReminderSound()
    setAppError(played
      ? 'Alarm sound test played.'
      : 'This browser could not play the test sound. Check device media volume and browser audio settings.')
  }

  function selectView(view) {
    setActiveView(view)
    setActiveSystem(null)
    setActiveCategory(null)
  }

  function selectSystem(system) {
    setActiveSystem(system)
    setActiveCategory(null)
  }

  async function handleInstallClick() {
    const prompt = installPrompt || window.__daylistInstallPrompt
    if (!prompt) {
      setShowInstallHelp(true)
      return
    }

    try {
      await prompt.prompt()
      const { outcome } = await prompt.userChoice
      if (outcome === 'accepted') setIsInstalled(true)
      window.__daylistInstallPrompt = null
      setInstallPrompt(null)
    } catch (error) {
      console.error('Could not show the app install prompt:', error)
      window.__daylistInstallPrompt = null
      setInstallPrompt(null)
      setShowInstallHelp(true)
    }
  }

  async function addTask(event) {
    event.preventDefault()
    const titles = (isEditingTask ? [newTask.title.replace(/\s*\r?\n\s*/g, ' ')] : newTask.title.split(/\r?\n/))
      .map((title) => title.trim())
      .filter(Boolean)
    if (!titles.length || !supabase || isSavingTasks) return
    let pushRegistrationError = null
    let pushRegistered = false
    if (newTask.alarmEnabled && !supportsAndroidClockAlarms) {
      try {
        await ensurePushSubscription()
        pushRegistered = true
      } catch (error) {
        console.error('Could not register this device for task alarms:', error)
        pushRegistrationError = error
      }
    }

    setIsSavingTasks(true)
    try {
      const values = {
        category: newTask.category,
        priority: newTask.priority,
        due_date: newTask.dueDate || null,
        due_time: newTask.dueTime || null,
        due_timezone: newTask.alarmEnabled ? Intl.DateTimeFormat().resolvedOptions().timeZone : null,
        reminder_device_id: newTask.alarmEnabled && pushRegistered ? getDeviceId() : null,
        reminder_sent_at: null,
        alarm_enabled: newTask.alarmEnabled,
      }
      const result = isEditingTask
        ? await supabase.from('tasks').update({ ...values, title: titles[0] }).eq('id', editingTaskId).select(taskColumns).single()
        : await supabase
          .from('tasks')
          .insert(titles.map((title) => ({
            title,
            ...values,
          })))
          .select(taskColumns)
      const { data, error } = result

      if (error) {
        console.error(`Could not ${isEditingTask ? 'update' : 'create'} Supabase tasks:`, error)
        setAppError(`Could not ${isEditingTask ? 'update the task' : 'create the tasks'}. Please try again.`)
        return
      }

      let nativeAlarmError = null
      if (supportsAndroidClockAlarms) {
        const savedRows = isEditingTask ? [data] : data
        for (const row of savedRows) {
          try {
            if (newTask.alarmEnabled) {
              await scheduleNativeAlarm({
                taskId: row.id,
                date: row.due_date,
                time: row.due_time?.slice(0, 5),
                message: row.title,
              })
            } else if (isEditingTask) {
              await cancelNativeAlarm({ taskId: row.id })
            }
          } catch (error) {
            console.error('Could not update the Android task alarm:', error)
            nativeAlarmError ??= error
          }
        }
      }

      if (isEditingTask) {
        setTasks((current) => current.map((task) => task.id === editingTaskId ? mapTask(data) : task))
      } else {
        setTasks((current) => [...data.map(mapTask), ...current])
      }
      setAppError(nativeAlarmError
        ? `Task saved, but its Android alarm could not be scheduled: ${nativeAlarmError.message || 'check notification and exact-alarm access in Android settings.'}`
        : supportsAndroidClockAlarms && newTask.alarmEnabled
          ? `Task saved. Android will send a one-time audible alert at ${newTask.dueTime} on ${newTask.dueDate}, even without an internet connection.`
          : pushRegistrationError
            ? `Task saved. Its alarm will notify while the app is open. Background notifications are unavailable: ${pushRegistrationError.message}`
            : '')
      closeTaskForm()
      setNewTask({
        title: '',
        category: 'Personal',
        priority: 'Medium',
        dueDate: todayString(),
        dueTime: '',
        alarmEnabled: false,
      })
      setActiveView('All tasks')
      setActiveCategory(null)
    } catch (error) {
      console.error(`Could not ${isEditingTask ? 'update' : 'create'} Supabase tasks:`, error)
      setAppError(`Could not ${isEditingTask ? 'update the task' : 'create the tasks'}. Please try again.`)
    } finally {
      setIsSavingTasks(false)
    }
  }

  async function toggleTask(id) {
    if (!supabase) return
    const task = tasks.find((item) => item.id === id)
    if (!task) return

    const { data, error } = await supabase
      .from('tasks')
      .update({ completed: !task.completed })
      .eq('id', id)
      .select(taskColumns)
      .single()

    if (error) {
      console.error('Could not update Supabase task:', error)
      setAppError('Could not update the task. Please try again.')
      return
    }

    setTasks((current) => current.map((item) => item.id === id ? mapTask(data) : item))
    if (supportsAndroidClockAlarms && task.alarmEnabled) {
      try {
        if (data.completed) {
          await cancelNativeAlarm({ taskId: id })
        } else {
          await scheduleNativeAlarm({
            taskId: id,
            date: task.dueDate,
            time: task.dueTime,
            message: task.title,
          })
        }
      } catch (error) {
        console.error('Could not update the toggled task alarm:', error)
        setAppError(`Task updated, but its Android alarm could not be updated: ${error.message}`)
        return
      }
    }
    setAppError('')
  }

  async function deleteTask(id) {
    if (!supabase) return
    const { error } = await supabase.from('tasks').delete().eq('id', id)
    if (error) {
      console.error('Could not delete Supabase task:', error)
      setAppError('Could not delete the task. Please try again.')
      return
    }
    if (supportsAndroidClockAlarms) {
      try {
        await cancelNativeAlarm({ taskId: id })
      } catch (error) {
        console.error('Could not cancel the deleted task alarm:', error)
        setAppError(`Task deleted, but its Android alarm could not be cancelled: ${error.message}`)
        setTasks((current) => current.filter((task) => task.id !== id))
        return
      }
    }
    setTasks((current) => current.filter((task) => task.id !== id))
    setAppError('')
  }

  async function clearCompleted() {
    if (!supabase) return
    const { error } = await supabase
      .from('tasks')
      .delete()
      .eq('completed', true)
    if (error) {
      console.error('Could not clear completed Supabase tasks:', error)
      setAppError('Could not clear completed tasks. Please try again.')
      return
    }
    let androidAlarmError = null
    if (supportsAndroidClockAlarms) {
      const completedAlarmTasks = tasks.filter((task) => task.completed && task.alarmEnabled)
      try {
        await Promise.all(completedAlarmTasks.map(({ id }) => cancelNativeAlarm({ taskId: id })))
      } catch (error) {
        console.error('Could not cancel alarms for cleared tasks:', error)
        androidAlarmError = error
      }
    }
    setTasks((current) => current.filter((task) => !task.completed))
    setAppError(androidAlarmError
      ? `Tasks cleared, but an Android alarm could not be cancelled: ${androidAlarmError.message}`
      : '')
  }

  async function deleteAllTasks() {
    if (!supabase || !tasks.length || isDeletingAll) return
    if (!window.confirm(`Delete all ${tasks.length} tasks? This cannot be undone.`)) return

    setIsDeletingAll(true)
    try {
      const { error } = await supabase
        .from('tasks')
        .delete()
        .not('id', 'is', null)

      if (error) {
        console.error('Could not delete all Supabase tasks:', error)
        setAppError('Could not delete all tasks. Please try again.')
        return
      }

      let androidAlarmError = null
      if (supportsAndroidClockAlarms) {
        try {
          await Promise.all(tasks.filter((task) => task.alarmEnabled).map(({ id }) => cancelNativeAlarm({ taskId: id })))
        } catch (error) {
          console.error('Could not cancel alarms for deleted tasks:', error)
          androidAlarmError = error
        }
      }
      setTasks([])
      setAppError(androidAlarmError
        ? `Tasks deleted, but an Android alarm could not be cancelled: ${androidAlarmError.message}`
        : '')
    } catch (error) {
      console.error('Could not delete all Supabase tasks:', error)
      setAppError('Could not delete all tasks. Please try again.')
    } finally {
      setIsDeletingAll(false)
    }
  }

  async function handleAuthSubmit(event) {
    event.preventDefault()
    if (!supabase || authBusy) return
    setAuthBusy(true)
    setAuthMessage('')
    setAppError('')

    try {
      const email = authForm.email.trim()
      if (authMode === 'admin') {
        const response = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: authForm.username.trim().toLowerCase(),
            password: authForm.password,
          }),
        })
        if (!response.headers.get('content-type')?.includes('application/json')) {
          throw new Error('Admin sign-in service is unavailable. Run with Vercel dev or deploy the latest server routes.')
        }
        const result = await response.json()
        if (!response.ok || !result.session) {
          throw new Error(result.error || 'Could not sign in to the admin account.')
        }

        const { error } = await supabase.auth.setSession({
          access_token: result.session.access_token,
          refresh_token: result.session.refresh_token,
        })
        if (error) throw error
        setShowAdmin(true)
        setAdminSearch('')
        setAdminStatusFilter('all')
        setAdminNotice('')
        setAuthMessage('')
      } else if (authMode === 'signup') {
        if (authForm.password !== authForm.confirmPassword) {
          throw new Error('Passwords do not match.')
        }

        const { data, error } = await supabase.auth.signUp({
          email: email.toLowerCase(),
          password: authForm.password,
          options: {
            data: {
              username: authForm.username.trim().toLowerCase(),
              display_name: authForm.displayName.trim(),
              birthday: authForm.birthday,
            },
          },
        })
        if (error) throw error
        if (!data.session) {
          setAuthMessage('Account created, but Supabase email confirmation is enabled. Confirm your email before signing in, or disable Confirm email in Supabase Authentication settings.')
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.toLowerCase(),
          password: authForm.password,
        })
        if (error) throw error
        setAuthMessage('')
      }
    } catch (error) {
      console.error('Authentication failed:', error)
      const errorMessage = error.message || 'Authentication failed. Please try again.'
      const isFetchFailure = /failed to fetch|fetch failed|networkerror|load failed/i.test(errorMessage)
      setAuthMessage(isFetchFailure
        ? 'Could not reach Supabase Auth. Check your internet connection and make sure VITE_SUPABASE_URL and its publishable key belong to the same active Supabase project. Restart the local dev server after changing .env, or redeploy after changing Vercel environment variables.'
        : errorMessage)
    } finally {
      setAuthBusy(false)
    }
  }

  async function handleSignOut() {
    if (!supabase) return
    await supabase.auth.signOut()
    setTasks([])
    setProfile(null)
    setProfileError('')
    setAdminUsers([])
    setAdminHasLoaded(false)
    setShowAdmin(false)
    setAuthMode('signin')
    setAppError('')
    setAuthMessage('')
  }

  const loadAdminUsers = useCallback(async () => {
    if (!supabase || profile?.role !== 'admin') return
    setAdminLoading(true)
    setAdminError('')
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, username, display_name, role, status, created_at')
        .order('created_at', { ascending: false })
      if (error) throw error
      setAdminUsers(data || [])
    } catch (error) {
      console.error('Could not load users:', error)
      setAdminError('Could not load users. Make sure the latest supabase/schema.sql has been applied.')
    } finally {
      setAdminLoading(false)
      setAdminHasLoaded(true)
    }
  }, [profile?.role])

  async function performAdminAction(action, userId, value) {
    if (!supabase || !session?.access_token || adminActionUserId) return

    const target = adminUsers.find((user) => user.id === userId)
    if (!target) return
    if (action === 'delete-user' && !window.confirm(`Permanently delete ${target.email || 'this account'}? This cannot be undone.`)) return

    setAdminActionUserId(userId)
    setAdminError('')
    setAdminNotice('')
    try {
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action,
          userId,
          ...(action === 'update-role' ? { role: value } : {}),
          ...(action === 'update-status' ? { status: value } : {}),
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not complete the user action.')

      if (action === 'delete-user') {
        setAdminUsers((current) => current.filter((user) => user.id !== userId))
        setAdminNotice(`${target.email || 'Account'} was deleted.`)
      } else {
        setAdminUsers((current) => current.map((user) => user.id === userId
          ? { ...user, ...(action === 'update-role' ? { role: value } : { status: value }) }
          : user))
        setAdminNotice(`${target.email || 'Account'} updated.`)
      }
    } catch (error) {
      console.error('Could not perform admin user action:', error)
      setAdminError(error.message || 'Could not complete the user action.')
    } finally {
      setAdminActionUserId(null)
    }
  }

  useEffect(() => {
    if (!showAdmin || profile?.role !== 'admin' || profile.status !== 'approved') return
    const timer = window.setTimeout(() => {
      void loadAdminUsers()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [showAdmin, loadAdminUsers, profile?.id, profile?.role, profile?.status])

  async function openAdmin() {
    setShowAdmin(true)
    setAdminSearch('')
    setAdminStatusFilter('all')
    setAdminNotice('')
  }

  const filteredAdminUsers = adminUsers.filter((user) => {
    const query = adminSearch.trim().toLowerCase()
    const matchesSearch = [user.email, user.username, user.display_name]
      .some((value) => (value || '').toLowerCase().includes(query))
    return matchesSearch && (adminStatusFilter === 'all' || user.status === adminStatusFilter)
  })

  const adminUserManager = (
    <>
      <p className="install-instructions admin-lead">Approve accounts, manage access and roles, or remove users.</p>
      {adminError && <p className="auth-message admin-error" role="status">{adminError}</p>}
      {adminNotice && <p className="auth-message admin-notice" role="status">{adminNotice}</p>}
      {adminActionUserId && <p className="admin-empty" role="status">Updating account…</p>}
      <div className="admin-filters">
        <input
          type="search"
          placeholder="Search by name, username, or email"
          value={adminSearch}
          onChange={(event) => setAdminSearch(event.target.value)}
          aria-label="Search users by name, username, or email"
        />
        <select
          value={adminStatusFilter}
          onChange={(event) => setAdminStatusFilter(event.target.value)}
          aria-label="Filter users by status"
        >
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="suspended">Suspended</option>
        </select>
      </div>
      {adminLoading || !adminHasLoaded ? (
        <p className="admin-empty">Loading users…</p>
      ) : adminUsers.length === 0 ? (
        <p className="admin-empty">No users found yet.</p>
      ) : filteredAdminUsers.length === 0 ? (
        <p className="admin-empty">No users match these filters.</p>
      ) : (
        <div className="admin-user-list">
          {filteredAdminUsers.map((user) => (
            <div className="admin-user-row" key={user.id} aria-busy={adminActionUserId === user.id}>
              <div className="admin-user-main">
                <strong>{user.display_name || user.username || user.email || 'No name'}</strong>
                <span className="admin-user-meta">
                  <span className="admin-role">@{user.username}</span>
                  <span className="admin-role">{user.email}</span>
                  <span className={`status-pill status-${user.status}`}>{user.status}</span>
                  <span className="admin-role">{user.role}</span>
                </span>
              </div>
              <div className="admin-user-actions" aria-label={`Actions for ${user.email || 'user'}`}>
                {!['approved', 'suspended'].includes(user.status) && <button type="button" className="admin-action approve" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-status', user.id, 'approved')}>Approve</button>}
                {user.status === 'approved' && <button type="button" className="admin-action pending" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-status', user.id, 'suspended')}>Suspend</button>}
                {user.status === 'suspended' && <button type="button" className="admin-action approve" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-status', user.id, 'approved')}>Reinstate</button>}
                {!['rejected', 'suspended'].includes(user.status) && <button type="button" className="admin-action reject" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-status', user.id, 'rejected')}>Reject</button>}
                {!['pending', 'suspended'].includes(user.status) && <button type="button" className="admin-action pending" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-status', user.id, 'pending')}>Set pending</button>}
                {user.role === 'admin'
                  ? <button type="button" className="admin-action pending" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('update-role', user.id, 'user')}>Make user</button>
                  : <button type="button" className="admin-action approve" disabled={Boolean(adminActionUserId)} onClick={() => performAdminAction('update-role', user.id, 'admin')}>Make admin</button>}
                <button type="button" className="admin-action reject" disabled={Boolean(adminActionUserId) || user.id === session.user.id} onClick={() => performAdminAction('delete-user', user.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <button className="install-done" type="button" onClick={loadAdminUsers} disabled={adminLoading || Boolean(adminActionUserId)}>Refresh</button>
    </>
  )

  if (!supabase) {
    return (
      <main className="setup-page">
        <section className="setup-card">
          <div className="setup-brand"><span className="brand-mark"><GirlLogo /></span><span>Stella's To-Do-Lists</span></div>
          <h1>Connect Supabase</h1>
          <p>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in your root .env file, then restart the dev server.</p>
        </section>
      </main>
    )
  }

  if (authLoading) {
    return (
      <main className="setup-page">
        <section className="setup-card setup-loading">
          <div className="brand-mark"><GirlLogo /></div>
          <p>Loading…</p>
        </section>
      </main>
    )
  }

  if (!session) {
    return (
      <main className="setup-page">
        <section className="setup-card auth-card">
          <div className="setup-brand"><span className="brand-mark"><GirlLogo /></span><span>Stella's To-Do-Lists</span></div>
          <p className="auth-eyebrow">{authMode === 'admin' ? 'ADMIN PORTAL' : authMode === 'signin' ? 'WELCOME BACK' : 'CREATE ACCOUNT'}</p>
          <h1>{authMode === 'admin' ? 'Admin sign in' : authMode === 'signin' ? 'Sign in' : 'Sign up'}</h1>
          <p className="auth-lead">
            {authMode === 'admin'
              ? 'Use your admin username and password to manage accounts.'
              : authMode === 'signin'
                ? 'Sign in with your email and password.'
                : 'Create your account. An admin must approve new accounts before app access.'}
          </p>
          <form className="auth-form" onSubmit={handleAuthSubmit}>
            {authMode === 'signup' && (
              <>
                <label className="auth-field">
                  <span>Email</span>
                  <input type="email" autoComplete="email" required value={authForm.email} onChange={(e) => setAuthForm((current) => ({ ...current, email: e.target.value }))} placeholder="you@example.com" />
                </label>
                <label className="auth-field">
                  <span>Username</span>
                  <input type="text" autoComplete="username" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" title="Use 3–24 letters, numbers, or underscores." value={authForm.username} onChange={(e) => setAuthForm((current) => ({ ...current, username: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24) }))} placeholder="Choose a username" />
                </label>
                <label className="auth-field">
                  <span>Display name</span>
                  <input type="text" autoComplete="name" required maxLength={60} value={authForm.displayName} onChange={(e) => setAuthForm((current) => ({ ...current, displayName: e.target.value }))} placeholder="Your name" />
                </label>
                <label className="auth-field">
                  <span>Birthday</span>
                  <input type="date" autoComplete="bday" required max={todayString()} value={authForm.birthday} onChange={(e) => setAuthForm((current) => ({ ...current, birthday: e.target.value }))} />
                </label>
              </>
            )}
            {authMode === 'signin' && (
              <label className="auth-field">
                <span>Email</span>
                <input type="email" autoComplete="email" required value={authForm.email} onChange={(e) => setAuthForm((current) => ({ ...current, email: e.target.value }))} placeholder="you@example.com" />
              </label>
            )}
            {authMode === 'admin' && (
              <label className="auth-field">
                <span>Admin username</span>
                <input
                  type="text"
                  autoComplete="username"
                  required
                  minLength={3}
                  maxLength={24}
                  pattern="[A-Za-z0-9_]+"
                  value={authForm.username}
                  onChange={(event) => setAuthForm((current) => ({
                    ...current,
                    username: event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24),
                  }))}
                  placeholder="Your admin username"
                />
              </label>
            )}
            <label className="auth-field">
              <span>Password</span>
              <div className="password-input-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={authMode !== 'signup' ? 'current-password' : 'new-password'}
                  required
                  minLength={authMode === 'signup' ? 6 : undefined}
                  value={authForm.password}
                  onChange={(e) => setAuthForm((current) => ({ ...current, password: e.target.value }))}
                  placeholder={authMode === 'signup' ? 'At least 6 characters' : 'Your password'}
                />
                <button className="password-visibility" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={17} />
                </button>
              </div>
            </label>
            {authMode === 'signup' && (
              <label className="auth-field">
                <span>Confirm password</span>
                <div className="password-input-wrap">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    value={authForm.confirmPassword}
                    onChange={(e) => setAuthForm((current) => ({ ...current, confirmPassword: e.target.value }))}
                    placeholder="Enter your password again"
                  />
                  <button className="password-visibility" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide passwords' : 'Show passwords'} aria-pressed={showPassword}>
                    <Icon name={showPassword ? 'eyeOff' : 'eye'} size={17} />
                  </button>
                </div>
              </label>
            )}
            {authMessage && <p className="auth-message" role="status">{authMessage}</p>}
            <button className="auth-submit" type="submit" disabled={authBusy}>
              {authBusy ? 'Please wait…' : authMode === 'admin' ? 'Admin sign in' : authMode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          </form>
          {authMode === 'admin' ? (
            <p className="auth-switch">
              Not an admin?
              <button type="button" className="auth-switch-button" onClick={() => { setAuthMode('signin'); setAuthMessage('') }}>User sign in</button>
            </p>
          ) : (
            <p className="auth-switch">
              {authMode === 'signin' ? "Don't have an account?" : 'Already have an account?'}
              <button type="button" className="auth-switch-button" onClick={() => { setAuthMode((m) => m === 'signin' ? 'signup' : 'signin'); setAuthMessage('') }}>
                {authMode === 'signin' ? 'Sign up' : 'Sign in'}
              </button>
              {authMode === 'signin' && (
                <button
                  type="button"
                  className="auth-switch-button auth-admin-switch"
                  onClick={() => { setAuthMode('admin'); setAuthMessage(''); setAppError('') }}
                >
                  Admin sign in
                </button>
              )}
            </p>
          )}
        </section>
      </main>
    )
  }

  if (!profile) {
    return (
      <main className="setup-page">
        <section className="setup-card setup-loading">
          <div className="brand-mark"><GirlLogo /></div>
          {profileError ? (
            <>
              <p className="auth-message" role="alert">{profileError}</p>
              <div className="profile-actions">
                <button className="auth-submit" type="button" onClick={() => setProfileLoadAttempt((attempt) => attempt + 1)}>Retry</button>
                <button className="auth-submit auth-secondary" type="button" onClick={handleSignOut}>Sign out</button>
              </div>
            </>
          ) : <p>Loading your account…</p>}
        </section>
      </main>
    )
  }

  if (authMode === 'admin' && (profile.role !== 'admin' || profile.status !== 'approved')) {
    return (
      <main className="setup-page">
        <section className="setup-card auth-card">
          <div className="setup-brand"><span className="brand-mark"><GirlLogo /></span><span>Stella's To-Do-Lists</span></div>
          <p className="auth-eyebrow">ADMIN PORTAL</p>
          <h1>Admin access required</h1>
          <p className="auth-lead">This account is not an approved administrator.</p>
          <div className="profile-actions">
            <button className="auth-submit auth-secondary" type="button" onClick={handleSignOut}>Sign out</button>
          </div>
        </section>
      </main>
    )
  }

  if (profile.status !== 'approved') {
    return (
      <main className="setup-page">
        <section className="setup-card auth-card">
          <div className="setup-brand"><span className="brand-mark"><GirlLogo /></span><span>Stella's To-Do-Lists</span></div>
          <p className="auth-eyebrow">ACCOUNT STATUS</p>
          <h1>{profile.status === 'rejected' ? 'Access denied' : 'Waiting for approval'}</h1>
          <p className="auth-lead">
            {profile.status === 'rejected'
              ? 'Your account was not approved. Contact the admin if you think this is a mistake.'
              : 'Your account has been created. An admin needs to approve it before you can use this app.'}
          </p>
          <div className="status-pill-row">
            <span className={`status-pill status-${profile.status}`}>{profile.status}</span>
            <span className="status-email">{profile.email}</span>
          </div>
          <div className="profile-actions">
            <button className="auth-submit" type="button" onClick={() => setProfileLoadAttempt((attempt) => attempt + 1)}>Check approval</button>
            <button className="auth-submit auth-secondary" type="button" onClick={handleSignOut}>Sign out</button>
          </div>
        </section>
      </main>
    )
  }

  if (tasksLoading) {
    return (
      <main className="setup-page">
        <section className="setup-card setup-loading">
          <div className="brand-mark"><GirlLogo /></div>
          <p>Loading shared tasks…</p>
        </section>
      </main>
    )
  }

  const navItems = [
    { label: 'Today', icon: 'today', count: counts.today },
    { label: 'Upcoming', icon: 'upcoming', count: counts.upcoming },
    { label: 'All tasks', icon: 'all', count: counts.all },
    { label: 'Completed', icon: 'completed', count: counts.completed },
    { label: 'Member profiles', icon: 'people' },
  ]

  return (
    <div className="app-shell" data-theme={theme}>
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="Stella's To-Do-Lists home">
          <span className="brand-mark"><GirlLogo /></span>
          <span>Stella's To-Do-Lists</span>
        </a>

        <button className="sidebar-add" type="button" onClick={startAddingTask}>
          <Icon name="plus" size={17} />
          <span>New task</span>
          <kbd>N</kbd>
        </button>

        <div className="sidebar-label">WORKSPACE</div>
        <nav className="main-nav" aria-label="Workspace navigation">
          {navItems.map(({ label, icon, count }) => (
            <button
              className={`nav-item ${activeView === label && !activeCategory ? 'is-active' : ''}`}
              key={label}
              type="button"
              onClick={() => selectView(label)}
            >
              <Icon name={icon} size={18} />
              <span>{label}</span>
              {count != null && <span className="nav-count">{count}</span>}
            </button>
          ))}
        </nav>

        <div className="sidebar-label category-label">MY LISTS</div>
        <div className="category-nav">
          {categories.map((category) => {
            const count = tasks.filter((task) => task.category === category && !task.completed).length
            return (
              <button
                className={`category-item ${activeCategory === category ? 'is-active' : ''}`}
                key={category}
                type="button"
                onClick={() => setActiveCategory(activeCategory === category ? null : category)}
              >
                <span className={`category-dot dot-${category.toLowerCase()}`} />
                <span>{category}</span>
                <span className="nav-count">{count}</span>
              </button>
            )
          })}
        </div>

        <div className="sidebar-label systems-label">MY SYSTEMS</div>
        <nav className="system-nav" aria-label="Personal systems">
          {workspaceSystems.map(({ id, label, icon }) => (
            <button
              className={`nav-item ${activeSystem === id ? 'is-active' : ''}`}
              key={id}
              type="button"
              onClick={() => selectSystem(id)}
              aria-current={activeSystem === id ? 'page' : undefined}
            >
              <Icon name={icon} size={18} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="progress-card">
            <div className="progress-card-top">
              <span className="progress-icon"><Icon name="sparkle" size={15} /></span>
              <span>Your progress</span>
              <strong>{progress}%</strong>
            </div>
            <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
            <p>{completedCount} of {tasks.length} tasks completed</p>
          </div>
          <div className="profile">
            <div className="avatar">{(profile?.email || 'U').slice(0, 1).toUpperCase()}</div>
            <div className="profile-copy"><strong>{profile?.email || 'Signed in'}</strong><span>{profile?.role === 'admin' ? 'Admin' : 'Approved user'}</span></div>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="breadcrumb-slash">/</span><strong>{heading}</strong></div>
          <div className="topbar-actions">
            <div className="topbar-date"><span className="status-dot" /> Synced with Supabase</div>
            <button
              className="theme-toggle"
              type="button"
              onClick={() => setTheme((current) => current === 'blue' ? 'red' : 'blue')}
              aria-label={`Switch to ${theme === 'blue' ? 'red' : 'blue'} theme`}
              title={`Switch to ${theme === 'blue' ? 'red' : 'blue'} theme`}
            >
              <Icon name={theme === 'blue' ? 'moon' : 'sun'} size={15} />
              <span>{theme === 'blue' ? 'Blue' : 'Red'}</span>
            </button>
            {!isInstalled && (
              <button
                className="install-button"
                type="button"
                onClick={handleInstallClick}
                aria-label="Install Stella's To-Do-Lists on your device"
                title="Install Stella's To-Do-Lists"
              >
                <Icon name="install" size={16} />
                <span>Install</span>
              </button>
            )}
            {profile?.role === 'admin' && (
              <button className="install-button" type="button" onClick={openAdmin} aria-label="Open admin portal" title="Admin portal">
                <Icon name="admin" size={16} />
                <span>Admin</span>
              </button>
            )}
            <button className="install-button signout-button" type="button" onClick={handleSignOut} aria-label="Sign out" title="Sign out">
              <Icon name="logout" size={16} />
              <span>Sign out</span>
            </button>
          </div>
        </header>

        <section className="content-area">
          {activeSystem ? (
            <WorkspaceTools key={`${session.user.id}-${activeSystem}`} system={activeSystem} userId={session.user.id} />
          ) : activeView === 'Member profiles' ? (
            <UserProfiles key={session.user.id} userId={session.user.id} />
          ) : (
            <>
          <div className="page-heading">
            <div>
              <div className="date-eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</div>
              <h1>{heading}</h1>
              <p className="page-subtitle">
                {activeView === 'Today' ? 'A fresh start. One thing at a time.' :
                  activeView === 'Upcoming' ? 'A look at what’s coming up next.' :
                    activeView === 'Completed' ? 'Look at everything you’ve accomplished.' :
                      'Keep your plans clear and your day in focus.'}
              </p>
            </div>
            <button className="primary-button" type="button" onClick={startAddingTask}>
              <Icon name="plus" size={17} />
              Add a task
            </button>
          </div>

          <div className="summary-row">
            <div className="summary-card">
              <span className="summary-icon summary-icon-purple"><Icon name="all" size={17} /></span>
              <span className="summary-copy"><span>To do</span><strong>{counts.all}</strong></span>
            </div>
            <div className="summary-card">
              <span className="summary-icon summary-icon-green"><Icon name="completed" size={17} /></span>
              <span className="summary-copy"><span>Completed</span><strong>{counts.completed}</strong></span>
            </div>
            <div className="summary-card summary-progress-card">
              <span className="summary-copy"><span>Overall progress</span><strong>{progress}<small>%</small></strong></span>
              <div className="summary-progress"><span style={{ width: `${progress}%` }} /></div>
            </div>
          </div>

          <section className="task-panel" aria-label="Tasks">
            <div className="task-panel-header">
              <div className="task-panel-title">
                <h2>{activeView === 'Completed' ? 'Done and dusted' : 'Your tasks'}</h2>
                <span className="task-total">{filteredTasks.length}</span>
              </div>
              <div className="task-tools">
                <label className="search-field">
                  <Icon name="search" size={16} />
                  <input
                    type="search"
                    placeholder="Search tasks"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    aria-label="Search tasks"
                  />
                  <kbd>/</kbd>
                </label>
                {activeView === 'Completed' && counts.completed > 0 && (
                  <button className="text-button clear-button" type="button" onClick={clearCompleted}>
                    <Icon name="trash" size={15} /> Clear completed
                  </button>
                )}
                {activeView === 'All tasks' && !activeCategory && tasks.length > 0 && (
                  <button
                    className="text-button delete-all-button"
                    type="button"
                    onClick={deleteAllTasks}
                    disabled={isDeletingAll}
                  >
                    <Icon name="trash" size={15} /> {isDeletingAll ? 'Deleting…' : 'Delete all'}
                  </button>
                )}
              </div>
            </div>

            {isAdding && (
              <form className="add-task-form" onSubmit={addTask}>
                <div className="add-form-title"><span className="add-form-plus"><Icon name={isEditingTask ? 'edit' : 'plus'} size={17} /></span><textarea autoFocus aria-label={isEditingTask ? 'Task name' : 'Task names, one per line'} aria-describedby="add-task-hint" placeholder="What needs to get done?" rows={isEditingTask ? 1 : 3} value={newTask.title} onChange={(event) => setNewTask({ ...newTask, title: event.target.value })} /></div>
                <p className="add-form-hint" id="add-task-hint">{isEditingTask ? 'Update this task and its reminder details.' : 'Paste or type one task per line.'} {supportsAndroidClockAlarms ? 'Android alarms ring offline while the phone is on.' : 'Keep the app open for its in-app sound.'} Use Test sound to check your device volume.</p>
                {supportsAndroidClockAlarms && <p className="alarm-clock-note">On Android, this schedules a one-time alarm for the task date and time. Allow notifications and exact alarms when prompted. The alarm works offline while your phone is on.</p>}
                <div className="add-form-options">
                  <label><span className="sr-only">Category</span><select value={newTask.category} onChange={(event) => setNewTask({ ...newTask, category: event.target.value })}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
                  <label><span className="sr-only">Priority</span><select value={newTask.priority} onChange={(event) => setNewTask({ ...newTask, priority: event.target.value })}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                  <label className="due-input"><span className="sr-only">Due date</span><input type="date" value={newTask.dueDate} onChange={(event) => setNewTask({ ...newTask, dueDate: event.target.value, alarmEnabled: event.target.value ? newTask.alarmEnabled : false })} /></label>
                  <label className="due-time-input"><span className="sr-only">Due time (local time)</span><input type="time" value={newTask.dueTime} onChange={(event) => setNewTask({ ...newTask, dueTime: event.target.value, alarmEnabled: event.target.value ? newTask.alarmEnabled : false })} /></label>
                  <label className={`alarm-toggle ${!newTask.dueDate || !newTask.dueTime ? 'is-disabled' : ''}`}>
                    <input type="checkbox" checked={newTask.alarmEnabled} disabled={!newTask.dueDate || !newTask.dueTime} onChange={(event) => handleAlarmChange(event.target.checked)} />
                    <span>Alarm</span>
                  </label>
                  <button className="alarm-test-button" type="button" onClick={testReminderSound}>Test sound</button>
                  <div className="form-actions">
                    <button className="cancel-button" type="button" onClick={closeTaskForm} disabled={isSavingTasks}>Cancel</button>
                    <button className="save-button" type="submit" disabled={!(isEditingTask ? newTask.title.trim() : newTaskCount) || isSavingTasks}>{isSavingTasks ? (isEditingTask ? 'Saving…' : 'Creating…') : isEditingTask ? 'Save changes' : `Create ${newTaskCount} ${newTaskCount === 1 ? 'task' : 'tasks'}`} <Icon name="arrow" size={14} /></button>
                  </div>
                </div>
              </form>
            )}

            {filteredTasks.length > 0 ? (
              <div className="task-list">
                {filteredTasks.map((task) => (
                  <article className={`task-row ${task.completed ? 'task-completed' : ''}`} key={task.id}>
                    <button className="task-check" type="button" onClick={() => toggleTask(task.id)} aria-label={task.completed ? `Mark ${task.title} as not completed` : `Complete ${task.title}`}>
                      {task.completed && <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                    </button>
                    <div className="task-main"><span className="task-name">{task.title}</span><div className="task-meta"><span className={`category-dot dot-${task.category.toLowerCase()}`} />{task.category}<span className="meta-divider">·</span><span className={`priority priority-${task.priority.toLowerCase()}`}>{task.priority} priority</span></div></div>
                    <div className={`task-due ${!task.completed && task.dueDate && task.dueDate < todayString() ? 'is-overdue' : ''}`}><Icon name="upcoming" size={14} />{formatDueDate(task.dueDate) || 'No date'}{task.dueTime && <span>{formatDueTime(task.dueTime)}</span>}{task.alarmEnabled && <span className="task-alarm-label">Alarm</span>}</div>
                    <button className="edit-task" type="button" onClick={() => startEditingTask(task)} aria-label={`Edit ${task.title}`}><Icon name="edit" size={15} /></button>
                    <button className="delete-task" type="button" onClick={() => deleteTask(task.id)} aria-label={`Delete ${task.title}`}><Icon name="trash" size={16} /></button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <div className="empty-illustration">
                  <div className="empty-sun"><Icon name="sparkle" size={22} /></div>
                  <div className="empty-note"><span /><span /><span /></div>
                  <div className="empty-check"><Icon name="completed" size={17} /></div>
                </div>
                <h3>{search ? 'No matching tasks' : activeView === 'Completed' ? 'Nothing completed yet' : 'A little room to breathe'}</h3>
                <p>{search ? 'Try another search, or add a new task.' : 'Add a task to get your day moving. You’ve got this.'}</p>
                {!search && activeView !== 'Completed' && <button className="empty-add-button" type="button" onClick={startAddingTask}><Icon name="plus" size={16} /> Create your first task</button>}
              </div>
            )}
          </section>
            </>
          )}

          <div className="page-footer"><span><Icon name="sparkle" size={14} /> Small steps add up. Keep going.</span><span>DAYLIST · MAKE SPACE FOR WHAT MATTERS</span></div>
          {appError && <p className="storage-error" role="status">{appError}</p>}
        </section>
      </main>
      {activeReminder && (
        <aside className="reminder-toast" role="alert">
          <div className="reminder-toast-copy">
            <strong>Task reminder</strong>
            <span>{activeReminder.title}</span>
          </div>
          <button type="button" onClick={testReminderSound}>Play sound</button>
          <button type="button" onClick={() => setActiveReminder(null)} aria-label="Dismiss task reminder">Dismiss</button>
        </aside>
      )}
      {showInstallHelp && (
        <div className="install-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setShowInstallHelp(false)
        }}>
          <section className="install-dialog" role="dialog" aria-modal="true" aria-labelledby="install-title">
            <button className="install-close" type="button" onClick={() => setShowInstallHelp(false)} aria-label="Close install instructions">
              <Icon name="close" size={18} />
            </button>
            <span className="install-dialog-icon"><Icon name="install" size={23} /></span>
            <p className="install-eyebrow">STELLA’S TO-DO-LISTS</p>
            <h2 id="install-title">Add it to your home screen</h2>
            <p className="install-instructions">{getInstallInstructions()}</p>
            <button className="install-done" type="button" onClick={() => setShowInstallHelp(false)}>Got it</button>
          </section>
        </div>
      )}
      {showAdmin && (
        <div className="install-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setShowAdmin(false)
        }}>
          <section className="install-dialog admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-title">
            <button className="install-close" type="button" onClick={() => setShowAdmin(false)} aria-label="Close admin panel">
              <Icon name="close" size={18} />
            </button>
            <p className="install-eyebrow">ADMIN PORTAL</p>
            <h2 id="admin-title">Manage users</h2>
            {adminUserManager}
          </section>
        </div>
      )}
    </div>
  )
}

export default App
