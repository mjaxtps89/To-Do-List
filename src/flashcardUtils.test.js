import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compareAnswers,
  escapeCsvCell,
  getDueCards,
  getFlashcardStats,
  normalizeAnswer,
  parseFlashcardImport,
  scheduleReview,
  shuffleItems,
  validateImportedCards,
} from './flashcardUtils.js'

test('answer comparison ignores case, accents, and punctuation but rejects empty answers', () => {
  assert.equal(compareAnswers('Crème brûlée!', 'creme brulee'), true)
  assert.equal(normalizeAnswer('  A-B  '), 'a b')
  assert.equal(compareAnswers('', ''), false)
})

test('spaced repetition updates intervals and progress for again and easy ratings', () => {
  const now = new Date('2026-12-13T10:00:00.000Z')
  const again = scheduleReview({ review_count: 2, interval_days: 4, ease_factor: 2.5, repetitions: 2 }, 'again', now, 10)
  assert.equal(again.status, 'learning')
  assert.equal(again.repetitions, 0)
  assert.equal(again.incorrect_count, 1)
  assert.equal(again.next_review_at, '2026-12-13T10:10:00.000Z')

  const easy = scheduleReview({ review_count: 0, ease_factor: 2.5, repetitions: 0 }, 'easy', now)
  assert.equal(easy.interval_days, 4)
  assert.equal(easy.correct_count, 1)
  assert.equal(easy.next_review_at, '2026-12-17T10:00:00.000Z')
})

test('due cards prioritize difficult and overdue cards and exclude archived or mastered cards', () => {
  const now = new Date('2026-12-13T12:00:00.000Z')
  const cards = [
    { id: 'later', next_review_at: '2026-12-14T12:00:00.000Z', status: 'review' },
    { id: 'difficult', next_review_at: '2026-12-12T12:00:00.000Z', status: 'review', is_difficult: true },
    { id: 'archived', status: 'new', archived_at: now.toISOString() },
    { id: 'mastered', status: 'mastered' },
    { id: 'new', status: 'new' },
  ]
  assert.deepEqual(getDueCards(cards, now).map((card) => card.id), ['difficult', 'new'])
})

test('statistics count only active cards and use actual review records', () => {
  const now = new Date('2026-12-13T12:00:00.000Z')
  const stats = getFlashcardStats([
    { status: 'new' },
    { status: 'mastered' },
    { status: 'review', is_difficult: true },
    { status: 'new', deleted_at: now.toISOString() },
  ], [
    { was_correct: true, reviewed_at: '2026-12-13T11:00:00.000Z', time_taken_seconds: 18 },
    { was_correct: false, reviewed_at: '2026-12-12T11:00:00.000Z', time_taken_seconds: 22 },
  ], now)
  assert.equal(stats.total, 3)
  assert.equal(stats.mastered, 1)
  assert.equal(stats.difficult, 1)
  assert.equal(stats.studiedToday, 1)
  assert.equal(stats.totalStudySeconds, 40)
  assert.equal(stats.accuracy, 50)
})

test('CSV, JSON, and plain-text imports preserve card fields and validate empty rows', () => {
  const csv = parseFlashcardImport('Question,Answer,Example,Tags\r\n"Who, me?","A ""quote""",Sample,"one; two"')
  assert.deepEqual(csv[0], { question: 'Who, me?', answer: 'A "quote"', example: 'Sample', explanation: '', pronunciation: '', tags: ['one', 'two'] })
  assert.equal(parseFlashcardImport('front\tback\nterm\tdefinition', 'text')[1].answer, 'definition')
  assert.equal(parseFlashcardImport('{"cards":[{"front":"Q","back":"A"}]}', 'json')[0].question, 'Q')
  assert.equal(validateImportedCards([...csv, { question: '', answer: 'empty' }]).length, 1)
  assert.equal(escapeCsvCell('A "quote"'), '"A ""quote"""')
})

test('shuffle returns a new array without losing items', () => {
  const original = [1, 2, 3, 4]
  const shuffled = shuffleItems(original, () => 0)
  assert.notEqual(shuffled, original)
  assert.deepEqual([...shuffled].sort(), original)
})
