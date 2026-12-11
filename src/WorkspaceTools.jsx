import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'

const systemTitles = {
  budget: 'Budget Tracker',
  calendar: 'Calendar',
  notepad: 'Notepad',
  flashcards: 'Flashcards',
}

const tables = {
  budget: 'budget_entries',
  calendar: 'calendar_events',
  notepad: 'notes',
  flashcards: 'flashcards',
}

function localDateString(date) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return localDate.toISOString().slice(0, 10)
}

function currency(amount) {
  return Number(amount).toLocaleString(undefined, { style: 'currency', currency: 'USD' })
}

function WorkspaceTools({ system, userId }) {
  const [records, setRecords] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [selectedDate, setSelectedDate] = useState(localDateString(new Date()))
  const [showAnswer, setShowAnswer] = useState(false)
  const [cardIndex, setCardIndex] = useState(0)
  const [form, setForm] = useState({})

  useEffect(() => {
    let active = true
    async function loadRecords() {
      setLoading(true)
      setError('')
      try {
        const { data, error: loadError } = await supabase
          .from(tables[system])
          .select('*')
          .order(system === 'calendar' ? 'event_date' : 'created_at', { ascending: false })

        if (!active) return
        if (loadError) {
          console.error(`Could not load ${system} records:`, loadError)
          setError(`Could not load ${systemTitles[system].toLowerCase()}. Check that the latest supabase/schema.sql has been applied.`)
        } else {
          setRecords(data || [])
        }
      } catch (loadError) {
        if (!active) return
        console.error(`Could not load ${system} records:`, loadError)
        setError(`Could not load ${systemTitles[system].toLowerCase()}. Check your connection and try again.`)
      } finally {
        if (active) setLoading(false)
      }
    }

    loadRecords()
    return () => { active = false }
  }, [system])

  const monthDays = useMemo(() => {
    const firstDay = new Date(month.getFullYear(), month.getMonth(), 1)
    const start = new Date(firstDay)
    start.setDate(1 - firstDay.getDay())
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      return date
    })
  }, [month])

  const monthEvents = records.filter((event) => event.event_date?.startsWith(
    `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`,
  ))
  const selectedEvents = records.filter((event) => event.event_date === selectedDate)
  const totalIncome = records.filter((entry) => entry.kind === 'income').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const totalExpenses = records.filter((entry) => entry.kind === 'expense').reduce((sum, entry) => sum + Number(entry.amount), 0)
  const currentCard = records[cardIndex]

  function changeForm(event) {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
  }

  async function saveRecord(event, values, id) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const result = id
        ? await supabase.from(tables[system]).update(values).eq('id', id).select('*').single()
        : await supabase.from(tables[system]).insert({ ...values, user_id: userId }).select('*').single()

      if (result.error) {
        console.error(`Could not save ${system} record:`, result.error)
        setError(`Could not save this ${systemTitles[system].toLowerCase()} item. Please try again.`)
      } else {
        setRecords((current) => id
          ? current.map((record) => record.id === id ? result.data : record)
          : [result.data, ...current])
        setForm({})
        if (system === 'flashcards') {
          setCardIndex(0)
          setShowAnswer(false)
        }
      }
    } catch (saveError) {
      console.error(`Could not save ${system} record:`, saveError)
      setError(`Could not save this ${systemTitles[system].toLowerCase()} item. Check your connection and try again.`)
    } finally {
      setSaving(false)
    }
  }

  async function deleteRecord(id) {
    try {
      const { error: deleteError } = await supabase.from(tables[system]).delete().eq('id', id)
      if (deleteError) {
        console.error(`Could not delete ${system} record:`, deleteError)
        setError('Could not delete this item. Please try again.')
        return
      }
      if (system === 'flashcards') {
        setCardIndex((current) => Math.min(current, Math.max(0, records.length - 2)))
        setShowAnswer(false)
      }
      setRecords((current) => current.filter((record) => record.id !== id))
    } catch (deleteError) {
      console.error(`Could not delete ${system} record:`, deleteError)
      setError('Could not delete this item. Check your connection and try again.')
    }
  }

  function heading(description, action) {
    return (
      <div className="page-heading tools-heading">
        <div>
          <div className="date-eyebrow">MY WORKSPACE</div>
          <h1>{systemTitles[system]}</h1>
          <p className="page-subtitle">{description}</p>
        </div>
        {action}
      </div>
    )
  }

  function feedback() {
    return (
      <>
        {loading && <p className="tools-feedback">Loading your {systemTitles[system].toLowerCase()}…</p>}
        {error && <p className="storage-error" role="alert">{error}</p>}
      </>
    )
  }

  return (
    <div className="workspace-tools">
      {system === 'budget' && (
        <>
          {heading('Keep track of money in and money out.')}
          <div className="tools-summary-row">
            <article className="tools-summary"><span>Income</span><strong>{currency(totalIncome)}</strong></article>
            <article className="tools-summary"><span>Expenses</span><strong>{currency(totalExpenses)}</strong></article>
            <article className="tools-summary"><span>Balance</span><strong>{currency(totalIncome - totalExpenses)}</strong></article>
          </div>
          <section className="tools-panel">
            <h2>Add a transaction</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              kind: form.kind || 'expense',
              amount: Number(form.amount),
              category: form.category.trim(),
              description: form.description.trim(),
              spent_on: form.spent_on || localDateString(new Date()),
            })}>
              <label>Type<select name="kind" value={form.kind || 'expense'} onChange={changeForm}><option value="expense">Expense</option><option value="income">Income</option></select></label>
              <label>Amount<input name="amount" type="number" min="0.01" step="0.01" required value={form.amount || ''} onChange={changeForm} placeholder="0.00" /></label>
              <label>Category<input name="category" required value={form.category || ''} onChange={changeForm} placeholder="e.g. Food" /></label>
              <label>Date<input name="spent_on" type="date" required value={form.spent_on || localDateString(new Date())} onChange={changeForm} /></label>
              <label className="tools-form-wide">Description<input name="description" value={form.description || ''} onChange={changeForm} placeholder="Optional details" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add transaction'}</button>
            </form>
          </section>
          <section className="tools-panel">
            <h2>Transactions <span className="task-total">{records.length}</span></h2>
            {records.length > 0 ? <div className="tools-list">{records.map((record) => (
              <article className="tools-list-row" key={record.id}>
                <div><strong>{record.description || record.category}</strong><span>{record.category} · {record.spent_on}</span></div>
                <strong className={record.kind === 'income' ? 'tools-income' : 'tools-expense'}>{record.kind === 'income' ? '+' : '−'}{currency(record.amount)}</strong>
                <button className="delete-task" type="button" onClick={() => deleteRecord(record.id)} aria-label={`Delete ${record.description || record.category}`}><span aria-hidden="true">×</span></button>
              </article>
            ))}</div> : !loading && <p className="tools-empty">No transactions yet. Add your first one above.</p>}
          </section>
        </>
      )}

      {system === 'calendar' && (
        <>
          {heading('Plan events and keep an eye on what’s ahead.')}
          <section className="tools-panel calendar-panel">
            <div className="calendar-toolbar">
              <button className="cancel-button" type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">‹</button>
              <h2>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
              <button className="cancel-button" type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">›</button>
              <button className="text-button" type="button" onClick={() => { const today = new Date(); setMonth(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedDate(localDateString(today)) }}>Today</button>
            </div>
            <div className="calendar-grid" role="grid" aria-label="Calendar">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <span className="calendar-weekday" key={day}>{day}</span>)}
              {monthDays.map((date) => {
                const dateValue = localDateString(date)
                const hasEvents = monthEvents.some((event) => event.event_date === dateValue)
                return (
                  <button
                    className={`calendar-day ${date.getMonth() !== month.getMonth() ? 'is-outside' : ''} ${dateValue === selectedDate ? 'is-selected' : ''} ${dateValue === localDateString(new Date()) ? 'is-today' : ''}`}
                    type="button"
                    key={dateValue}
                    onClick={() => setSelectedDate(dateValue)}
                    aria-label={`${date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}${hasEvents ? ', has events' : ''}`}
                  >
                    {date.getDate()}{hasEvents && <i />}
                  </button>
                )
              })}
            </div>
          </section>
          <section className="tools-panel">
            <h2>{new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              title: form.title.trim(),
              description: form.description.trim(),
              event_date: selectedDate,
              start_time: form.start_time || null,
            })}>
              <label>Event<input name="title" required value={form.title || ''} onChange={changeForm} placeholder="Event name" /></label>
              <label>Time<input name="start_time" type="time" value={form.start_time || ''} onChange={changeForm} /></label>
              <label className="tools-form-wide">Details<input name="description" value={form.description || ''} onChange={changeForm} placeholder="Optional details" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add event'}</button>
            </form>
            {selectedEvents.length > 0 ? <div className="tools-list">{selectedEvents.map((event) => (
              <article className="tools-list-row" key={event.id}>
                <div><strong>{event.title}</strong><span>{event.start_time?.slice(0, 5) || 'All day'}{event.description && ` · ${event.description}`}</span></div>
                <button className="delete-task" type="button" onClick={() => deleteRecord(event.id)} aria-label={`Delete ${event.title}`}><span aria-hidden="true">×</span></button>
              </article>
            ))}</div> : !loading && <p className="tools-empty">Nothing planned for this day yet.</p>}
          </section>
        </>
      )}

      {system === 'notepad' && (
        <>
          {heading('Capture thoughts and keep your notes in one place.')}
          <section className="tools-panel">
            <h2>{form.id ? 'Edit note' : 'New note'}</h2>
            <form className="tools-form tools-note-form" onSubmit={(event) => saveRecord(event, {
              title: form.title.trim(),
              body: form.body || '',
              updated_at: new Date().toISOString(),
            }, form.id)}>
              <label className="tools-form-wide">Title<input name="title" required value={form.title || ''} onChange={changeForm} placeholder="Note title" /></label>
              <label className="tools-form-wide">Note<textarea name="body" rows={6} value={form.body || ''} onChange={changeForm} placeholder="Start writing…" /></label>
              <div className="tools-form-wide tools-form-actions">
                {form.id && <button className="cancel-button" type="button" onClick={() => setForm({})}>Cancel edit</button>}
                <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Save note'}</button>
              </div>
            </form>
          </section>
          <section className="tools-panel">
            <h2>Your notes <span className="task-total">{records.length}</span></h2>
            {records.length > 0 ? <div className="tools-note-grid">{records.map((note) => (
              <article className="tools-note-card" key={note.id}>
                <h3>{note.title}</h3>
                <p>{note.body || 'No note text.'}</p>
                <div className="tools-note-actions">
                  <span>{new Date(note.updated_at || note.created_at).toLocaleDateString()}</span>
                  <button className="text-button" type="button" onClick={() => setForm({ id: note.id, title: note.title, body: note.body })}>Edit</button>
                  <button className="delete-task" type="button" onClick={() => deleteRecord(note.id)} aria-label={`Delete ${note.title}`}><span aria-hidden="true">×</span></button>
                </div>
              </article>
            ))}</div> : !loading && <p className="tools-empty">Your saved notes will appear here.</p>}
          </section>
        </>
      )}

      {system === 'flashcards' && (
        <>
          {heading('Make flashcards, then flip through them to study.')}
          <section className="tools-panel">
            <h2>Create a flashcard</h2>
            <form className="tools-form" onSubmit={(event) => saveRecord(event, {
              question: form.question.trim(),
              answer: form.answer.trim(),
              deck: form.deck.trim() || 'General',
            })}>
              <label>Question<input name="question" required value={form.question || ''} onChange={changeForm} placeholder="Front of the card" /></label>
              <label>Deck<input name="deck" value={form.deck || ''} onChange={changeForm} placeholder="General" /></label>
              <label className="tools-form-wide">Answer<textarea name="answer" required rows={3} value={form.answer || ''} onChange={changeForm} placeholder="Back of the card" /></label>
              <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add flashcard'}</button>
            </form>
          </section>
          <section className="tools-panel">
            <h2>Study cards <span className="task-total">{records.length}</span></h2>
            {currentCard ? (
              <div className="flashcard-study">
                <span className="date-eyebrow">{currentCard.deck} · {cardIndex + 1} of {records.length}</span>
                <button className="flashcard-face" type="button" onClick={() => setShowAnswer((visible) => !visible)}>
                  <span>{showAnswer ? 'ANSWER' : 'QUESTION'}</span>
                  <strong>{showAnswer ? currentCard.answer : currentCard.question}</strong>
                  <small>Click to {showAnswer ? 'see question' : 'reveal answer'}</small>
                </button>
                <div className="flashcard-controls">
                  <button className="cancel-button" type="button" onClick={() => { setCardIndex((current) => (current - 1 + records.length) % records.length); setShowAnswer(false) }}>Previous</button>
                  <button className="cancel-button" type="button" onClick={() => { setCardIndex((current) => (current + 1) % records.length); setShowAnswer(false) }}>Next</button>
                  <button className="delete-task" type="button" onClick={() => deleteRecord(currentCard.id)} aria-label="Delete this flashcard">Delete</button>
                </div>
              </div>
            ) : !loading && <p className="tools-empty">Add a card above to start studying.</p>}
          </section>
        </>
      )}
      {feedback()}
    </div>
  )
}

export default WorkspaceTools
