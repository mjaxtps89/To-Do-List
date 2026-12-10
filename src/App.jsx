import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import './App.css'

const categories = ['Personal', 'Work', 'Study']
const priorities = ['Low', 'Medium', 'High']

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
    completed: row.completed,
  }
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
    install: <><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 17v3h14v-3" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6" /><path d="M10 11v5m4-5v5" /></>,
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

function formatDueDate(date) {
  if (!date) return null
  const due = new Date(`${date}T00:00:00`)
  const today = new Date(`${todayString()}T00:00:00`)
  const difference = Math.round((due - today) / 86400000)
  if (difference === 0) return 'Today'
  if (difference === 1) return 'Tomorrow'
  return due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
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

function App() {
  const [tasks, setTasks] = useState([])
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
  const [isSavingTasks, setIsSavingTasks] = useState(false)
  const [isDeletingAll, setIsDeletingAll] = useState(false)
  const [appError, setAppError] = useState('')
  const [newTask, setNewTask] = useState({
    title: '',
    category: 'Personal',
    priority: 'Medium',
    dueDate: todayString(),
  })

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
          .select('id, title, category, priority, due_date, completed')
          .order('created_at', { ascending: false })

        if (!isCurrent) return
        if (error) {
          console.error('Could not load Supabase tasks:', error)
          setAppError('Could not load tasks. Check that the tasks table and public access policy are set up.')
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
  const heading = activeCategory || activeView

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
    const titles = newTask.title.split(/\r?\n/).map((title) => title.trim()).filter(Boolean)
    if (!titles.length || !supabase || isSavingTasks) return

    setIsSavingTasks(true)
    try {
      const { data, error } = await supabase.from('tasks').insert(titles.map((title) => ({
        title,
        category: newTask.category,
        priority: newTask.priority,
        due_date: newTask.dueDate || null,
      }))).select('id, title, category, priority, due_date, completed')

      if (error) {
        console.error('Could not create Supabase tasks:', error)
        setAppError('Could not create the tasks. Please try again.')
        return
      }

      setTasks((current) => [...data.map(mapTask), ...current])
      setAppError('')
      setNewTask({ title: '', category: 'Personal', priority: 'Medium', dueDate: todayString() })
      setIsAdding(false)
      setActiveView('All tasks')
      setActiveCategory(null)
    } catch (error) {
      console.error('Could not create Supabase tasks:', error)
      setAppError('Could not create the tasks. Please try again.')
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
      .select('id, title, category, priority, due_date, completed')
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
          <div className="setup-brand"><span className="brand-mark"><Icon name="sparkle" size={20} /></span><span>daylist<span className="brand-period">.</span></span></div>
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
          <div className="brand-mark"><Icon name="sparkle" size={20} /></div>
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
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="Daylist home">
          <span className="brand-mark"><Icon name="sparkle" size={20} /></span>
          <span>daylist<span className="brand-period">.</span></span>
        </a>

        <button className="sidebar-add" type="button" onClick={() => setIsAdding(true)}>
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
            {!isInstalled && (
              <button
                className="install-button"
                type="button"
                onClick={handleInstallClick}
                aria-label="Install Daylist on your device"
                title="Install Daylist"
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
            <button className="primary-button" type="button" onClick={() => setIsAdding(true)}>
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
                <div className="add-form-title"><span className="add-form-plus"><Icon name="plus" size={17} /></span><textarea autoFocus aria-label="Task names, one per line" aria-describedby="add-task-hint" placeholder="What needs to get done?" rows={3} value={newTask.title} onChange={(event) => setNewTask({ ...newTask, title: event.target.value })} /></div>
                <p className="add-form-hint" id="add-task-hint">Paste or type one task per line.</p>
                <div className="add-form-options">
                  <label><span className="sr-only">Category</span><select value={newTask.category} onChange={(event) => setNewTask({ ...newTask, category: event.target.value })}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label>
                  <label><span className="sr-only">Priority</span><select value={newTask.priority} onChange={(event) => setNewTask({ ...newTask, priority: event.target.value })}>{priorities.map((priority) => <option key={priority}>{priority}</option>)}</select></label>
                  <label className="due-input"><span className="sr-only">Due date</span><input type="date" value={newTask.dueDate} onChange={(event) => setNewTask({ ...newTask, dueDate: event.target.value })} /></label>
                  <div className="form-actions">
                    <button className="cancel-button" type="button" onClick={() => setIsAdding(false)} disabled={isSavingTasks}>Cancel</button>
                    <button className="save-button" type="submit" disabled={!newTaskCount || isSavingTasks}>{isSavingTasks ? 'Creating…' : `Create ${newTaskCount} ${newTaskCount === 1 ? 'task' : 'tasks'}`} <Icon name="arrow" size={14} /></button>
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
                    <div className={`task-due ${!task.completed && task.dueDate < todayString() ? 'is-overdue' : ''}`}><Icon name="upcoming" size={14} />{formatDueDate(task.dueDate) || 'No date'}</div>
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
                {!search && activeView !== 'Completed' && <button className="empty-add-button" type="button" onClick={() => setIsAdding(true)}><Icon name="plus" size={16} /> Create your first task</button>}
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
            <p className="install-eyebrow">INSTALL DAYLIST</p>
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
