export const DEFAULT_FLASHCARD_CATEGORIES = [
  'Languages',
  'Japanese Learning',
  'English Learning',
  'Programming',
  'Computer Science',
  'IT Support',
  'Networking',
  'Mathematics',
  'Science',
  'History',
  'Business',
  'General Knowledge',
  'Personal Study',
]

export const FLASHCARD_MODES = [
  ['standard', 'Standard'],
  ['memorization', 'Memorization'],
  ['multiple_choice', 'Multiple choice'],
  ['written', 'Written answer'],
  ['true_false', 'True or false'],
  ['matching', 'Matching'],
]

export function normalizeAnswer(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function compareAnswers(actual, expected) {
  const normalizedActual = normalizeAnswer(actual)
  const normalizedExpected = normalizeAnswer(expected)
  return Boolean(normalizedActual && normalizedExpected && normalizedActual === normalizedExpected)
}

export function scheduleReview(card, rating, now = new Date(), reviewAgainMinutes = 10, spacedRepetitionEnabled = true) {
  if (!['again', 'hard', 'good', 'easy'].includes(rating)) {
    throw new Error(`Unsupported flashcard rating: ${rating}`)
  }
  const previousInterval = Math.max(0, Number(card.interval_days || 0))
  const previousEase = Math.max(1.3, Number(card.ease_factor || 2.5))
  const previousRepetitions = Math.max(0, Number(card.repetitions || 0))
  let intervalDays
  let easeFactor = previousEase
  let repetitions = previousRepetitions
  let nextReview

  if (rating === 'again') {
    intervalDays = Math.max(1, reviewAgainMinutes) / 1440
    easeFactor = Math.max(1.3, previousEase - 0.2)
    repetitions = 0
    nextReview = new Date(now.getTime() + intervalDays * 86400000)
  } else {
    repetitions += 1
    if (rating === 'hard') {
      intervalDays = Math.max(1, previousInterval * 1.2)
      easeFactor = Math.max(1.3, previousEase - 0.15)
    } else if (rating === 'easy') {
      intervalDays = previousRepetitions === 0 ? 4 : Math.max(1, previousInterval * previousEase * 1.3)
      easeFactor += 0.15
    } else {
      intervalDays = previousRepetitions === 0 ? 1 : previousRepetitions === 1 ? 6 : Math.max(1, previousInterval * previousEase)
    }
    nextReview = new Date(now.getTime() + intervalDays * 86400000)
  }

  const correct = rating !== 'again'
  if (!spacedRepetitionEnabled) {
    intervalDays = 0
    nextReview = null
    easeFactor = previousEase
  }
  const mastered = spacedRepetitionEnabled && correct && repetitions >= 3 && intervalDays >= 21
  return {
    interval_days: Number(intervalDays.toFixed(2)),
    ease_factor: Number(easeFactor.toFixed(2)),
    repetitions,
    review_count: Number(card.review_count || 0) + 1,
    correct_count: Number(card.correct_count || 0) + Number(correct),
    incorrect_count: Number(card.incorrect_count || 0) + Number(!correct),
    difficulty: rating === 'again' ? 'hard' : rating === 'easy' ? 'easy' : rating === 'hard' ? 'hard' : 'medium',
    is_difficult: rating === 'again' || rating === 'hard',
    status: !correct ? 'learning' : mastered ? 'mastered' : spacedRepetitionEnabled && intervalDays < 3 ? 'learning' : 'review',
    last_reviewed_at: now.toISOString(),
    next_review_at: nextReview?.toISOString() || null,
  }
}

export function getDueCards(cards, now = new Date()) {
  const timestamp = now.getTime()
  return cards
    .filter((card) => !card.deleted_at && !card.archived_at && card.status !== 'mastered'
      && (!card.next_review_at || new Date(card.next_review_at).getTime() <= timestamp))
    .sort((left, right) => {
      const difficult = Number(Boolean(right.is_difficult)) - Number(Boolean(left.is_difficult))
      if (difficult) return difficult
      return new Date(left.next_review_at || 0) - new Date(right.next_review_at || 0)
    })
}

export function getFlashcardStats(cards, reviews = [], now = new Date()) {
  const active = cards.filter((card) => !card.deleted_at && !card.archived_at)
  const todayKey = now.toLocaleDateString()
  const todayReviews = reviews.filter((review) => new Date(review.reviewed_at).toLocaleDateString() === todayKey)
  const mastered = active.filter((card) => card.status === 'mastered').length
  const learning = active.filter((card) => card.status === 'learning' || card.status === 'review').length
  const difficult = active.filter((card) => card.is_difficult || card.difficulty === 'hard').length
  return {
    total: active.length,
    newCards: active.filter((card) => card.status === 'new').length,
    mastered,
    learning,
    difficult,
    studiedToday: todayReviews.length,
    remainingToday: getDueCards(active, now).length,
    totalStudySeconds: reviews.reduce((sum, review) => sum + Number(review.time_taken_seconds || 0), 0),
    accuracy: reviews.length
      ? Math.round(reviews.filter((review) => review.was_correct).length / reviews.length * 100)
      : 0,
  }
}

export function shuffleItems(items, random = Math.random) {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[result[index], result[swapIndex]] = [result[swapIndex], result[index]]
  }
  return result
}

function parseCsvRows(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const source = String(text || '').replace(/^\uFEFF/, '')
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === '"' && quoted && source[index + 1] === '"') {
      cell += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (!quoted && character === ',') {
      row.push(cell)
      cell = ''
    } else if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell)
      if (row.some((value) => value.trim())) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }
  row.push(cell)
  if (row.some((value) => value.trim())) rows.push(row)
  return rows
}

export function parseFlashcardImport(text, format = 'csv') {
  if (format === 'json') {
    const parsed = JSON.parse(text)
    const cards = Array.isArray(parsed) ? parsed : parsed.cards
    if (!Array.isArray(cards)) throw new Error('JSON backup must contain a cards array.')
    return cards.map((card) => ({
      question: String(card.question ?? card.front ?? '').trim(),
      answer: String(card.answer ?? card.back ?? '').trim(),
      example: String(card.example || ''),
      explanation: String(card.explanation || ''),
      pronunciation: String(card.pronunciation || ''),
      tags: Array.isArray(card.tags) ? card.tags.map(String) : [],
    }))
  }
  if (format === 'text') {
    return String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
      const [question, ...answer] = line.split(/\t|\s*::\s*/)
      return { question: question.trim(), answer: answer.join(' :: ').trim(), tags: [] }
    })
  }
  const rows = parseCsvRows(text)
  if (!rows.length) return []
  const headers = rows[0].map((header) => header.trim().toLowerCase())
  const hasHeader = headers.some((header) => ['question', 'front', 'term'].includes(header))
  const dataRows = hasHeader ? rows.slice(1) : rows
  const questionIndex = hasHeader ? headers.findIndex((header) => ['question', 'front', 'term'].includes(header)) : 0
  const answerIndex = hasHeader ? headers.findIndex((header) => ['answer', 'back', 'definition'].includes(header)) : 1
  const indexFor = (names) => hasHeader ? headers.findIndex((header) => names.includes(header)) : -1
  const exampleIndex = indexFor(['example'])
  const explanationIndex = indexFor(['explanation'])
  const pronunciationIndex = indexFor(['pronunciation'])
  const tagsIndex = indexFor(['tags', 'tag'])
  if (questionIndex < 0 || answerIndex < 0) throw new Error('CSV needs Question/Front and Answer/Back columns.')
  return dataRows.map((row) => ({
    question: String(row[questionIndex] || '').trim(),
    answer: String(row[answerIndex] || '').trim(),
    example: exampleIndex >= 0 ? String(row[exampleIndex] || '') : '',
    explanation: explanationIndex >= 0 ? String(row[explanationIndex] || '') : '',
    pronunciation: pronunciationIndex >= 0 ? String(row[pronunciationIndex] || '') : '',
    tags: tagsIndex >= 0 ? String(row[tagsIndex] || '').split(/[;|]/).map((tag) => tag.trim()).filter(Boolean) : [],
  }))
}

export function validateImportedCards(cards) {
  return cards.map((card, index) => ({ ...card, row: index + 1 }))
    .filter((card) => card.question && card.answer)
}

export function escapeCsvCell(value) {
  const text = String(value ?? '')
  return `"${text.replaceAll('"', '""')}"`
}
