import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import {
  DEFAULT_FLASHCARD_CATEGORIES,
  FLASHCARD_MODES,
  compareAnswers,
  escapeCsvCell,
  getDueCards,
  getFlashcardStats,
  parseFlashcardImport,
  scheduleReview,
  shuffleItems,
  validateImportedCards,
} from './flashcardUtils.js'

const cacheKey = (userId) => `daylist-flashcards-cache:${userId}`
const pendingKey = (userId) => `daylist-flashcards-pending:${userId}`
const queuedRowKey = (table, row) => (
  table === 'flashcard_reviews'
    ? `${row.user_id}:${row.session_id}:${row.card_id}`
    : row.id || row.user_id
)
const upsertConflictTarget = (table) => (
  table === 'flashcard_settings'
    ? 'user_id'
    : table === 'flashcard_tags'
      ? 'user_id,name'
      : table === 'flashcard_reviews'
        ? 'user_id,session_id,card_id'
        : 'id'
)
const syncConflictName = (table) => ({
  flashcards: 'card',
  flashcard_decks: 'deck',
  flashcard_sessions: 'study session',
  flashcard_reviews: 'review',
  flashcard_settings: 'settings',
  flashcard_tags: 'tag',
  flashcard_templates: 'template',
  calendar_events: 'Calendar event',
}[table] || 'item')

const defaultSettings = {
  default_mode: 'standard',
  default_card_count: 20,
  daily_card_goal: 20,
  weekly_card_goal: 100,
  monthly_card_goal: 400,
  daily_time_goal_minutes: 15,
  shuffle_by_default: true,
  auto_advance: false,
  spaced_repetition_enabled: true,
  review_again_minutes: 10,
  reminder_enabled: false,
  reminder_time: '19:00',
  theme: 'system',
  card_font_size: 24,
  card_text_alignment: 'center',
  card_animation: true,
}

function seededShuffle(items, seed) {
  let state = [...String(seed)].reduce((sum, character) => sum + character.charCodeAt(0), 0) || 1
  return shuffleItems(items, () => {
    state = (state * 48271) % 2147483647
    return state / 2147483647
  })
}

const builtInTemplates = [
  { name: 'Vocabulary', question: 'Word or phrase', answer: 'Definition or translation', example: 'Example sentence', pronunciation: '' },
  { name: 'Japanese Kanji', question: 'Kanji', answer: 'Meaning and readings', example: 'Example word', pronunciation: 'Reading' },
  { name: 'Question and Answer', question: 'Question', answer: 'Answer', example: '', explanation: 'Why this answer is correct' },
  { name: 'Programming', question: 'Concept or code', answer: 'Explanation or output', example: 'Example', explanation: '' },
  { name: 'Networking', question: 'Term or scenario', answer: 'Definition or solution', example: '', explanation: '' },
  { name: 'Formula', question: 'Formula or problem', answer: 'Solution', example: 'Worked example', explanation: '' },
]

const emptyDeck = () => ({
  id: null,
  name: '',
  description: '',
  subject: '',
  category: 'General Knowledge',
  icon: '▰',
  color: '#4c9a7d',
  is_favorite: false,
})

const emptyCard = (deckId = '') => ({
  id: null,
  deck_id: deckId,
  question: '',
  answer: '',
  example: '',
  explanation: '',
  pronunciation: '',
  tags_text: '',
  difficulty: 'medium',
  is_favorite: false,
  is_difficult: false,
  image_path: null,
  audio_path: null,
})

function readLocal(key, fallback) {
  try {
    const stored = localStorage.getItem(key)
    return stored ? JSON.parse(stored) : fallback
  } catch (error) {
    console.error('Could not read the Flashcards local cache:', error)
    return fallback
  }
}

function tagList(value) {
  return [...new Set(String(value || '').split(',').map((tag) => tag.trim()).filter(Boolean))]
    .map((tag) => tag.slice(0, 40))
    .slice(0, 20)
}

function downloadFile(filename, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function localDateKey(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

function streakLength(reviews, now = new Date()) {
  const days = new Set(reviews.map((review) => localDateKey(new Date(review.reviewed_at))))
  let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (!days.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 1)
  let streak = 0
  while (days.has(localDateKey(cursor))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

function FlashcardWorkspace({ userId }) {
  const [initialCache] = useState(() => readLocal(cacheKey(userId), {}))
  const [decks, setDecks] = useState(() => initialCache.decks || [])
  const [cards, setCards] = useState(() => initialCache.cards || [])
  const [reviews, setReviews] = useState(() => initialCache.reviews || [])
  const [sessions, setSessions] = useState(() => initialCache.sessions || [])
  const [tags, setTags] = useState(() => initialCache.tags || [])
  const [templates, setTemplates] = useState(() => initialCache.templates || [])
  const [settings, setSettings] = useState(() => ({ ...defaultSettings, ...(initialCache.settings || {}) }))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [hasMoreCards, setHasMoreCards] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [syncConflicts, setSyncConflicts] = useState(() => readLocal(pendingKey(userId), []).filter((item) => item.conflict))
  const [view, setView] = useState('dashboard')
  const [selectedDeckId, setSelectedDeckId] = useState(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('recent')
  const [statusFilter, setStatusFilter] = useState('all')
  const [difficultyFilter, setDifficultyFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
  const [showDeckForm, setShowDeckForm] = useState(false)
  const [deckForm, setDeckForm] = useState(emptyDeck())
  const [cardForm, setCardForm] = useState(emptyCard())
  const [showCardForm, setShowCardForm] = useState(false)
  const [sessionCount, setSessionCount] = useState(String(initialCache.settings?.default_card_count || defaultSettings.default_card_count))
  const [sessionMode, setSessionMode] = useState(initialCache.settings?.default_mode || defaultSettings.default_mode)
  const [sessionFilter, setSessionFilter] = useState('all')
  const [studySession, setStudySession] = useState(() => initialCache.activeStudy || null)
  const [pausedStudy, setPausedStudy] = useState(() => initialCache.pausedStudy || null)
  const [writtenAnswer, setWrittenAnswer] = useState('')
  const [matchingAnswers, setMatchingAnswers] = useState({})
  const [importPreview, setImportPreview] = useState(null)
  const [customTemplateName, setCustomTemplateName] = useState('')
  const [scheduleDate, setScheduleDate] = useState(() => localDateKey(new Date()))
  const [mediaUrls, setMediaUrls] = useState({})
  const writeCache = useCallback((patch) => {
    const next = { ...readLocal(cacheKey(userId), {}), ...patch }
    try {
      localStorage.setItem(cacheKey(userId), JSON.stringify(next))
    } catch (cacheError) {
      console.error('Could not save the Flashcards local cache:', cacheError)
      setError('Device storage is full. Export a backup and clear space before continuing offline.')
    }
  }, [userId])

  const commitRows = useCallback((key, setter, rows) => {
    setter(rows)
    writeCache({ [key]: rows })
  }, [writeCache])

  useEffect(() => {
    let active = true
    async function loadFlashcards() {
      setLoading(true)
      setError('')
      try {
        const results = await Promise.all([
          supabase.from('flashcard_decks').select('*').order('updated_at', { ascending: false }).range(0, 999),
          supabase.from('flashcards').select('*').order('position').order('created_at', { ascending: false }).range(0, 499),
          supabase.from('flashcard_reviews').select('*').order('reviewed_at', { ascending: false }).limit(1000),
          supabase.from('flashcard_sessions').select('*').order('started_at', { ascending: false }).limit(500),
          supabase.from('flashcard_tags').select('*').order('name'),
          supabase.from('flashcard_templates').select('*').order('name'),
          supabase.from('flashcard_settings').select('*').maybeSingle(),
        ])
        if (!active) return
        const failed = results.find((result) => result.error)
        if (failed?.error) throw failed.error
        const nextValues = {
          decks: results[0].data || [],
          cards: results[1].data || [],
          reviews: results[2].data || [],
          sessions: results[3].data || [],
          tags: results[4].data || [],
          templates: results[5].data || [],
          settings: { ...defaultSettings, ...(results[6].data || {}) },
        }
        setHasMoreCards(nextValues.cards.length === 500)
        setDecks(nextValues.decks)
        setCards(nextValues.cards)
        setReviews(nextValues.reviews)
        setSessions(nextValues.sessions)
        setTags(nextValues.tags)
        setTemplates(nextValues.templates)
        setSettings(nextValues.settings)
        setSessionCount(String(nextValues.settings.default_card_count))
        setSessionMode(nextValues.settings.default_mode)
        writeCache({
          ...nextValues,
          activeStudy: initialCache.activeStudy || null,
          pausedStudy: initialCache.pausedStudy || null,
        })
      } catch (loadError) {
        if (!active) return
        console.error('Could not load Flashcards:', loadError)
        if (Array.isArray(initialCache.cards)) {
          setNotice('Showing your saved local copy. Reconnect to sync changes.')
        } else {
          setError('Flashcards could not load. Apply the latest supabase/schema.sql and check your connection.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    loadFlashcards()
    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      active = false
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [userId, initialCache, writeCache])

  async function saveRow(table, row, previous = null) {
    const cleanRow = { ...row }
    delete cleanRow.pending_sync
    if (!navigator.onLine) {
      const queue = readLocal(pendingKey(userId), [])
      const rowKey = queuedRowKey(table, cleanRow)
      const oldPending = queue.find((item) => item.table === table && queuedRowKey(item.table, item.row) === rowKey)
      const nextQueue = [
        ...queue.filter((item) => item.table !== table || queuedRowKey(item.table, item.row) !== rowKey),
        {
          table,
          row: cleanRow,
          baseUpdatedAt: oldPending ? oldPending.baseUpdatedAt : previous?.updated_at || null,
        },
      ]
      localStorage.setItem(pendingKey(userId), JSON.stringify(nextQueue))
      return { ...cleanRow, pending_sync: true }
    }
    const conflictKey = upsertConflictTarget(table)
    const result = await supabase.from(table).upsert(cleanRow, { onConflict: conflictKey }).select('*').single()
    if (result.error) throw result.error
    return result.data
  }

  useEffect(() => {
    if (!online || loading) return undefined
    let cancelled = false
    async function synchronizeOfflineChanges() {
      const queue = readLocal(pendingKey(userId), [])
      const remaining = []
      for (const item of queue) {
        if (cancelled) return
        try {
          const rowId = item.row.id
          const lookupColumn = item.table === 'flashcard_settings' ? 'user_id' : 'id'
          const lookupValue = item.table === 'flashcard_settings' ? item.row.user_id : rowId
          if (lookupValue) {
            const latest = await supabase.from(item.table)
              .select(item.baseUpdatedAt ? 'updated_at' : 'id')
              .eq(lookupColumn, lookupValue).maybeSingle()
            if (latest.error) throw latest.error
            const hasConflict = item.baseUpdatedAt
              ? !latest.data || latest.data.updated_at !== item.baseUpdatedAt
              : Boolean(latest.data)
            if (hasConflict) {
              remaining.push({ ...item, conflict: true })
              continue
            }
          }
          const row = { ...item.row }
          delete row.pending_sync
          const synced = await supabase.from(item.table)
            .upsert(row, { onConflict: upsertConflictTarget(item.table) })
            .select('*').single()
          if (synced.error) throw synced.error
        } catch (syncError) {
          console.error('Could not sync an offline Flashcards change:', syncError)
          remaining.push(item)
        }
      }
      if (!cancelled) {
        localStorage.setItem(pendingKey(userId), JSON.stringify(remaining))
        const conflicts = remaining.filter((item) => item.conflict)
        setSyncConflicts(conflicts)
        if (conflicts.length) setNotice(`${conflicts.length} offline change(s) conflict with newer cloud data. Choose a copy to keep.`)
        else if (queue.length && !remaining.length) setNotice('Offline Flashcards changes synced.')
        else if (remaining.length) setError(`${remaining.length} offline change(s) could not sync. Reconnect and retry.`)
      }
    }
    synchronizeOfflineChanges()
    return () => { cancelled = true }
  }, [online, loading, userId])

  const activeDecks = useMemo(() => decks.filter((deck) => !deck.deleted_at), [decks])
  const cardDecks = useMemo(() => new Map(decks.map((deck) => [deck.id, deck])), [decks])
  const selectedDeck = decks.find((deck) => deck.id === selectedDeckId) || null
  const activeCards = useMemo(() => cards.filter((card) => {
    const parentDeck = cardDecks.get(card.deck_id)
    return !card.deleted_at && !card.archived_at && !parentDeck?.deleted_at
  }), [cards, cardDecks])
  const dueCards = useMemo(() => getDueCards(activeCards), [activeCards])
  const stats = useMemo(() => getFlashcardStats(cards, reviews), [cards, reviews])
  const todayGoal = Number(settings.daily_card_goal || 0)
  const todayPercent = todayGoal ? Math.min(100, Math.round(stats.studiedToday / todayGoal * 100)) : 100
  const todaySeconds = reviews
    .filter((review) => new Date(review.reviewed_at).toLocaleDateString() === new Date().toLocaleDateString())
    .reduce((sum, review) => sum + Number(review.time_taken_seconds || 0), 0)
  const goalSeconds = Number(settings.daily_time_goal_minutes || 0) * 60
  const activeReviewCount = dueCards.length
  const weekStart = new Date()
  weekStart.setHours(0, 0, 0, 0)
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7))
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  const weeklyStudied = reviews.filter((review) => new Date(review.reviewed_at) >= weekStart).length
  const monthlyStudied = reviews.filter((review) => new Date(review.reviewed_at) >= monthStart).length
  const allCategories = [...new Set([...DEFAULT_FLASHCARD_CATEGORIES, ...decks.map((deck) => deck.category).filter(Boolean)])].sort()

  const visibleDecks = useMemo(() => {
    const search = query.trim().toLowerCase()
    let result = decks.filter((deck) => view === 'trash' ? Boolean(deck.deleted_at) : !deck.deleted_at)
    if (search) result = result.filter((deck) => `${deck.name} ${deck.description} ${deck.subject} ${deck.category}`.toLowerCase().includes(search))
    if (view === 'favorites') result = result.filter((deck) => deck.is_favorite)
    if (view !== 'trash') result = result.filter((deck) => view === 'archive' ? Boolean(deck.archived_at) : !deck.archived_at)
    return result.sort((left, right) => sort === 'alphabetical'
      ? left.name.localeCompare(right.name)
      : new Date(right.updated_at || right.created_at) - new Date(left.updated_at || left.created_at))
  }, [decks, query, sort, view])

  const visibleCards = useMemo(() => {
    const search = query.trim().toLowerCase()
    let result = cards.filter((card) => {
      const deck = cardDecks.get(card.deck_id)
      if (view === 'trash') return Boolean(card.deleted_at) || Boolean(deck?.deleted_at)
      if (view === 'archive') return Boolean(card.archived_at) || Boolean(deck?.archived_at)
      if (card.deleted_at || card.archived_at || deck?.deleted_at || deck?.archived_at) return false
      if (selectedDeckId && card.deck_id !== selectedDeckId) return false
      if (view === 'favorites' && !card.is_favorite) return false
      if (view === 'difficult' && !card.is_difficult && card.difficulty !== 'hard') return false
      if (view === 'review' && !getDueCards([card]).length) return false
      if (statusFilter !== 'all' && card.status !== statusFilter) return false
      if (difficultyFilter !== 'all' && card.difficulty !== difficultyFilter) return false
      if (categoryFilter !== 'all' && deck?.category !== categoryFilter) return false
      if (tagFilter !== 'all' && !(card.tags || []).includes(tagFilter)) return false
      if (search && !`${card.question} ${card.answer} ${card.example} ${card.explanation} ${card.tags?.join(' ')} ${deck?.name}`.toLowerCase().includes(search)) return false
      return true
    })
    if (sort === 'alphabetical') result = result.sort((left, right) => left.question.localeCompare(right.question))
    else if (sort === 'most_studied') result = result.sort((left, right) => right.review_count - left.review_count)
    else if (sort === 'least_studied') result = result.sort((left, right) => left.review_count - right.review_count)
    else if (sort === 'difficult') result = result.sort((left, right) => Number(right.is_difficult) - Number(left.is_difficult) || right.incorrect_count - left.incorrect_count)
    else if (sort === 'accuracy_high') result = result.sort((left, right) => (right.correct_count / Math.max(1, right.review_count)) - (left.correct_count / Math.max(1, left.review_count)))
    else if (sort === 'accuracy_low') result = result.sort((left, right) => (left.correct_count / Math.max(1, left.review_count)) - (right.correct_count / Math.max(1, right.review_count)))
    else if (sort === 'due') result = result.sort((left, right) => new Date(left.next_review_at || 0) - new Date(right.next_review_at || 0))
    else result = result.sort((left, right) => new Date(right.updated_at || right.created_at) - new Date(left.updated_at || left.created_at))
    return result
  }, [cards, cardDecks, categoryFilter, difficultyFilter, query, selectedDeckId, sort, statusFilter, tagFilter, view])

  const studyCard = studySession ? cards.find((card) => card.id === studySession.cardIds[studySession.currentIndex]) : null
  const studyMediaUrls = mediaUrls.cardId === studyCard?.id ? mediaUrls : {}
  const editorMediaUrls = mediaUrls.cardId === cardForm.id ? mediaUrls : {}
  const studyDeckCards = useMemo(() => studySession?.cardIds.map((id) => cards.find((card) => card.id === id)).filter(Boolean) || [], [studySession?.cardIds, cards])
  const matchingGroup = useMemo(() => studyDeckCards.slice(studySession?.currentIndex || 0, (studySession?.currentIndex || 0) + 4), [studyDeckCards, studySession?.currentIndex])
  const answerOptions = useMemo(() => {
    if (!studySession || !studyCard || !['multiple_choice', 'true_false'].includes(studySession.mode)) return []
    if (studySession.mode === 'true_false') {
      const others = activeCards.filter((card) => card.id !== studyCard.id && card.answer !== studyCard.answer).sort((left, right) => left.id.localeCompare(right.id))
      const falseAnswer = others.length ? others[studySession.currentIndex % others.length].answer : studyCard.answer
      const statementAnswer = studySession.currentIndex % 3 === 0 || !others.length ? studyCard.answer : falseAnswer
      return [
        { value: 'true', label: 'True', correct: statementAnswer === studyCard.answer },
        { value: 'false', label: 'False', correct: statementAnswer !== studyCard.answer },
      ]
    }
    const distractors = activeCards.filter((card) => card.id !== studyCard.id && card.answer !== studyCard.answer).sort((left, right) => left.id.localeCompare(right.id))
    return seededShuffle([
      { value: studyCard.answer, label: studyCard.answer, correct: true },
      ...distractors.slice(0, 3).map((card) => ({ value: card.answer, label: card.answer, correct: false })),
    ], `${studyCard.id}-${studySession.currentIndex}`)
  }, [studySession, studyCard, activeCards])
  const trueFalseAnswer = useMemo(() => {
    if (!studySession || !studyCard) return ''
    const others = activeCards.filter((card) => card.id !== studyCard.id && card.answer !== studyCard.answer).sort((left, right) => left.id.localeCompare(right.id))
    if (studySession.currentIndex % 3 === 0 || !others.length) return studyCard.answer
    return others[studySession.currentIndex % others.length].answer
  }, [studySession, studyCard, activeCards])

  useEffect(() => {
    const previewCard = studyCard || cards.find((card) => card.id === cardForm.id)
    if (!previewCard || !online) return undefined
    let active = true
    async function loadMedia() {
      const paths = ['image_path', 'audio_path'].filter((field) => previewCard[field])
      const pairs = await Promise.all(paths.map(async (field) => {
        const result = await supabase.storage.from('flashcard-media').createSignedUrl(previewCard[field], 3600)
        if (result.error) {
          console.error('Could not create a Flashcards media link:', result.error)
          return [field, '']
        }
        return [field, result.data.signedUrl]
      }))
      if (active) setMediaUrls({ cardId: previewCard.id, ...Object.fromEntries(pairs) })
    }
    loadMedia()
    return () => { active = false }
  }, [studyCard, cards, cardForm.id, online])

  useEffect(() => {
    if (!settings.reminder_enabled || !online) return undefined
    const intervalId = window.setInterval(() => {
      const now = new Date()
      const date = localDateKey(now)
      const lastReminder = localStorage.getItem(`daylist-flashcards-reminder:${userId}`)
      const target = settings.reminder_time
      if (now.toTimeString().slice(0, 5) === target && lastReminder !== date && stats.studiedToday < todayGoal) {
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('Time for a quick review', { body: `${Math.max(0, todayGoal - stats.studiedToday)} cards left for today's goal.` })
          localStorage.setItem(`daylist-flashcards-reminder:${userId}`, date)
        }
      }
    }, 30000)
    return () => window.clearInterval(intervalId)
  }, [settings.reminder_enabled, settings.reminder_time, stats.studiedToday, todayGoal, userId, online])

  async function loadMoreCards() {
    if (loadingMore || !hasMoreCards || !online) return
    setLoadingMore(true)
    try {
      const start = cards.length
      const result = await supabase.from('flashcards').select('*')
        .order('position').order('created_at', { ascending: false }).range(start, start + 499)
      if (result.error) throw result.error
      const knownIds = new Set(cards.map((card) => card.id))
      const next = [...cards, ...(result.data || []).filter((card) => !knownIds.has(card.id))]
      commitRows('cards', setCards, next)
      setHasMoreCards((result.data || []).length === 500)
    } catch (loadError) {
      console.error('Could not load more flashcards:', loadError)
      setError('Could not load more flashcards. Please retry.')
    } finally {
      setLoadingMore(false)
    }
  }

  async function saveDeck(event) {
    event.preventDefault()
    const name = deckForm.name.trim()
    if (!name) return
    const duplicate = decks.find((deck) => !deck.deleted_at && deck.id !== deckForm.id && deck.name.toLowerCase() === name.toLowerCase())
    if (duplicate) {
      setError('A deck with that name already exists.')
      return
    }
    setSaving(true)
    setError('')
    const previous = decks.find((deck) => deck.id === deckForm.id)
    const row = {
      ...(previous || {}),
      id: previous?.id || crypto.randomUUID(),
      user_id: userId,
      name: name.slice(0, 100),
      description: deckForm.description.trim(),
      subject: deckForm.subject.trim().slice(0, 80),
      category: deckForm.category.trim().slice(0, 80) || 'General Knowledge',
      icon: deckForm.icon || '▰',
      color: /^#[0-9a-f]{6}$/i.test(deckForm.color) ? deckForm.color : '#4c9a7d',
      is_favorite: Boolean(deckForm.is_favorite),
      updated_at: new Date().toISOString(),
      created_at: previous?.created_at || new Date().toISOString(),
    }
    try {
      const saved = await saveRow('flashcard_decks', row, previous)
      const next = previous ? decks.map((deck) => deck.id === saved.id ? saved : deck) : [saved, ...decks]
      commitRows('decks', setDecks, next)
      setSelectedDeckId(saved.id)
      setDeckForm(emptyDeck())
      setShowDeckForm(false)
      setNotice(previous ? 'Deck updated.' : 'Deck created.')
    } catch (saveError) {
      console.error('Could not save flashcard deck:', saveError)
      setError(saveError.message || 'Could not save this deck.')
    } finally {
      setSaving(false)
    }
  }

  async function createDeck(name, category = 'General Knowledge') {
    const normalized = name.trim()
    if (!normalized) throw new Error('Enter a deck name first.')
    const existing = decks.find((deck) => !deck.deleted_at && deck.name.toLowerCase() === normalized.toLowerCase())
    if (existing) return existing
    const now = new Date().toISOString()
    const row = {
      ...emptyDeck(),
      id: crypto.randomUUID(),
      user_id: userId,
      name: normalized.slice(0, 100),
      category,
      created_at: now,
      updated_at: now,
    }
    const saved = await saveRow('flashcard_decks', row)
    commitRows('decks', setDecks, [saved, ...decks])
    return saved
  }

  function editDeck(deck) {
    setDeckForm({ ...emptyDeck(), ...deck })
    setShowDeckForm(true)
    setView('decks')
  }

  async function toggleDeckFavorite(deck) {
    const updated = { ...deck, is_favorite: !deck.is_favorite, updated_at: new Date().toISOString() }
    try {
      const saved = await saveRow('flashcard_decks', updated, deck)
      commitRows('decks', setDecks, decks.map((item) => item.id === deck.id ? saved : item))
    } catch (saveError) {
      console.error('Could not update deck favorite:', saveError)
      setError('Could not update this deck.')
    }
  }

  async function setDeckArchive(deck, archived) {
    const updated = { ...deck, archived_at: archived ? new Date().toISOString() : null, updated_at: new Date().toISOString() }
    try {
      const saved = await saveRow('flashcard_decks', updated, deck)
      commitRows('decks', setDecks, decks.map((item) => item.id === deck.id ? saved : item))
      setNotice(archived ? 'Deck archived.' : 'Deck restored.')
    } catch (saveError) {
      console.error('Could not update deck archive:', saveError)
      setError('Could not update this deck.')
    }
  }

  async function trashDeck(deck) {
    if (!window.confirm(`Move “${deck.name}” and its cards to Trash? You can restore them later.`)) return
    const now = new Date().toISOString()
    const updated = { ...deck, deleted_at: now, updated_at: now }
    try {
      const saved = await saveRow('flashcard_decks', updated, deck)
      commitRows('decks', setDecks, decks.map((item) => item.id === deck.id ? saved : item))
      setSelectedDeckId(null)
      setNotice('Deck moved to Trash.')
    } catch (saveError) {
      console.error('Could not move deck to Trash:', saveError)
      setError('Could not move this deck to Trash.')
    }
  }

  async function restoreDeck(deck) {
    const updated = { ...deck, deleted_at: null, archived_at: null, updated_at: new Date().toISOString() }
    try {
      const saved = await saveRow('flashcard_decks', updated, deck)
      commitRows('decks', setDecks, decks.map((item) => item.id === deck.id ? saved : item))
      setNotice('Deck restored.')
    } catch (saveError) {
      console.error('Could not restore deck:', saveError)
      setError('Could not restore this deck.')
    }
  }

  async function permanentlyDeleteDeck(deck) {
    if (!window.confirm(`Permanently delete “${deck.name}”, its cards, and review history? This cannot be undone.`)) return
    if (!online) {
      setError('Reconnect before permanently deleting a deck.')
      return
    }
    try {
      const deckCards = cards.filter((card) => card.deck_id === deck.id)
      const deleted = await supabase.from('flashcard_sessions').delete().eq('deck_id', deck.id)
      if (deleted.error) throw deleted.error
      const cardsDeleted = await supabase.from('flashcards').delete().eq('deck_id', deck.id)
      if (cardsDeleted.error) throw cardsDeleted.error
      const result = await supabase.from('flashcard_decks').delete().eq('id', deck.id)
      if (result.error) throw result.error
      const mediaPaths = deckCards.flatMap((card) => [card.image_path, card.audio_path].filter(Boolean))
      if (mediaPaths.length) {
        const mediaResult = await supabase.storage.from('flashcard-media').remove(mediaPaths)
        if (mediaResult.error) console.error('Could not remove deleted deck media:', mediaResult.error)
      }
      commitRows('cards', setCards, cards.filter((card) => card.deck_id !== deck.id))
      commitRows('reviews', setReviews, reviews.filter((review) => !cards.some((card) => card.deck_id === deck.id && card.id === review.card_id)))
      commitRows('sessions', setSessions, sessions.filter((session) => session.deck_id !== deck.id))
      commitRows('decks', setDecks, decks.filter((item) => item.id !== deck.id))
      if (selectedDeckId === deck.id) setSelectedDeckId(null)
      setNotice('Deck and its study history permanently deleted.')
    } catch (deleteError) {
      console.error('Could not permanently delete deck:', deleteError)
      setError('Could not permanently delete this deck. Refresh and retry.')
    }
  }

  function newCard() {
    setCardForm(emptyCard(selectedDeckId || activeDecks[0]?.id || ''))
    setShowCardForm(true)
    setView('cards')
    setError('')
  }

  function editCard(card) {
    setCardForm({
      ...emptyCard(card.deck_id),
      ...card,
      tags_text: (card.tags || []).join(', '),
    })
    setShowCardForm(true)
    setView('cards')
  }

  async function saveCard(event) {
    event.preventDefault()
    const question = cardForm.question.trim()
    const answer = cardForm.answer.trim()
    if (!question || !answer) return
    setSaving(true)
    setError('')
    try {
      let destination = decks.find((deck) => deck.id === cardForm.deck_id && !deck.deleted_at)
      if (!destination) destination = await createDeck('General')
      const previous = cards.find((card) => card.id === cardForm.id)
      const now = new Date().toISOString()
      const row = {
        ...(previous || {}),
        id: previous?.id || crypto.randomUUID(),
        user_id: userId,
        deck_id: destination.id,
        deck: destination.name,
        question: question.slice(0, 10000),
        answer: answer.slice(0, 20000),
        example: String(cardForm.example || '').slice(0, 10000),
        explanation: String(cardForm.explanation || '').slice(0, 20000),
        pronunciation: String(cardForm.pronunciation || '').slice(0, 1000),
        tags: tagList(cardForm.tags_text),
        difficulty: cardForm.difficulty || 'medium',
        is_favorite: Boolean(cardForm.is_favorite),
        is_difficult: Boolean(cardForm.is_difficult),
        image_path: cardForm.image_path || null,
        audio_path: cardForm.audio_path || null,
        position: previous?.position ?? cards.filter((card) => card.deck_id === destination.id).length,
        status: previous?.status || 'new',
        review_count: previous?.review_count || 0,
        repetitions: previous?.repetitions || 0,
        correct_count: previous?.correct_count || 0,
        incorrect_count: previous?.incorrect_count || 0,
        ease_factor: previous?.ease_factor || 2.5,
        interval_days: previous?.interval_days || 0,
        created_at: previous?.created_at || now,
        updated_at: now,
      }
      const saved = await saveRow('flashcards', row, previous)
      const nextCards = previous ? cards.map((card) => card.id === saved.id ? saved : card) : [saved, ...cards]
      commitRows('cards', setCards, nextCards)
      setSelectedDeckId(destination.id)
      setCardForm(emptyCard(destination.id))
      setShowCardForm(false)
      setNotice(previous ? 'Flashcard updated.' : 'Flashcard created.')
      const missingTags = row.tags.filter((name) => !tags.some((tag) => tag.name.toLowerCase() === name.toLowerCase()))
      for (const name of missingTags) {
        const tag = await saveRow('flashcard_tags', { id: crypto.randomUUID(), user_id: userId, name, color: '#4c9a7d', created_at: now })
        setTags((current) => {
          const next = [...current.filter((item) => item.name.toLowerCase() !== name.toLowerCase()), tag]
          writeCache({ tags: next })
          return next
        })
      }
    } catch (saveError) {
      console.error('Could not save flashcard:', saveError)
      setError(saveError.message || 'Could not save this flashcard.')
    } finally {
      setSaving(false)
    }
  }

  async function duplicateCard(card) {
    const duplicate = {
      ...card,
      id: crypto.randomUUID(),
      question: `${card.question} (copy)`,
      status: 'new',
      review_count: 0,
      repetitions: 0,
      correct_count: 0,
      incorrect_count: 0,
      ease_factor: 2.5,
      interval_days: 0,
      last_reviewed_at: null,
      next_review_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    delete duplicate.pending_sync
    try {
      const saved = await saveRow('flashcards', duplicate)
      commitRows('cards', setCards, [saved, ...cards])
      setNotice('Flashcard duplicated.')
    } catch (saveError) {
      console.error('Could not duplicate flashcard:', saveError)
      setError('Could not duplicate this flashcard.')
    }
  }

  async function updateCard(card, patch, message = '') {
    const updated = { ...card, ...patch, updated_at: new Date().toISOString() }
    try {
      const saved = await saveRow('flashcards', updated, card)
      commitRows('cards', setCards, cards.map((item) => item.id === card.id ? saved : item))
      if (message) setNotice(message)
    } catch (saveError) {
      console.error('Could not update flashcard:', saveError)
      setError('Could not update this flashcard.')
    }
  }

  async function trashCard(card) {
    const updated = { ...card, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }
    await updateCard(card, updated, 'Flashcard moved to Trash.')
  }

  async function restoreCard(card) {
    const parentDeck = decks.find((deck) => deck.id === card.deck_id)
    if (parentDeck?.deleted_at) {
      try {
        const deckRow = { ...parentDeck, deleted_at: null, archived_at: null, updated_at: new Date().toISOString() }
        const savedDeck = await saveRow('flashcard_decks', deckRow, parentDeck)
        commitRows('decks', setDecks, decks.map((deck) => deck.id === savedDeck.id ? savedDeck : deck))
      } catch (restoreError) {
        console.error('Could not restore the parent deck:', restoreError)
        setError('Could not restore the parent deck. The card remains in Trash.')
        return
      }
    }
    await updateCard(card, { deleted_at: null, archived_at: null }, 'Flashcard restored.')
  }

  async function permanentlyDeleteCard(card) {
    if (!window.confirm('Permanently delete this flashcard and its review history?')) return
    if (!online) {
      setError('Reconnect before permanently deleting a flashcard.')
      return
    }
    const result = await supabase.from('flashcards').delete().eq('id', card.id)
    if (result.error) {
      console.error('Could not permanently delete flashcard:', result.error)
      setError('Could not permanently delete this flashcard.')
      return
    }
    commitRows('cards', setCards, cards.filter((item) => item.id !== card.id))
    commitRows('reviews', setReviews, reviews.filter((item) => item.card_id !== card.id))
    const mediaPaths = [card.image_path, card.audio_path].filter(Boolean)
    if (mediaPaths.length) {
      const mediaResult = await supabase.storage.from('flashcard-media').remove(mediaPaths)
      if (mediaResult.error) console.error('Could not remove deleted card media:', mediaResult.error)
    }
    setNotice('Flashcard permanently deleted.')
  }

  async function resetCardProgress(card) {
    if (!window.confirm('Reset this card to New? Its historical review records will be kept.')) return
    await updateCard(card, {
      status: 'new',
      difficulty: 'medium',
      is_difficult: false,
      review_count: 0,
      repetitions: 0,
      correct_count: 0,
      incorrect_count: 0,
      ease_factor: 2.5,
      interval_days: 0,
      last_reviewed_at: null,
      next_review_at: null,
    }, 'Card progress reset. Historical reviews remain in statistics.')
  }

  async function uploadMedia(event, field) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const card = cards.find((item) => item.id === cardForm.id)
    if (!card) {
      setError('Save the flashcard before attaching an image or audio file.')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Flashcard media must be 10 MB or smaller.')
      return
    }
    if (field === 'image_path' && !file.type.startsWith('image/')) {
      setError('Choose an image file.')
      return
    }
    if (field === 'audio_path' && !file.type.startsWith('audio/')) {
      setError('Choose an audio file.')
      return
    }
    if (!online) {
      setError('Reconnect before uploading card media.')
      return
    }
    const path = `${userId}/${card.id}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-90)}`
    try {
      const uploaded = await supabase.storage.from('flashcard-media').upload(path, file, { upsert: false })
      if (uploaded.error) throw uploaded.error
      const oldPath = card[field]
      const saved = await saveRow('flashcards', { ...card, [field]: path, updated_at: new Date().toISOString() }, card)
      commitRows('cards', setCards, cards.map((item) => item.id === card.id ? saved : item))
      setCardForm((current) => ({ ...current, [field]: path }))
      if (oldPath) {
        const removed = await supabase.storage.from('flashcard-media').remove([oldPath])
        if (removed.error) console.error('Could not remove replaced flashcard media:', removed.error)
      }
      setNotice(field === 'image_path' ? 'Image attached.' : 'Audio attached.')
    } catch (uploadError) {
      console.error('Could not upload flashcard media:', uploadError)
      setError(uploadError.message || 'Could not upload this file.')
    }
  }

  async function duplicateDeck(deck) {
    setSaving(true)
    try {
      const created = await createDeck(`${deck.name} copy`, deck.category)
      const sourceCards = cards.filter((card) => card.deck_id === deck.id && !card.deleted_at)
      const copies = []
      for (const card of sourceCards) {
        const copy = {
          ...card,
          id: crypto.randomUUID(),
          deck_id: created.id,
          deck: created.name,
          status: 'new',
          review_count: 0,
          repetitions: 0,
          correct_count: 0,
          incorrect_count: 0,
          interval_days: 0,
          ease_factor: 2.5,
          last_reviewed_at: null,
          next_review_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }
        delete copy.pending_sync
        copies.push(await saveRow('flashcards', copy))
      }
      commitRows('cards', setCards, [...copies, ...cards])
      setNotice(`Deck duplicated with ${copies.length} card(s).`)
    } catch (duplicateError) {
      console.error('Could not duplicate deck:', duplicateError)
      setError('The deck could not be fully duplicated. Refresh to see saved cards.')
    } finally {
      setSaving(false)
    }
  }

  async function saveSettings(patch) {
    const next = { ...settings, ...patch, user_id: userId, updated_at: new Date().toISOString() }
    setSettings(next)
    writeCache({ settings: next })
    try {
      const saved = await saveRow('flashcard_settings', next, settings.user_id ? settings : null)
      setSettings({ ...defaultSettings, ...saved })
      writeCache({ settings: { ...defaultSettings, ...saved } })
    } catch (saveError) {
      console.error('Could not save Flashcards settings:', saveError)
      setError(saveError.message || 'Could not save Flashcards settings.')
    }
  }

  async function saveCustomTemplate(event) {
    event?.preventDefault()
    const name = customTemplateName.trim()
    if (!name || !cardForm.question.trim() || !cardForm.answer.trim()) return
    try {
      const row = {
        id: crypto.randomUUID(),
        user_id: userId,
        name,
        question: cardForm.question,
        answer: cardForm.answer,
        example: cardForm.example || '',
        explanation: cardForm.explanation || '',
        pronunciation: cardForm.pronunciation || '',
        created_at: new Date().toISOString(),
      }
      const saved = await saveRow('flashcard_templates', row)
      const next = [...templates, saved]
      setTemplates(next)
      writeCache({ templates: next })
      setCustomTemplateName('')
      setNotice('Custom card template saved.')
    } catch (saveError) {
      console.error('Could not save flashcard template:', saveError)
      setError('Could not save this template.')
    }
  }

  async function deleteTemplate(template) {
    if (!window.confirm(`Delete the “${template.name}” template?`)) return
    if (!online) {
      setError('Reconnect before deleting a template.')
      return
    }
    const result = await supabase.from('flashcard_templates').delete().eq('id', template.id)
    if (result.error) {
      console.error('Could not delete flashcard template:', result.error)
      setError('Could not delete this template.')
      return
    }
    const next = templates.filter((item) => item.id !== template.id)
    setTemplates(next)
    writeCache({ templates: next })
  }

  function applyTemplate(template) {
    setCardForm((current) => ({
      ...current,
      question: template.question || '',
      answer: template.answer || '',
      example: template.example || '',
      explanation: template.explanation || '',
      pronunciation: template.pronunciation || '',
    }))
  }

  function startNewDeck() {
    setDeckForm(emptyDeck())
    setShowDeckForm(true)
    setView('decks')
  }

  function startStudy(mode = settings.default_mode, filter = 'all') {
    const source = activeCards.filter((card) => !selectedDeckId || card.deck_id === selectedDeckId)
    let candidates = filter === 'due' ? getDueCards(source)
      : filter === 'difficult' ? source.filter((card) => card.is_difficult || card.difficulty === 'hard')
        : filter === 'favorites' ? source.filter((card) => card.is_favorite)
          : filter === 'new' ? source.filter((card) => card.status === 'new')
            : filter === 'incorrect' ? source.filter((card) => card.incorrect_count > 0)
              : source
    candidates = candidates.filter((card) => filter === 'all' || card.status !== 'mastered' || filter === 'favorites')
    if (settings.shuffle_by_default) candidates = shuffleItems(candidates)
    const count = Math.max(1, Math.min(500, Number(sessionCount) || settings.default_card_count))
    const selectedCards = candidates.slice(0, count)
    if (!selectedCards.length) {
      setError(filter === 'due' ? 'No cards are due. You are all caught up.' : 'No cards match this study session.')
      return
    }
    const now = new Date().toISOString()
    const session = {
      id: crypto.randomUUID(),
      user_id: userId,
      deck_id: selectedDeckId || null,
      mode,
      started_at: now,
      completed_at: null,
      planned_count: selectedCards.length,
      studied_count: 0,
      correct_answers: 0,
      incorrect_answers: 0,
      duration_seconds: 0,
    }
    const localStudy = {
      ...session,
      cardIds: selectedCards.map((card) => card.id),
      currentIndex: 0,
      reviewedCardIds: [],
      revealed: false,
      startedAt: now,
      cardStartedAt: new Date().getTime(),
    }
    setSaving(true)
    setError('')
    saveRow('flashcard_sessions', session).then((saved) => {
      const active = { ...localStudy, ...saved, cardIds: localStudy.cardIds, currentIndex: 0, reviewedCardIds: [], revealed: false, startedAt: now, cardStartedAt: new Date().getTime() }
      setStudySession(active)
      setPausedStudy(null)
      writeCache({ activeStudy: active, pausedStudy: null })
      setView('study')
      setWrittenAnswer('')
      setMatchingAnswers({})
      setNotice(`Study session started · ${selectedCards.length} card(s).`)
    }).catch((sessionError) => {
      console.error('Could not start study session:', sessionError)
      setError(sessionError.message || 'Could not start this study session.')
    }).finally(() => setSaving(false))
  }

  async function saveSessionProgress(next) {
    const elapsed = Math.max(0, Math.floor((new Date().getTime() - new Date(next.startedAt || next.started_at).getTime()) / 1000))
    const row = {
      id: next.id,
      user_id: userId,
      deck_id: next.deck_id || null,
      mode: next.mode,
      started_at: next.started_at || next.startedAt,
      completed_at: next.completed_at || null,
      planned_count: next.planned_count,
      studied_count: next.studied_count,
      correct_answers: next.correct_answers,
      incorrect_answers: next.incorrect_answers,
      duration_seconds: elapsed,
      updated_at: new Date().toISOString(),
    }
    const saved = await saveRow('flashcard_sessions', row)
    const nextSessions = [saved, ...sessions.filter((session) => session.id !== saved.id)]
    commitRows('sessions', setSessions, nextSessions)
    return saved
  }

  async function recordRatings(ratings, { advance = true, result = null } = {}) {
    if (!studySession || !ratings.length) return false
    setSaving(true)
    setError('')
    let nextCards = [...cards]
    let nextReviews = [...reviews]
    let reviewedIds = [...studySession.reviewedCardIds]
    let correctCount = studySession.correct_answers
    let incorrectCount = studySession.incorrect_answers
    let studiedCount = studySession.studied_count
    let updatedSessionRow = null
    try {
      for (const item of ratings) {
        const card = nextCards.find((candidate) => candidate.id === item.card.id)
        if (!card || reviewedIds.includes(card.id)) continue
        const elapsed = Math.max(0, Math.floor((new Date().getTime() - (studySession.cardStartedAt || new Date().getTime())) / 1000))
        let updatedCard
        let review
        if (navigator.onLine) {
          const recorded = await supabase.rpc('record_flashcard_review', {
            p_card_id: card.id,
            p_session_id: studySession.id,
            p_rating: item.rating,
            p_response: item.response || '',
            p_time_taken_seconds: elapsed,
            p_review_again_minutes: settings.review_again_minutes,
            p_spaced_repetition_enabled: settings.spaced_repetition_enabled,
          })
          if (recorded.error) throw recorded.error
          const row = Array.isArray(recorded.data) ? recorded.data[0] : recorded.data
          updatedCard = row.card
          review = row.review
          updatedSessionRow = row.session
        } else {
          const progress = scheduleReview(card, item.rating, new Date(), settings.review_again_minutes, settings.spaced_repetition_enabled)
          updatedCard = await saveRow('flashcards', { ...card, ...progress, updated_at: new Date().toISOString() }, card)
          review = await saveRow('flashcard_reviews', {
            id: crypto.randomUUID(),
            user_id: userId,
            card_id: card.id,
            session_id: studySession.id,
            rating: item.rating,
            was_correct: item.rating !== 'again',
            response: item.response || '',
            time_taken_seconds: elapsed,
            reviewed_at: new Date().toISOString(),
            interval_days: progress.interval_days,
            next_review_at: progress.next_review_at,
          })
        }
        nextCards = nextCards.map((candidate) => candidate.id === updatedCard.id ? updatedCard : candidate)
        nextReviews = [review, ...nextReviews.filter((existing) => existing.id !== review.id)]
        reviewedIds.push(card.id)
        studiedCount += 1
        if (item.rating === 'again') incorrectCount += 1
        else correctCount += 1
      }
      if (updatedSessionRow) {
        studiedCount = updatedSessionRow.studied_count
        correctCount = updatedSessionRow.correct_answers
        incorrectCount = updatedSessionRow.incorrect_answers
      }
      commitRows('cards', setCards, nextCards)
      commitRows('reviews', setReviews, nextReviews)
      let sessionNext = {
        ...studySession,
        reviewedCardIds: reviewedIds,
        studied_count: studiedCount,
        correct_answers: correctCount,
        incorrect_answers: incorrectCount,
        revealed: false,
        result,
        cardStartedAt: new Date().getTime(),
      }
      if (!navigator.onLine) {
        const savedSession = await saveSessionProgress(sessionNext)
        sessionNext = { ...sessionNext, updated_at: savedSession.updated_at }
      } else if (updatedSessionRow) {
        sessionNext = { ...sessionNext, updated_at: updatedSessionRow.updated_at }
        const nextSessions = [updatedSessionRow, ...sessions.filter((session) => session.id !== updatedSessionRow.id)]
        commitRows('sessions', setSessions, nextSessions)
      }
      if (advance) {
        const count = ratings.filter((item) => !studySession.reviewedCardIds.includes(item.card.id)).length
        await advanceStudy(count, sessionNext)
      } else {
        setStudySession(sessionNext)
        writeCache({ activeStudy: sessionNext })
      }
      return true
    } catch (reviewError) {
      console.error('Could not save flashcard review:', reviewError)
      setError(reviewError.message || 'Could not save this review. Your answer has not been counted.')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function advanceStudy(count = 1, source = studySession) {
    if (!source) return
    const nextIndex = Math.min(source.cardIds.length, source.currentIndex + count)
    if (nextIndex >= source.cardIds.length) {
      await finishStudy({ ...source, currentIndex: nextIndex, revealed: false })
      return
    }
    const next = { ...source, currentIndex: nextIndex, revealed: false, result: null, cardStartedAt: new Date().getTime() }
    setStudySession(next)
    setWrittenAnswer('')
    setMatchingAnswers({})
    writeCache({ activeStudy: next })
  }

  async function finishStudy(source = studySession) {
    if (!source) return
    try {
      const completed = {
        ...source,
        completed_at: new Date().toISOString(),
        duration_seconds: Math.max(0, Math.floor((new Date().getTime() - new Date(source.startedAt || source.started_at).getTime()) / 1000)),
      }
      await saveSessionProgress(completed)
      setStudySession(null)
      setPausedStudy(null)
      writeCache({ activeStudy: null, pausedStudy: null })
      setView('dashboard')
      setNotice(`Session complete · ${completed.studied_count} studied · ${completed.correct_answers} correct · ${completed.incorrect_answers} to review.`)
    } catch (finishError) {
      console.error('Could not finish study session:', finishError)
      setError('Session progress could not be saved. Stay online and retry.')
    }
  }

  function pauseStudy() {
    if (!studySession) return
    setPausedStudy(studySession)
    setStudySession(null)
    writeCache({ activeStudy: null, pausedStudy: studySession })
    setView('dashboard')
    setNotice('Study session paused. Your progress is saved on this device.')
  }

  function resumeStudy() {
    if (!pausedStudy) return
    setStudySession({ ...pausedStudy, cardStartedAt: new Date().getTime() })
    setPausedStudy(null)
    writeCache({ activeStudy: pausedStudy, pausedStudy: null })
    setView('study')
  }

  function flipStudyCard() {
    if (!studySession || !studyCard) return
    const next = { ...studySession, revealed: !studySession.revealed }
    setStudySession(next)
    writeCache({ activeStudy: next })
  }

  async function submitQuiz(value, correct) {
    if (!studyCard || studySession.reviewedCardIds.includes(studyCard.id)) return
    const result = {
      correct,
      response: value,
      correctAnswer: studySession.mode === 'true_false' ? (trueFalseAnswer === studyCard.answer ? 'True' : 'False') : studyCard.answer,
    }
    const saved = await recordRatings([{
      card: studyCard,
      rating: correct ? 'good' : 'again',
      response: value,
    }], { advance: false, result })
    if (saved && settings.auto_advance) window.setTimeout(() => advanceStudy(), 900)
  }

  async function checkWrittenAnswer(event) {
    event.preventDefault()
    if (!studyCard) return
    const correct = compareAnswers(writtenAnswer, studyCard.answer)
    const next = {
      ...studySession,
      result: { correct, response: writtenAnswer, correctAnswer: studyCard.answer },
    }
    setStudySession(next)
    writeCache({ activeStudy: next })
  }

  async function submitMatching(event) {
    event.preventDefault()
    const ratings = matchingGroup.map((card) => ({
      card,
      rating: matchingAnswers[card.id] === card.id ? 'good' : 'again',
      response: matchingGroup.find((match) => match.id === matchingAnswers[card.id])?.answer || '',
    }))
    await recordRatings(ratings, { advance: true })
  }

  async function startReview(mode = settings.default_mode, filter = 'due') {
    startStudy(mode, filter)
  }

  async function handleImport(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const extension = file.name.split('.').pop().toLowerCase()
    const format = extension === 'json' ? 'json' : extension === 'txt' ? 'text' : 'csv'
    try {
      const parsed = parseFlashcardImport(await file.text(), format)
      const valid = validateImportedCards(parsed)
      const duplicates = valid.filter((row) => cards.some((card) => card.deck_id === (selectedDeckId || cardForm.deck_id)
        && card.question.trim().toLowerCase() === row.question.toLowerCase()
        && card.answer.trim().toLowerCase() === row.answer.toLowerCase())).length
      setImportPreview({ valid, invalid: parsed.length - valid.length, duplicates, filename: file.name })
      setError('')
    } catch (importError) {
      console.error('Could not read flashcard import:', importError)
      setError(importError.message || 'Could not read this import file.')
    }
  }

  async function confirmImport() {
    if (!importPreview) return
    setSaving(true)
    let imported = 0
    let skipped = 0
    let nextCards = [...cards]
    try {
      const deck = decks.find((item) => item.id === selectedDeckId) || activeDecks[0] || await createDeck('Imported Cards', 'Personal Study')
      for (const item of importPreview.valid) {
        const duplicate = nextCards.some((card) => card.deck_id === deck.id
          && card.question.trim().toLowerCase() === item.question.toLowerCase()
          && card.answer.trim().toLowerCase() === item.answer.toLowerCase())
        if (duplicate) {
          skipped += 1
          continue
        }
        const now = new Date().toISOString()
        const saved = await saveRow('flashcards', {
          ...emptyCard(deck.id),
          id: crypto.randomUUID(),
          user_id: userId,
          deck_id: deck.id,
          deck: deck.name,
          question: item.question,
          answer: item.answer,
          example: item.example || '',
          explanation: item.explanation || '',
          pronunciation: item.pronunciation || '',
          tags: item.tags || [],
          status: 'new',
          created_at: now,
          updated_at: now,
        })
        nextCards = [saved, ...nextCards]
        imported += 1
      }
      commitRows('cards', setCards, nextCards)
      setSelectedDeckId(deck.id)
      setImportPreview(null)
      setNotice(`Imported ${imported} card(s); skipped ${skipped} duplicate(s).`)
    } catch (importError) {
      console.error('Could not import flashcards:', importError)
      commitRows('cards', setCards, nextCards)
      setError(`Imported ${imported} card(s) before an error: ${importError.message || 'please retry.'}`)
    } finally {
      setSaving(false)
    }
  }

  function exportDeck(deck, format = 'json') {
    const deckCards = cards.filter((card) => card.deck_id === deck.id && !card.deleted_at)
    const filename = deck.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'flashcards'
    if (format === 'json') {
      downloadFile(`${filename}.json`, JSON.stringify({ deck, cards: deckCards }, null, 2), 'application/json')
    } else if (format === 'text') {
      downloadFile(`${filename}.txt`, deckCards.map((card) => `${card.question}\t${card.answer}`).join('\n'), 'text/plain')
    } else {
      const rows = [
        ['Question', 'Answer', 'Example', 'Explanation', 'Pronunciation', 'Tags'],
        ...deckCards.map((card) => [card.question, card.answer, card.example, card.explanation, card.pronunciation, (card.tags || []).join('; ')])
      ]
      downloadFile(`${filename}.csv`, rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8')
    }
  }

  function exportBackup() {
    downloadFile(`flashcards-backup-${localDateKey(new Date())}.json`, JSON.stringify({
      version: 1,
      exported_at: new Date().toISOString(),
      decks,
      cards,
      reviews,
      sessions,
      tags,
      settings,
    }, null, 2), 'application/json')
  }

  async function scheduleStudy(event, deck) {
    event.preventDefault()
    if (!scheduleDate) return
    const eventRow = {
      id: crypto.randomUUID(),
      user_id: userId,
      title: `Study: ${deck.name}`,
      description: `Review ${deck.name} flashcards. Current due cards: ${getDueCards(cards.filter((card) => card.deck_id === deck.id)).length}.`,
      event_date: scheduleDate,
      category: 'Study',
      color: deck.color || '#4c9a7d',
      status: 'scheduled',
      recurrence: { frequency: 'none', interval: 1, weekdays: [] },
    }
    try {
      const saved = await saveRow('calendar_events', eventRow)
      setNotice(`Study session scheduled for ${saved.event_date}.`)
    } catch (scheduleError) {
      console.error('Could not schedule flashcard study:', scheduleError)
      setError('Could not add this study session to Calendar. Apply the latest schema and check your connection.')
    }
  }

  async function requestReminderPermission() {
    if (!('Notification' in window)) {
      setError('This browser does not support notifications.')
      return
    }
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      setError('Notification permission was not granted.')
      return
    }
    await saveSettings({ reminder_enabled: true })
    setNotice('Daily study reminder enabled while the app is open.')
  }

  async function resolveSyncConflict(item, keepLocal) {
    try {
      let resolvedRow = null
      if (keepLocal) {
        const row = ['flashcard_reviews', 'flashcard_templates'].includes(item.table)
          ? { ...item.row }
          : { ...item.row, updated_at: new Date().toISOString() }
        delete row.pending_sync
        const result = await supabase.from(item.table).upsert(row, { onConflict: upsertConflictTarget(item.table) }).select('*').single()
        if (result.error) throw result.error
        resolvedRow = result.data
      } else {
        const lookupColumn = item.table === 'flashcard_settings' ? 'user_id' : 'id'
        const lookupValue = item.table === 'flashcard_settings' ? item.row.user_id : item.row.id
        const result = await supabase.from(item.table).select('*').eq(lookupColumn, lookupValue).maybeSingle()
        if (result.error) throw result.error
        resolvedRow = result.data
      }
      if (resolvedRow && item.table === 'flashcards') {
        commitRows('cards', setCards, cards.map((card) => card.id === resolvedRow.id ? resolvedRow : card))
      } else if (resolvedRow && item.table === 'flashcard_decks') {
        commitRows('decks', setDecks, decks.map((deck) => deck.id === resolvedRow.id ? resolvedRow : deck))
      } else if (resolvedRow && item.table === 'flashcard_reviews') {
        commitRows('reviews', setReviews, [resolvedRow, ...reviews.filter((review) => review.id !== resolvedRow.id)])
      } else if (resolvedRow && item.table === 'flashcard_sessions') {
        commitRows('sessions', setSessions, [resolvedRow, ...sessions.filter((session) => session.id !== resolvedRow.id)])
      } else if (resolvedRow && item.table === 'flashcard_tags') {
        const next = [...tags.filter((tag) => tag.id !== resolvedRow.id), resolvedRow]
        setTags(next)
        writeCache({ tags: next })
      } else if (resolvedRow && item.table === 'flashcard_templates') {
        const next = [...templates.filter((template) => template.id !== resolvedRow.id), resolvedRow]
        setTemplates(next)
        writeCache({ templates: next })
      } else if (resolvedRow && item.table === 'flashcard_settings') {
        setSettings({ ...defaultSettings, ...resolvedRow })
        writeCache({ settings: { ...defaultSettings, ...resolvedRow } })
      }
      const queue = readLocal(pendingKey(userId), [])
      const nextQueue = queue.filter((candidate) => candidate.table !== item.table || queuedRowKey(candidate.table, candidate.row) !== queuedRowKey(item.table, item.row))
      localStorage.setItem(pendingKey(userId), JSON.stringify(nextQueue))
      setSyncConflicts(nextQueue.filter((candidate) => candidate.conflict))
      setNotice('Offline change conflict resolved.')
    } catch (resolveError) {
      console.error('Could not resolve Flashcards sync conflict:', resolveError)
      setError('Could not resolve this sync conflict. Please retry.')
    }
  }

  function viewAs(nextView) {
    setView(nextView)
    setQuery('')
    setError('')
    if (nextView !== 'cards' && nextView !== 'decks') setSelectedDeckId(null)
  }

  function deckCardCount(deckId) {
    return cards.filter((card) => card.deck_id === deckId && !card.deleted_at).length
  }

  function deckProgress(deckId) {
    const deckCards = cards.filter((card) => card.deck_id === deckId && !card.deleted_at && !card.archived_at)
    const mastered = deckCards.filter((card) => card.status === 'mastered').length
    return deckCards.length ? Math.round(mastered / deckCards.length * 100) : 0
  }

  function goToDeck(deck) {
    setSelectedDeckId(deck.id)
    setView('cards')
    setQuery('')
  }

  async function changeCardTagColor(tag, color) {
    const row = { ...tag, color, updated_at: new Date().toISOString() }
    try {
      const saved = await saveRow('flashcard_tags', row, tag)
      const next = tags.map((item) => item.id === tag.id ? saved : item)
      setTags(next)
      writeCache({ tags: next })
    } catch (tagError) {
      console.error('Could not change flashcard tag color:', tagError)
      setError('Could not change this tag color.')
    }
  }

  async function deleteCardTag(tag) {
    if (!window.confirm(`Remove “${tag.name}” from all flashcards?`)) return
    if (!online) {
      setError('Reconnect before deleting a tag.')
      return
    }
    try {
      const affected = cards.filter((card) => (card.tags || []).includes(tag.name))
      const changed = []
      for (const card of affected) {
        const updated = await saveRow('flashcards', { ...card, tags: card.tags.filter((name) => name !== tag.name), updated_at: new Date().toISOString() }, card)
        changed.push(updated)
      }
      if (online) {
        const result = await supabase.from('flashcard_tags').delete().eq('id', tag.id)
        if (result.error) throw result.error
      }
      commitRows('cards', setCards, cards.map((card) => changed.find((item) => item.id === card.id) || card))
      const next = tags.filter((item) => item.id !== tag.id)
      setTags(next)
      writeCache({ tags: next })
      setNotice('Tag removed from flashcards.')
    } catch (tagError) {
      console.error('Could not delete flashcard tag:', tagError)
      setError('Some cards may have changed, but the tag could not be deleted.')
    }
  }

  const matchingChoiceOrder = useMemo(
    () => seededShuffle(matchingGroup, `${studySession?.id || ''}-${studySession?.currentIndex || 0}`),
    [matchingGroup, studySession?.id, studySession?.currentIndex],
  )

  function renderDeckCard(deck) {
    const count = deckCardCount(deck.id)
    const deckDue = getDueCards(cards.filter((card) => card.deck_id === deck.id)).length
    return (
      <article className="flash-deck-card" key={deck.id} style={{ '--flash-deck-color': deck.color || '#4c9a7d' }}>
        <button className="flash-deck-main" type="button" onClick={() => goToDeck(deck)}>
          <span className="flash-deck-icon">{deck.icon || '▰'}</span>
          <span className="flash-deck-name">{deck.name}</span>
          <small>{deck.subject || deck.category || 'General'} · {count} cards</small>
          <span className="flash-deck-progress"><i style={{ width: `${deckProgress(deck.id)}%` }} /></span>
          <small>{deckProgress(deck.id)}% mastered · {deckDue} due</small>
        </button>
        <div className="flash-deck-actions">
          <button type="button" aria-label={`${deck.is_favorite ? 'Remove' : 'Add'} ${deck.name} favorite`} onClick={() => toggleDeckFavorite(deck)}>{deck.is_favorite ? '★' : '☆'}</button>
          <button type="button" onClick={() => editDeck(deck)}>Edit</button>
          <button type="button" onClick={() => duplicateDeck(deck)}>Duplicate</button>
          <button type="button" onClick={() => setDeckArchive(deck, !deck.archived_at)}>{deck.archived_at ? 'Restore' : 'Archive'}</button>
          <button type="button" onClick={() => trashDeck(deck)}>Trash</button>
          <details><summary>More</summary><div>
            <label>Study date<input type="date" value={scheduleDate} onChange={(event) => setScheduleDate(event.target.value)} /></label>
            <button type="button" onClick={(event) => scheduleStudy(event, deck)}>Schedule study in Calendar</button>
            <button type="button" onClick={() => exportDeck(deck, 'json')}>Export JSON</button>
            <button type="button" onClick={() => exportDeck(deck, 'csv')}>Export CSV</button>
            <button type="button" onClick={() => permanentlyDeleteDeck(deck)}>Delete forever</button>
          </div></details>
        </div>
      </article>
    )
  }

  function renderCardRow(card) {
    const deck = cardDecks.get(card.deck_id)
    const trashed = Boolean(card.deleted_at || deck?.deleted_at)
    const archived = Boolean(card.archived_at || deck?.archived_at)
    return (
      <article className={`flash-card-row ${studyCard?.id === card.id ? 'is-current' : ''}`} key={card.id}>
        <button className="flash-card-summary" type="button" onClick={() => editCard(card)}>
          <strong>{card.question}</strong>
          <span>{card.answer}</span>
          <small>{deck?.name || card.deck} · {card.status} · {card.review_count} reviews{card.next_review_at ? ` · due ${new Date(card.next_review_at).toLocaleDateString()}` : ''}</small>
          {(card.tags || []).length > 0 && <span className="flash-tag-list">{card.tags.map((tag) => <i key={tag}>{tag}</i>)}</span>}
        </button>
        <div className="flash-card-actions">
          {!trashed && !archived && <>
            <button type="button" aria-label={`${card.is_favorite ? 'Remove' : 'Add'} favorite`} onClick={() => updateCard(card, { is_favorite: !card.is_favorite })}>{card.is_favorite ? '★' : '☆'}</button>
            <button type="button" onClick={() => editCard(card)}>Edit</button>
            <button type="button" onClick={() => duplicateCard(card)}>Copy</button>
            <button type="button" onClick={() => resetCardProgress(card)}>Reset progress</button>
            <button type="button" onClick={() => updateCard(card, { archived_at: new Date().toISOString() }, 'Flashcard archived.')}>Archive</button>
            <button type="button" onClick={() => trashCard(card)}>Trash</button>
          </>}
          {(trashed || archived) && <>
            <button type="button" onClick={() => restoreCard(card)}>Restore</button>
            <button type="button" onClick={() => permanentlyDeleteCard(card)}>Delete forever</button>
          </>}
        </div>
      </article>
    )
  }

  function renderStudyCard() {
    if (!studySession || !studyCard) return (
      <section className="flash-study-empty">
        <span>✦</span><h2>{studySession ? 'This session is complete' : 'Ready when you are'}</h2>
        <p>Start a study session to review new cards or the cards that are due.</p>
        <button className="save-button" type="button" onClick={() => startStudy()}>Start studying</button>
      </section>
    )
    const position = studySession.currentIndex + 1
    const reviewed = studySession.reviewedCardIds.includes(studyCard.id)
    const choices = answerOptions
    const selectedMatches = matchingGroup.map((card) => matchingAnswers[card.id]).filter(Boolean)
    const matchingDone = matchingGroup.length > 0
      && selectedMatches.length === matchingGroup.length
      && new Set(selectedMatches).size === matchingGroup.length
    function handleStudyKeys(event) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)) return
      if (event.key === ' ' && event.target === event.currentTarget && ['standard', 'memorization'].includes(studySession.mode)) {
        event.preventDefault()
        flipStudyCard()
      } else if (event.key === 'ArrowRight' && studySession.mode === 'standard' && reviewed) {
        advanceStudy()
      } else if (event.key === 'ArrowLeft') {
        setStudySession((current) => current && ({ ...current, currentIndex: Math.max(0, current.currentIndex - 1), revealed: false }))
      }
    }
    return (
      <section className="flash-study-panel" tabIndex={0} onKeyDown={handleStudyKeys}>
        <div className="flash-study-topline">
          <span>{FLASHCARD_MODES.find(([id]) => id === studySession.mode)?.[1]} · {position} of {studySession.planned_count}</span>
          <span>{studySession.studied_count} answered · {studySession.correct_answers} correct</span>
        </div>
        <div className="flash-session-progress"><i style={{ width: `${Math.round(studySession.studied_count / studySession.planned_count * 100)}%` }} /></div>
        {studySession.mode === 'matching' ? (
          <form className="flash-matching-board" onSubmit={submitMatching}>
            <h2>Match each term with its definition</h2>
            {matchingGroup.map((card) => (
              <label key={card.id}><strong>{card.question}</strong><select required disabled={reviewed} value={matchingAnswers[card.id] || ''} onChange={(event) => setMatchingAnswers((current) => ({ ...current, [card.id]: event.target.value }))}><option value="">Choose a match…</option>{matchingChoiceOrder.map((match) => <option key={`${card.id}-${match.id}`} value={match.id} disabled={matchingGroup.some((other) => other.id !== card.id && matchingAnswers[other.id] === match.id)}>{match.answer}</option>)}</select></label>
            ))}
            <button className="save-button" type="submit" disabled={!matchingDone || saving || reviewed}>{saving ? 'Checking…' : 'Check matches'}</button>
            {studySession.reviewedCardIds.includes(matchingGroup[0]?.id) && <button className="cancel-button" type="button" onClick={() => advanceStudy(matchingGroup.length)}>Continue</button>}
          </form>
        ) : (
          <div className={`flash-study-card ${settings.card_animation ? 'has-flip' : ''}`}>
            <div className="flash-study-card-top"><span>{cardDecks.get(studyCard.deck_id)?.name || studyCard.deck}</span><span>{studyCard.status}</span></div>
            {(studySession.mode === 'standard' || studySession.mode === 'memorization') && <>
              <button className={`flash-study-face ${studySession.revealed ? 'is-answer' : ''}`} style={{ '--flash-font-size': `${settings.card_font_size}px`, '--flash-align': settings.card_text_alignment }} type="button" onClick={flipStudyCard} aria-label={studySession.revealed ? 'Show question' : 'Reveal answer'}>
                <span>{studySession.revealed ? 'ANSWER' : 'QUESTION'}</span>
                <strong>{studySession.revealed ? studyCard.answer : studyCard.question}</strong>
                {studySession.revealed && studyCard.example && <small>{studyCard.example}</small>}
                {studySession.revealed && studyCard.explanation && <small>{studyCard.explanation}</small>}
                {!studySession.revealed && studyMediaUrls.image_path && <img src={studyMediaUrls.image_path} alt="" />}
                <small>{studySession.revealed ? 'Click or press Space to return' : 'Click or press Space to reveal'}</small>
              </button>
              {studyMediaUrls.audio_path && <audio controls src={studyMediaUrls.audio_path}>Audio playback is not supported.</audio>}
              <div className="flash-study-buttons">
                {!studySession.revealed && <button className="cancel-button" type="button" onClick={flipStudyCard}>Reveal answer</button>}
                {studySession.revealed && <>
                  <button className="flash-rate-again" type="button" disabled={saving || reviewed} onClick={() => recordRatings([{ card: studyCard, rating: 'again' }])}>Again <small>{settings.review_again_minutes} min</small></button>
                  <button className="flash-rate-hard" type="button" disabled={saving || reviewed} onClick={() => recordRatings([{ card: studyCard, rating: 'hard' }])}>Hard</button>
                  <button className="flash-rate-good" type="button" disabled={saving || reviewed} onClick={() => recordRatings([{ card: studyCard, rating: 'good' }])}>Good</button>
                  <button className="flash-rate-easy" type="button" disabled={saving || reviewed} onClick={() => recordRatings([{ card: studyCard, rating: 'easy' }])}>Easy</button>
                </>}
              </div>
            </>}
            {studySession.mode === 'multiple_choice' && <>
              <h2 className="flash-study-question">{studyCard.question}</h2>
              {studyCard.example && <p>{studyCard.example}</p>}
              <div className="flash-quiz-choices">{choices.map((choice, index) => <button key={`${choice.value}-${index}`} type="button" disabled={reviewed || saving} className={studySession.result && choice.correct ? 'is-correct' : studySession.result && studySession.result.response === choice.value && !choice.correct ? 'is-wrong' : ''} onClick={() => submitQuiz(choice.value, choice.correct)}>{choice.label}</button>)}</div>
              {studySession.result && <div className={`flash-answer-result ${studySession.result.correct ? 'is-correct' : 'is-wrong'}`}><strong>{studySession.result.correct ? 'Correct!' : 'Not quite.'}</strong><span>Answer: {studySession.result.correctAnswer}</span><button className="save-button" type="button" disabled={settings.auto_advance} onClick={() => advanceStudy()}>{settings.auto_advance ? 'Next card shortly…' : 'Continue'}</button></div>}
            </>}
            {studySession.mode === 'true_false' && <>
              <h2 className="flash-study-question">{studyCard.question}</h2><p className="flash-false-statement">{trueFalseAnswer}</p>
              <div className="flash-quiz-choices">{choices.map((choice) => <button key={choice.value} type="button" disabled={reviewed || saving} className={studySession.result && choice.correct ? 'is-correct' : studySession.result && studySession.result.response === choice.value && !choice.correct ? 'is-wrong' : ''} onClick={() => submitQuiz(choice.value, choice.correct)}>{choice.label}</button>)}</div>
              {studySession.result && <div className={`flash-answer-result ${studySession.result.correct ? 'is-correct' : 'is-wrong'}`}><strong>{studySession.result.correct ? 'Correct!' : 'Not quite.'}</strong><span>Answer: {studySession.result.correctAnswer} · {studyCard.answer}</span><button className="save-button" type="button" disabled={settings.auto_advance} onClick={() => advanceStudy()}>{settings.auto_advance ? 'Next card shortly…' : 'Continue'}</button></div>}
            </>}
            {studySession.mode === 'written' && <>
              <h2 className="flash-study-question">{studyCard.question}</h2>
              <form className="flash-written-form" onSubmit={checkWrittenAnswer}><label>Your answer<textarea value={writtenAnswer} onChange={(event) => setWrittenAnswer(event.target.value)} rows={3} disabled={reviewed} required /></label><button className="cancel-button" type="submit" disabled={saving || reviewed}>Check answer</button></form>
              {studySession.result && <div className={`flash-answer-result ${studySession.result.correct ? 'is-correct' : 'is-wrong'}`}><strong>{studySession.result.correct ? 'Looks right — self-assess below.' : 'Compare with the saved answer, then rate yourself.'}</strong><span>Saved answer: {studyCard.answer}</span></div>}
              {studySession.result && !reviewed && <div className="flash-study-buttons"><button className="flash-rate-again" type="button" disabled={saving} onClick={() => recordRatings([{ card: studyCard, rating: 'again', response: writtenAnswer }])}>Again</button><button className="flash-rate-hard" type="button" disabled={saving} onClick={() => recordRatings([{ card: studyCard, rating: 'hard', response: writtenAnswer }])}>Hard</button><button className="flash-rate-good" type="button" disabled={saving} onClick={() => recordRatings([{ card: studyCard, rating: 'good', response: writtenAnswer }])}>Good</button><button className="flash-rate-easy" type="button" disabled={saving} onClick={() => recordRatings([{ card: studyCard, rating: 'easy', response: writtenAnswer }])}>Easy</button></div>}
            </>}
          </div>
        )}
        {!['matching', 'multiple_choice', 'true_false'].includes(studySession.mode) && <div className="flash-study-navigation">
          <button type="button" className="cancel-button" disabled={studySession.currentIndex === 0} onClick={() => { setStudySession((current) => ({ ...current, currentIndex: Math.max(0, current.currentIndex - 1), revealed: false, result: null })); setWrittenAnswer('') }}>Previous</button>
          <button type="button" className="cancel-button" onClick={() => advanceStudy()}>{reviewed ? 'Next' : 'Skip'}</button>
        </div>}
      </section>
    )
  }

  function renderDeckForm() {
    if (!showDeckForm) return null
    return (
      <form className="flash-form-panel" onSubmit={saveDeck}>
        <div className="flash-form-heading"><h2>{deckForm.id ? 'Edit deck' : 'Create a deck'}</h2><button type="button" onClick={() => setShowDeckForm(false)} aria-label="Close deck form">×</button></div>
        <label>Deck name<input value={deckForm.name} maxLength={100} onChange={(event) => setDeckForm((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Japanese N5 Vocabulary" required /></label>
        <div className="flash-form-grid"><label>Subject<input value={deckForm.subject} onChange={(event) => setDeckForm((current) => ({ ...current, subject: event.target.value }))} placeholder="Language, course, or topic" /></label><label>Category<input value={deckForm.category} list="flashcard-categories" onChange={(event) => setDeckForm((current) => ({ ...current, category: event.target.value }))} /><datalist id="flashcard-categories">{allCategories.map((category) => <option key={category}>{category}</option>)}</datalist></label></div>
        <label>Description<textarea rows={2} value={deckForm.description} onChange={(event) => setDeckForm((current) => ({ ...current, description: event.target.value }))} /></label>
        <div className="flash-form-grid"><label>Deck color<input type="color" value={deckForm.color} onChange={(event) => setDeckForm((current) => ({ ...current, color: event.target.value }))} /></label><label>Icon<input value={deckForm.icon} maxLength={8} onChange={(event) => setDeckForm((current) => ({ ...current, icon: event.target.value }))} aria-label="Deck icon" /></label></div>
        <label className="flash-checkbox"><input type="checkbox" checked={Boolean(deckForm.is_favorite)} onChange={(event) => setDeckForm((current) => ({ ...current, is_favorite: event.target.checked }))} /> Favorite deck</label>
        <div className="flash-form-actions"><button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : deckForm.id ? 'Save changes' : 'Create deck'}</button><button className="cancel-button" type="button" onClick={() => setShowDeckForm(false)}>Cancel</button></div>
      </form>
    )
  }

  function renderCardForm() {
    if (!showCardForm) return null
    const cardTemplateItems = [...builtInTemplates, ...templates]
    return (
      <form className="flash-form-panel" onSubmit={saveCard}>
        <div className="flash-form-heading"><h2>{cardForm.id ? 'Edit flashcard' : 'Create a flashcard'}</h2><button type="button" onClick={() => setShowCardForm(false)} aria-label="Close flashcard form">×</button></div>
        <label>Template<select value="" onChange={(event) => { const template = cardTemplateItems.find((item) => item.name === event.target.value); if (template) applyTemplate(template) }}><option value="">Choose a template…</option>{cardTemplateItems.map((template) => <option value={template.name} key={template.id || template.name}>{template.name}</option>)}</select></label>
        <label>Deck<select value={cardForm.deck_id || ''} onChange={(event) => setCardForm((current) => ({ ...current, deck_id: event.target.value }))}><option value="">Choose a deck…</option>{activeDecks.filter((deck) => !deck.archived_at).map((deck) => <option value={deck.id} key={deck.id}>{deck.name}</option>)}</select></label>
        <label>Front · question or term<textarea value={cardForm.question} rows={3} maxLength={10000} onChange={(event) => setCardForm((current) => ({ ...current, question: event.target.value }))} required /></label>
        <label>Back · answer or definition<textarea value={cardForm.answer} rows={4} maxLength={20000} onChange={(event) => setCardForm((current) => ({ ...current, answer: event.target.value }))} required /></label>
        <div className="flash-form-grid"><label>Example<textarea rows={2} value={cardForm.example || ''} onChange={(event) => setCardForm((current) => ({ ...current, example: event.target.value }))} /></label><label>Explanation<textarea rows={2} value={cardForm.explanation || ''} onChange={(event) => setCardForm((current) => ({ ...current, explanation: event.target.value }))} /></label></div>
        <div className="flash-form-grid"><label>Pronunciation<input value={cardForm.pronunciation || ''} onChange={(event) => setCardForm((current) => ({ ...current, pronunciation: event.target.value }))} /></label><label>Tags<input value={cardForm.tags_text || ''} onChange={(event) => setCardForm((current) => ({ ...current, tags_text: event.target.value }))} placeholder="exam, vocabulary, difficult" /></label></div>
        <div className="flash-form-grid"><label>Difficulty<select value={cardForm.difficulty || 'medium'} onChange={(event) => setCardForm((current) => ({ ...current, difficulty: event.target.value }))}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label><label className="flash-checkbox"><input type="checkbox" checked={Boolean(cardForm.is_favorite)} onChange={(event) => setCardForm((current) => ({ ...current, is_favorite: event.target.checked }))} /> Favorite</label></div>
        <div className="flash-media-fields"><label>Image<input type="file" accept="image/*" disabled={!cardForm.id} onChange={(event) => uploadMedia(event, 'image_path')} /></label><label>Audio<input type="file" accept="audio/*" disabled={!cardForm.id} onChange={(event) => uploadMedia(event, 'audio_path')} /></label>{(cardForm.image_path || cardForm.audio_path) && <small>Attachments are private to your account. Save the card first to upload media.</small>}</div>
        {editorMediaUrls.image_path && <img className="flash-media-preview" src={editorMediaUrls.image_path} alt="Flashcard attachment preview" />}
        {editorMediaUrls.audio_path && <audio controls src={editorMediaUrls.audio_path}>Audio playback is not supported.</audio>}
        <div className="flash-form-actions"><button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : cardForm.id ? 'Save changes' : 'Create flashcard'}</button><button className="cancel-button" type="button" onClick={() => setShowCardForm(false)}>Cancel</button></div>
        {cardForm.id && <div className="flash-template-save"><label>Save as reusable template<input value={customTemplateName} onChange={(event) => setCustomTemplateName(event.target.value)} placeholder="Template name" /></label><button type="button" className="cancel-button" onClick={() => saveCustomTemplate()}>Save template</button></div>}
      </form>
    )
  }

  function renderDashboard() {
    const week = Array.from({ length: 7 }, (_, index) => {
      const date = new Date()
      date.setDate(date.getDate() - (6 - index))
      const key = localDateKey(date)
      const count = reviews.filter((review) => localDateKey(new Date(review.reviewed_at)) === key).length
      return { label: date.toLocaleDateString(undefined, { weekday: 'short' }), count }
    })
    const maxActivity = Math.max(1, ...week.map((day) => day.count))
    const recentDecks = [...activeDecks].sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at)).slice(0, 4)
    return (
      <>
        <section className="flash-welcome">
          <div><span className="date-eyebrow">LEARN AT YOUR PACE</span><h2>Good study starts with one card.</h2><p>Build your own materials, review due cards, and see your progress improve.</p></div>
          <div className="flash-quick-actions"><button className="save-button" type="button" onClick={startNewDeck}>＋ New deck</button><button className="cancel-button" type="button" onClick={newCard}>＋ New card</button><button className="cancel-button" type="button" onClick={() => startReview(settings.default_mode, 'due')}>Review due · {activeReviewCount}</button></div>
        </section>
        <section className="flash-stat-grid">
          <article><span>Decks</span><strong>{activeDecks.filter((deck) => !deck.archived_at).length}</strong><small>{activeDecks.filter((deck) => deck.is_favorite).length} favorites</small></article>
          <article><span>Flashcards</span><strong>{stats.total}</strong><small>{stats.newCards} new · {stats.mastered} mastered</small></article>
          <article><span>Studied today</span><strong>{stats.studiedToday}</strong><small>{todayGoal ? `${Math.max(0, todayGoal - stats.studiedToday)} to daily goal` : 'No daily goal set'}</small></article>
          <article><span>Due for review</span><strong>{activeReviewCount}</strong><small>{stats.difficult} difficult cards</small></article>
          <article><span>Study streak</span><strong>{streakLength(reviews)} days</strong><small>{Math.floor(stats.totalStudySeconds / 60)} min total study</small></article>
        </section>
        <div className="flash-dashboard-grid">
          <section className="flash-panel flash-goal-panel">
            <div className="flash-section-heading"><div><span className="date-eyebrow">DAILY GOAL</span><h3>Your study progress</h3></div><button className="text-button" type="button" onClick={() => viewAs('settings')}>Adjust goal</button></div>
            <div className="flash-goal-progress"><i style={{ width: `${todayPercent}%` }} /></div>
            <div className="flash-goal-line"><strong>{stats.studiedToday} / {todayGoal || '—'} cards</strong><span>{todayPercent}%</span></div>
            <div className="flash-goal-progress is-time"><i style={{ width: `${goalSeconds ? Math.min(100, Math.round(todaySeconds / goalSeconds * 100)) : 0}%` }} /></div>
            <div className="flash-goal-line"><span>{Math.floor(todaySeconds / 60)} / {settings.daily_time_goal_minutes} study minutes</span><span>{goalSeconds ? Math.min(100, Math.round(todaySeconds / goalSeconds * 100)) : 0}%</span></div>
            <div className="flash-weekly-goals"><span>This week <strong>{weeklyStudied} / {settings.weekly_card_goal}</strong></span><span>This month <strong>{monthlyStudied} / {settings.monthly_card_goal}</strong></span></div>
            <button className="save-button" type="button" disabled={!dueCards.length || saving} onClick={() => startReview(settings.default_mode, 'due')}>{dueCards.length ? `Study ${dueCards.length} due card(s)` : 'All caught up'}</button>
          </section>
          <section className="flash-panel">
            <div className="flash-section-heading"><div><span className="date-eyebrow">LAST 7 DAYS</span><h3>Learning activity</h3></div><span>{stats.accuracy}% accuracy</span></div>
            <div className="flash-week-chart">{week.map((day) => <div key={day.label}><span>{day.count}</span><i style={{ height: `${Math.max(5, day.count / maxActivity * 100)}%` }} /><small>{day.label}</small></div>)}</div>
          </section>
        </div>
        {pausedStudy && <section className="flash-resume-banner"><div><strong>Continue your paused session</strong><span>{pausedStudy.studied_count} of {pausedStudy.planned_count} studied</span></div><button className="save-button" type="button" onClick={resumeStudy}>Resume session</button></section>}
        <div className="flash-section-heading flash-decks-heading"><div><span className="date-eyebrow">YOUR LIBRARY</span><h3>Continue studying</h3></div><button className="text-button" type="button" onClick={() => viewAs('decks')}>All decks →</button></div>
        {recentDecks.length ? <div className="flash-deck-grid">{recentDecks.map(renderDeckCard)}</div> : <div className="flash-empty"><span>▰</span><strong>No decks yet</strong><p>Create your first deck to start collecting study cards.</p><button className="save-button" type="button" onClick={startNewDeck}>Create a deck</button></div>}
        <section className="flash-panel flash-upcoming"><div className="flash-section-heading"><div><span className="date-eyebrow">UP NEXT</span><h3>Upcoming reviews</h3></div><button className="text-button" type="button" onClick={() => viewAs('review')}>Review queue</button></div>
          {dueCards.slice(0, 5).map((card) => <button className="flash-upcoming-row" type="button" key={card.id} onClick={() => { setSelectedDeckId(card.deck_id); startStudy(settings.default_mode, 'due') }}><span>{card.question}</span><small>{cardDecks.get(card.deck_id)?.name || card.deck} · {card.is_difficult ? 'Difficult' : card.status}</small></button>)}
          {!dueCards.length && <p className="flash-muted">No cards are due right now.</p>}
        </section>
      </>
    )
  }

  function renderDecks() {
    const trashed = view === 'trash'
    return (
      <>
        <div className="flash-list-toolbar"><label>Search decks<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, subject, category…" /></label><label>Sort<select value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">Recently modified</option><option value="alphabetical">Alphabetical</option></select></label><button className="save-button" type="button" onClick={() => { setDeckForm(emptyDeck()); setShowDeckForm((shown) => !shown) }}>＋ Create deck</button></div>
        {renderDeckForm()}
        {visibleDecks.length ? <div className="flash-deck-grid">{visibleDecks.map((deck) => trashed ? <article className="flash-deck-card" key={deck.id}><strong>{deck.name}</strong><span>{deck.description}</span><div className="flash-deck-actions"><button type="button" onClick={() => restoreDeck(deck)}>Restore</button><button type="button" onClick={() => permanentlyDeleteDeck(deck)}>Delete forever</button></div></article> : renderDeckCard(deck))}</div> : <div className="flash-empty"><strong>{trashed ? 'Trash is empty' : 'No decks match this view'}</strong><p>Create a deck or change your search.</p></div>}
      </>
    )
  }

  function renderCards() {
    return (
      <>
        <div className="flash-list-toolbar">
          <label>Search cards<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Question, answer, tag…" /></label>
          <label>Deck<select value={selectedDeckId || ''} onChange={(event) => setSelectedDeckId(event.target.value || null)}><option value="">All decks</option>{activeDecks.filter((deck) => !deck.archived_at).map((deck) => <option key={deck.id} value={deck.id}>{deck.name}</option>)}</select></label>
          <label>Category<select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{allCategories.map((category) => <option key={category}>{category}</option>)}</select></label>
          <label>Tag<select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)}><option value="all">All tags</option>{tags.map((tag) => <option key={tag.id}>{tag.name}</option>)}</select></label>
          <label>Difficulty<select value={difficultyFilter} onChange={(event) => setDifficultyFilter(event.target.value)}><option value="all">Any difficulty</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label>
          <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="new">New</option><option value="learning">Learning</option><option value="review">Reviewing</option><option value="mastered">Mastered</option></select></label>
          <label>Sort<select value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">Recently modified</option><option value="alphabetical">Alphabetical</option><option value="most_studied">Most studied</option><option value="least_studied">Least studied</option><option value="accuracy_high">Highest accuracy</option><option value="accuracy_low">Lowest accuracy</option><option value="difficult">Most difficult</option><option value="due">Review date</option></select></label>
          <button className="save-button" type="button" onClick={newCard}>＋ New card</button>
        </div>
        <div className="flash-import-bar"><label className="cancel-button">Import CSV / JSON / text<input type="file" accept=".csv,.json,.txt,text/csv,application/json,text/plain" onChange={handleImport} /></label><button className="cancel-button" type="button" onClick={exportBackup}>Backup all</button>{selectedDeck && <><button className="cancel-button" type="button" onClick={() => exportDeck(selectedDeck, 'csv')}>Export CSV</button><button className="cancel-button" type="button" onClick={() => exportDeck(selectedDeck, 'json')}>Export JSON</button></>}</div>
        {importPreview && <section className="flash-import-preview"><strong>{importPreview.filename}</strong><span>{importPreview.valid.length} valid · {importPreview.invalid} incomplete · {importPreview.duplicates} possible duplicate(s)</span><div><button className="save-button" type="button" disabled={saving || !importPreview.valid.length} onClick={confirmImport}>{saving ? 'Importing…' : 'Import, skip duplicates'}</button><button className="cancel-button" type="button" onClick={() => setImportPreview(null)}>Cancel</button></div></section>}
        {renderCardForm()}
        <div className="flash-card-list">{visibleCards.map(renderCardRow)}</div>
        {!visibleCards.length && <div className="flash-empty"><strong>No flashcards found</strong><p>Create a card, import a file, or change the search and filters.</p></div>}
        {hasMoreCards && <button className="notepad-load-more flash-load-more" type="button" onClick={loadMoreCards} disabled={loadingMore || !online}>{loadingMore ? 'Loading…' : online ? 'Load more flashcards' : 'Reconnect to load more'}</button>}
      </>
    )
  }

  function renderReviewQueue() {
    return (
      <>
        <section className="flash-review-summary"><div><span className="date-eyebrow">DUE NOW</span><h2>{dueCards.length} card(s) ready to review</h2><p>Difficult and overdue cards are prioritized. Your review rating schedules the next review automatically.</p></div><div className="flash-session-start"><label>Study mode<select value={sessionMode} onChange={(event) => setSessionMode(event.target.value)}>{FLASHCARD_MODES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><label>Card limit<input type="number" min="1" max="500" value={sessionCount} onChange={(event) => setSessionCount(event.target.value)} /></label><button className="save-button" type="button" disabled={!dueCards.length || saving} onClick={() => startReview(sessionMode, 'due')}>Start review</button></div></section>
        <div className="flash-card-list">{dueCards.slice(0, 100).map(renderCardRow)}</div>
        {!dueCards.length && <div className="flash-empty"><strong>You're all caught up</strong><p>New cards and scheduled reviews will appear here.</p></div>}
      </>
    )
  }

  function renderStatistics() {
    const deckStats = activeDecks.filter((deck) => !deck.archived_at).map((deck) => {
      const deckCards = cards.filter((card) => card.deck_id === deck.id && !card.deleted_at)
      const deckReviews = reviews.filter((review) => deckCards.some((card) => card.id === review.card_id))
      return {
        deck,
        cards: deckCards.length,
        mastered: deckCards.filter((card) => card.status === 'mastered').length,
        difficult: deckCards.filter((card) => card.is_difficult || card.difficulty === 'hard').length,
        accuracy: deckReviews.length ? Math.round(deckReviews.filter((review) => review.was_correct).length / deckReviews.length * 100) : 0,
      }
    })
    return (
      <>
        <section className="flash-stat-grid flash-stats-expanded">
          <article><span>Total reviews</span><strong>{reviews.length}</strong><small>Across {sessions.length} sessions</small></article>
          <article><span>Mastered</span><strong>{stats.mastered}</strong><small>Of {stats.total} active cards</small></article>
          <article><span>Learning</span><strong>{stats.learning}</strong><small>{stats.newCards} cards not studied yet</small></article>
          <article><span>Difficult</span><strong>{stats.difficult}</strong><small>Prioritized in review sessions</small></article>
          <article><span>Average accuracy</span><strong>{stats.accuracy}%</strong><small>{Math.floor(stats.totalStudySeconds / 60)} minutes studied</small></article>
        </section>
        <section className="flash-panel"><div className="flash-section-heading"><div><span className="date-eyebrow">BY DECK</span><h3>Learning progress</h3></div><span>Study streak: {streakLength(reviews)} days</span></div>
          {deckStats.map(({ deck, cards: count, mastered, difficult, accuracy }) => <div className="flash-progress-row" key={deck.id}><span>{deck.name}</span><div><i style={{ width: `${count ? mastered / count * 100 : 0}%` }} /></div><small>{mastered}/{count} mastered · {accuracy}% accuracy · {difficult} difficult</small></div>)}
          {!deckStats.length && <p className="flash-muted">Create a deck and study some cards to build your progress report.</p>}
        </section>
        <section className="flash-panel"><div className="flash-section-heading"><div><span className="date-eyebrow">RECENT ACTIVITY</span><h3>Study sessions</h3></div></div>
          {sessions.slice(0, 20).map((session) => <div className="flash-session-row" key={session.id}><span>{new Date(session.started_at).toLocaleString()}</span><strong>{session.mode.replaceAll('_', ' ')}</strong><span>{session.studied_count}/{session.planned_count} cards</span><span>{session.studied_count ? Math.round(session.correct_answers / session.studied_count * 100) : 0}% accuracy</span><small>{Math.round(session.duration_seconds / 60)} min</small></div>)}
          {!sessions.length && <p className="flash-muted">Completed sessions will appear here.</p>}
        </section>
      </>
    )
  }

  function renderSettings() {
    return (
      <section className="flash-panel flash-settings-panel">
        <span className="date-eyebrow">STUDY PREFERENCES</span><h2>Customize your reviews</h2>
        <div className="flash-settings-grid">
          <label>Default study mode<select value={settings.default_mode} onChange={(event) => { setSessionMode(event.target.value); saveSettings({ default_mode: event.target.value }) }}>{FLASHCARD_MODES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label>Default cards per session<input type="number" min="1" max="500" value={settings.default_card_count} onChange={(event) => saveSettings({ default_card_count: Number(event.target.value) })} /></label>
          <label>Daily card goal<input type="number" min="0" value={settings.daily_card_goal} onChange={(event) => saveSettings({ daily_card_goal: Number(event.target.value) })} /></label>
          <label>Weekly card goal<input type="number" min="0" value={settings.weekly_card_goal} onChange={(event) => saveSettings({ weekly_card_goal: Number(event.target.value) })} /></label>
          <label>Monthly card goal<input type="number" min="0" value={settings.monthly_card_goal} onChange={(event) => saveSettings({ monthly_card_goal: Number(event.target.value) })} /></label>
          <label>Daily study time (minutes)<input type="number" min="0" value={settings.daily_time_goal_minutes} onChange={(event) => saveSettings({ daily_time_goal_minutes: Number(event.target.value) })} /></label>
          <label>Review Again interval (minutes)<input type="number" min="1" max="1440" value={settings.review_again_minutes} onChange={(event) => saveSettings({ review_again_minutes: Number(event.target.value) })} /></label>
          <label>Daily reminder time<input type="time" value={settings.reminder_time} onChange={(event) => saveSettings({ reminder_time: event.target.value })} /></label>
          <label>Appearance<select value={settings.theme} onChange={(event) => saveSettings({ theme: event.target.value })}><option value="system">Match app theme</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
          <label>Card font size<input type="range" min="14" max="48" value={settings.card_font_size} onChange={(event) => saveSettings({ card_font_size: Number(event.target.value) })} /><small>{settings.card_font_size}px</small></label>
          <label>Text alignment<select value={settings.card_text_alignment} onChange={(event) => saveSettings({ card_text_alignment: event.target.value })}><option value="center">Center</option><option value="left">Left</option></select></label>
        </div>
        <div className="flash-settings-toggles">
          <label><input type="checkbox" checked={settings.shuffle_by_default} onChange={(event) => saveSettings({ shuffle_by_default: event.target.checked })} /> Shuffle sessions by default</label>
          <label><input type="checkbox" checked={settings.auto_advance} onChange={(event) => saveSettings({ auto_advance: event.target.checked })} /> Auto-advance quiz after answer</label>
          <label><input type="checkbox" checked={settings.spaced_repetition_enabled} onChange={(event) => saveSettings({ spaced_repetition_enabled: event.target.checked })} /> Schedule spaced reviews</label>
          <label><input type="checkbox" checked={settings.card_animation} onChange={(event) => saveSettings({ card_animation: event.target.checked })} /> Card flip animation</label>
          <label><input type="checkbox" checked={settings.reminder_enabled} onChange={(event) => event.target.checked ? requestReminderPermission() : saveSettings({ reminder_enabled: false })} /> Enable daily reminder while app is open</label>
        </div>
        {!settings.reminder_enabled && <button className="cancel-button" type="button" onClick={requestReminderPermission}>Enable browser notification</button>}
        <p className="flash-muted">Reminders are checked while Flashcards is open. Browser notification permission is required; reminders are not guaranteed when the app is closed.</p>
        <div className="flash-media-fields"><h3>Your tags</h3>{tags.map((tag) => <div className="flash-tag-setting" key={tag.id}><i style={{ backgroundColor: tag.color }} />{tag.name}<input type="color" value={tag.color} onChange={(event) => changeCardTagColor(tag, event.target.value)} /><button type="button" onClick={() => deleteCardTag(tag)}>Remove</button></div>)}</div>
        <button className="cancel-button" type="button" onClick={exportBackup}>Export full backup</button>
      </section>
    )
  }

  function renderTemplates() {
    return (
      <div className="flash-template-grid">
        {builtInTemplates.map((template) => <article key={template.name}><span>BUILT-IN</span><h3>{template.name}</h3><p>{template.question} → {template.answer}</p><button className="cancel-button" type="button" onClick={() => { setCardForm({ ...emptyCard(selectedDeckId || activeDecks[0]?.id || ''), ...template }); setShowCardForm(true); setView('cards') }}>Use template</button></article>)}
        {templates.map((template) => <article key={template.id}><span>CUSTOM</span><h3>{template.name}</h3><p>{template.question} → {template.answer}</p><button className="cancel-button" type="button" onClick={() => { setCardForm({ ...emptyCard(selectedDeckId || activeDecks[0]?.id || ''), ...template }); setShowCardForm(true); setView('cards') }}>Use template</button><button className="text-button" type="button" onClick={() => deleteTemplate(template)}>Delete</button></article>)}
      </div>
    )
  }

  const navigation = [
    ['dashboard', 'Overview'],
    ['decks', 'My decks'],
    ['cards', 'All cards'],
    ['review', `Review${activeReviewCount ? ` · ${activeReviewCount}` : ''}`],
    ['difficult', 'Difficult'],
    ['favorites', 'Favorites'],
    ['archive', 'Archive'],
    ['trash', 'Trash'],
    ['statistics', 'Progress'],
    ['templates', 'Templates'],
    ['settings', 'Settings'],
  ]
  const primaryNavigation = new Set(['dashboard', 'decks', 'review', 'statistics'])

  return (
    <div className={`flashcard-workspace theme-${settings.theme || 'system'}`}>
      <header className="flash-page-header">
        <div><span className="date-eyebrow">STUDY WORKSPACE</span><h1>Flashcards</h1><p>Create, organize, and remember your study materials.</p></div>
        <div className="flash-header-actions"><span className={online ? 'flash-online' : 'flash-offline'}>{online ? '● Online · sync enabled' : '○ Offline · local changes queued'}</span><button className="cancel-button" type="button" onClick={exportBackup}>Backup</button><button className="save-button" type="button" onClick={startNewDeck}>＋ New deck</button></div>
      </header>
      {error && <div className="flash-alert" role="alert">{error}<button type="button" onClick={() => setError('')}>Dismiss</button></div>}
      {notice && <div className="flash-notice" role="status">{notice}<button type="button" onClick={() => setNotice('')}>×</button></div>}
      {!online && <div className="flash-offline-banner">You are offline. Cached cards are available; changes will sync when connection returns. Media uploads and permanent deletion need a connection.</div>}
      {syncConflicts.map((item) => <div className="flash-conflict-banner" key={`${item.table}-${item.row.id || item.row.user_id}`}><span>A cloud version of this {syncConflictName(item.table)} changed while you were offline.</span><button className="cancel-button" type="button" onClick={() => resolveSyncConflict(item, false)}>Use cloud</button><button className="save-button" type="button" onClick={() => resolveSyncConflict(item, true)}>Keep mine</button></div>)}
      <nav className="flash-navigation" aria-label="Flashcards navigation">
        {navigation.filter(([id]) => primaryNavigation.has(id)).map(([id, label]) => <button className={view === id ? 'is-active' : ''} type="button" key={id} onClick={() => viewAs(id)}>{label}</button>)}
        <label className="flash-more-navigation">More
          <select aria-label="More Flashcards pages" value={primaryNavigation.has(view) || view === 'study' ? '' : view} onChange={(event) => event.target.value && viewAs(event.target.value)}>
            <option value="">More options…</option>
            {navigation.filter(([id]) => !primaryNavigation.has(id)).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
        </label>
      </nav>
      {view !== 'study' && <div className="flash-main-toolbar">
        {view !== 'dashboard' && view !== 'settings' && view !== 'templates' && <label>Search<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search decks, questions, answers, and tags…" /></label>}
        {view !== 'dashboard' && view !== 'settings' && view !== 'templates' && <label>Study deck<select value={selectedDeckId || ''} onChange={(event) => setSelectedDeckId(event.target.value || null)}><option value="">All decks</option>{activeDecks.filter((deck) => !deck.archived_at).map((deck) => <option value={deck.id} key={deck.id}>{deck.name}</option>)}</select></label>}
        <button className="cancel-button" type="button" disabled={!activeCards.length || saving} onClick={() => startStudy(sessionMode, sessionFilter)}>Start session</button>
        <details className="flash-study-options">
          <summary>Study options</summary>
          <label className="flash-toolbar-mode">Mode<select value={sessionMode} onChange={(event) => setSessionMode(event.target.value)}>{FLASHCARD_MODES.map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
          <label className="flash-toolbar-mode">Queue<select value={sessionFilter} onChange={(event) => setSessionFilter(event.target.value)}><option value="all">All active</option><option value="due">Due</option><option value="new">New</option><option value="difficult">Difficult</option><option value="favorites">Favorites</option><option value="incorrect">Incorrect before</option></select></label>
          <label className="flash-toolbar-count">Cards<input type="number" min="1" max="500" value={sessionCount} onChange={(event) => setSessionCount(event.target.value)} /></label>
        </details>
      </div>}
      {view === 'study' && studySession && <div className="flash-study-actions"><button className="cancel-button" type="button" onClick={pauseStudy}>Pause session</button><button className="delete-task" type="button" onClick={() => finishStudy()}>End session</button></div>}
      {loading && <div className="notepad-loading">Loading your decks and cards…</div>}
      {!loading && view === 'dashboard' && renderDashboard()}
      {!loading && view === 'decks' && renderDecks()}
      {!loading && view === 'cards' && renderCards()}
      {!loading && view === 'review' && renderReviewQueue()}
      {!loading && view === 'study' && renderStudyCard()}
      {!loading && view === 'difficult' && <><div className="flash-section-heading"><h2>Difficult cards</h2><button className="save-button" type="button" onClick={() => startReview(sessionMode, 'difficult')}>Practice difficult</button></div><div className="flash-card-list">{visibleCards.map(renderCardRow)}</div></>}
      {!loading && view === 'favorites' && <><div className="flash-section-heading"><h2>Favorites</h2><button className="save-button" type="button" onClick={() => startReview(sessionMode, 'favorites')}>Study favorites</button></div><div className="flash-deck-grid">{visibleDecks.map(renderDeckCard)}</div><div className="flash-card-list">{visibleCards.map(renderCardRow)}</div></>}
      {!loading && view === 'archive' && <><h2>Archived decks and cards</h2><div className="flash-deck-grid">{visibleDecks.map(renderDeckCard)}</div><div className="flash-card-list">{visibleCards.map(renderCardRow)}</div></>}
      {!loading && view === 'trash' && <><h2>Trash</h2><div className="flash-deck-grid">{visibleDecks.map((deck) => <article className="flash-deck-card" key={deck.id}><strong>{deck.name}</strong><div className="flash-deck-actions"><button type="button" onClick={() => restoreDeck(deck)}>Restore</button><button type="button" onClick={() => permanentlyDeleteDeck(deck)}>Delete forever</button></div></article>)}</div><div className="flash-card-list">{visibleCards.map(renderCardRow)}</div></>}
      {!loading && view === 'statistics' && renderStatistics()}
      {!loading && view === 'templates' && renderTemplates()}
      {!loading && view === 'settings' && renderSettings()}
      {!loading && view !== 'study' && <footer className="flash-workspace-footer"><span>{online ? 'Your study data syncs to your private account.' : 'Offline changes are stored in this browser until they sync.'}</span><span>{stats.accuracy}% historical accuracy · {Math.floor(stats.totalStudySeconds / 60)} total study minutes</span></footer>}
    </div>
  )
}

export default FlashcardWorkspace
