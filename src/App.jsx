import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import './App.css'

const categories = ['Personal', 'Work', 'Study']
const priorities = ['Low', 'Medium', 'High']
const taskColumns = 'id, title, category, priority, due_date, due_time, alarm_enabled, completed'
const firedAlarms = new Set()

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
    return 'Supabase denied public access to tasks. Run the latest supabase/schema.sql to enable the public task-list policy.'
  }

  return `Could not load tasks: ${error.message}${error.code ? ` (${error.code})` : ''}`
}

function Icon({ name, size = 18 }) {
  const paths = {
    all: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    today: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    upcoming: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    completed: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    close: <path d="m18 6-12 12M6 6l12 12" />,
    edit: <><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z" /></>,
    install: <><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 17v3h14v-3" /></>,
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
  return (
    <svg className="girl-logo" viewBox="0 0 96 96" aria-hidden="true">
      <rect width="96" height="96" rx="26" fill="var(--girl-background, #dce9f7)" />
      <circle cx="48" cy="50" r="37" fill="var(--girl-halo, #eff5fb)" />
      <path d="M20 91V51C20 29 32 14 49 14s29 15 29 37v40H20Z" fill="#49343a" />
      <path d="M68 28c13 3 19 14 16 26-2 8-8 12-14 14V28Z" fill="#65434a" />
      <path d="M36 63h25v18c0 8-25 8-25 0V63Z" fill="#e9a98c" />
      <path d="M16 96c2-17 13-27 32-27s30 10 32 27H16Z" fill="var(--girl-shirt, #7898bd)" />
      <path d="M30 43c0-15 8-24 19-24 11 0 19 9 19 24v12c0 14-8 23-19 23-11 0-19-9-19-23V43Z" fill="#f3c6aa" />
      <ellipse cx="30" cy="52" rx="4" ry="6" fill="#edb494" />
      <ellipse cx="68" cy="52" rx="4" ry="6" fill="#edb494" />
      <g className="girl-bangs">
        <path d="M28 43c0-17 8-27 21-27 11 0 20 9 21 24-5-3-8-8-9-13-5 7-14 11-27 12l-2 8-4-4Z" fill="#49343a" />
        <path d="M29 36c-7 11-8 29-5 43-7-5-10-15-9-27 1-13 6-24 16-31l-2 15Z" fill="#49343a" />
      </g>
      <path d="M38 52h5m12 0h5" stroke="#49343a" strokeWidth="2.4" strokeLinecap="round" />
      <g className="girl-eyes">
        <ellipse cx="41" cy="57" rx="2.5" ry="3" fill="#49343a" />
        <ellipse cx="58" cy="57" rx="2.5" ry="3" fill="#49343a" />
      </g>
      <circle cx="34" cy="63" r="3" fill="#e99f91" opacity=".52" />
      <circle cx="64" cy="63" r="3" fill="#e99f91" opacity=".52" />
      <path d="M45 67c2 2 5 2 7 0" fill="none" stroke="#ad6b69" strokeWidth="1.8" strokeLinecap="round" />
      <path d="m76 17 2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z" fill="#f1ca78" />
      <circle className="girl-sparkle" cx="19" cy="29" r="2" fill="#fff" />
    </svg>
  )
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
    return localStorage.getItem('stellas-todo-theme') === 'pink' ? 'pink' : 'blue'
  } catch (error) {
    console.error('Could not read the saved theme:', error)
    return 'blue'
  }
}

function App() {
  const [tasks, setTasks] = useState([])
  const [theme, setTheme] = useState(getSavedTheme)
  const [tasksLoading, setTasksLoading] = useState(Boolean(supabase))
  const [installPrompt, setInstallPrompt] = useState(null)
  const [isInstalled, setIsInstalled] = useState(() => (
    window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
  ))
  const [showInstallHelp, setShowInstallHelp] = useState(false)
  const [activeView, setActiveView] = useState('All tasks')
  const [activeCategory, setActiveCategory] = useState(null)
  const [search, setSearch] = useState('')
  const [isAdding, setIsAdding] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState(null)
  const [isSavingTasks, setIsSavingTasks] = useState(false)
  const [isDeletingAll, setIsDeletingAll] = useState(false)
  const [appError, setAppError] = useState('')
  const [newTask, setNewTask] = useState({
    title: '',
    category: 'Personal',
    priority: 'Medium',
    dueDate: todayString(),
    dueTime: '',
    alarmEnabled: false,
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const themeColor = document.querySelector('meta[name="theme-color"]')
    if (themeColor) themeColor.content = theme === 'pink' ? '#b96787' : '#6384b0'

    try {
      localStorage.setItem('stellas-todo-theme', theme)
    } catch (error) {
      console.error('Could not save the selected theme:', error)
    }
  }, [theme])

  useEffect(() => {
    function handleBeforeInstallPrompt(event) {
      event.preventDefault()
      setInstallPrompt(event)
    }

    function handleAppInstalled() {
      setIsInstalled(true)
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
    async function loadTasks() {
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
  }, [])

  useEffect(() => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return undefined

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

        try {
          const registration = 'serviceWorker' in navigator
            ? await navigator.serviceWorker.getRegistration()
            : null
          if (registration?.showNotification) {
            await registration.showNotification('Task reminder', {
              body: task.title,
              tag: `task-reminder-${task.id}`,
            })
          } else {
            new Notification('Task reminder', { body: task.title, tag: `task-reminder-${task.id}` })
          }
        } catch (error) {
          console.error('Could not show task reminder:', error)
          setAppError('Could not show a reminder. Check notification permissions in your browser settings.')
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
  const heading = activeCategory || activeView

  function startAddingTask() {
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

    if (typeof Notification === 'undefined') {
      setAppError('This browser does not support notifications for alarms.')
      return
    }

    try {
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission()
      if (permission !== 'granted') {
        setAppError('Allow notifications in your browser to use task alarms.')
        return
      }
      setAppError('')
      setNewTask((current) => ({ ...current, alarmEnabled: true }))
    } catch (error) {
      console.error('Could not request notification permission:', error)
      setAppError('Could not enable notifications. Check your browser settings and try again.')
    }
  }

  function selectView(view) {
    setActiveView(view)
    setActiveCategory(null)
  }

  async function handleInstallClick() {
    if (!installPrompt) {
      setShowInstallHelp(true)
      return
    }

    try {
      await installPrompt.prompt()
      const { outcome } = await installPrompt.userChoice
      if (outcome === 'accepted') setIsInstalled(true)
      setInstallPrompt(null)
    } catch (error) {
      console.error('Could not show the app install prompt:', error)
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

    setIsSavingTasks(true)
    try {
      const values = {
        category: newTask.category,
        priority: newTask.priority,
        due_date: newTask.dueDate || null,
        due_time: newTask.dueTime || null,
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

      if (isEditingTask) {
        setTasks((current) => current.map((task) => task.id === editingTaskId ? mapTask(data) : task))
      } else {
        setTasks((current) => [...data.map(mapTask), ...current])
      }
      setAppError('')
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
    setTasks((current) => current.filter((task) => !task.completed))
    setAppError('')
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

      setTasks([])
      setAppError('')
    } catch (error) {
      console.error('Could not delete all Supabase tasks:', error)
      setAppError('Could not delete all tasks. Please try again.')
    } finally {
      setIsDeletingAll(false)
    }
  }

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
        <nav className="main-nav" aria-label="Task views">
          {navItems.map(({ label, icon, count }) => (
            <button
              className={`nav-item ${activeView === label && !activeCategory ? 'is-active' : ''}`}
              key={label}
              type="button"
              onClick={() => selectView(label)}
            >
              <Icon name={icon} size={18} />
              <span>{label}</span>
              <span className="nav-count">{count}</span>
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
            <div className="avatar">D</div>
            <div className="profile-copy"><strong>Shared workspace</strong><span>Public task list</span></div>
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
              onClick={() => setTheme((current) => current === 'blue' ? 'pink' : 'blue')}
              aria-label={`Switch to ${theme === 'blue' ? 'pink' : 'blue'} theme`}
              title={`Switch to ${theme === 'blue' ? 'pink' : 'blue'} theme`}
            >
              <Icon name={theme === 'blue' ? 'moon' : 'sun'} size={15} />
              <span>{theme === 'blue' ? 'Blue' : 'Pink'}</span>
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
          </div>
        </header>

        <section className="content-area">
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
                <p className="add-form-hint" id="add-task-hint">{isEditingTask ? 'Update this task and its reminder details.' : 'Paste or type one task per line.'} Alarms notify on this device while Daylist is open.</p>
                <div className="add-form-options">
                  <label><span className="sr-only">Category</span><select value={newTask.category} onChange={(event) => setNewTask({ ...newTask, category: event.target.value })}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
                  <label><span className="sr-only">Priority</span><select value={newTask.priority} onChange={(event) => setNewTask({ ...newTask, priority: event.target.value })}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                  <label className="due-input"><span className="sr-only">Due date</span><input type="date" value={newTask.dueDate} onChange={(event) => setNewTask({ ...newTask, dueDate: event.target.value, alarmEnabled: event.target.value ? newTask.alarmEnabled : false })} /></label>
                  <label className="due-time-input"><span className="sr-only">Due time (local time)</span><input type="time" value={newTask.dueTime} onChange={(event) => setNewTask({ ...newTask, dueTime: event.target.value, alarmEnabled: event.target.value ? newTask.alarmEnabled : false })} /></label>
                  <label className={`alarm-toggle ${!newTask.dueDate || !newTask.dueTime ? 'is-disabled' : ''}`}>
                    <input type="checkbox" checked={newTask.alarmEnabled} disabled={!newTask.dueDate || !newTask.dueTime} onChange={(event) => handleAlarmChange(event.target.checked)} />
                    <span>Alarm</span>
                  </label>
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

          <div className="page-footer"><span><Icon name="sparkle" size={14} /> Small steps add up. Keep going.</span><span>DAYLIST · MAKE SPACE FOR WHAT MATTERS</span></div>
          {appError && <p className="storage-error" role="alert">{appError}</p>}
        </section>
      </main>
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
    </div>
  )
}

export default App
