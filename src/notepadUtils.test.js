import test from 'node:test'
import assert from 'node:assert/strict'
import {
  estimateReadingMinutes,
  filterNotes,
  formatBytes,
  makeNoteStats,
  markdownToText,
  parseImportText,
  safeFileName,
  sortFolderTree,
  wordCount,
} from './notepadUtils.js'

test('note text statistics ignore Markdown formatting and count code content', () => {
  const body = '# Weekly plan\n\n- **Review** the *release* notes.\n\n```js\nship();\n```'
  assert.equal(wordCount(markdownToText(body)), 7)
  assert.equal(estimateReadingMinutes(body), 1)
})

test('note filters keep trash and archived notes out of the default view', () => {
  const notes = [
    { id: 'a', title: 'Meeting notes', body: 'Roadmap', tags: ['work'], updated_at: '2026-12-12', created_at: '2026-12-12' },
    { id: 'b', title: 'Old draft', body: '', tags: [], archived_at: '2026-12-01', updated_at: '2026-12-01', created_at: '2026-12-01' },
    { id: 'c', title: 'Deleted', body: '', tags: [], deleted_at: '2026-12-02', updated_at: '2026-12-02', created_at: '2026-12-02' },
  ]
  const options = { now: new Date('2026-12-13T12:00:00') }
  assert.deepEqual(filterNotes(notes, options).map((note) => note.id), ['a'])
  assert.deepEqual(filterNotes(notes, { ...options, view: 'archive' }).map((note) => note.id), ['b'])
  assert.deepEqual(filterNotes(notes, { ...options, view: 'trash' }).map((note) => note.id), ['c'])
})

test('note search includes folder names, tags, and attachment filenames', () => {
  const notes = [{ id: 'a', title: 'Project', body: 'Plan', folder_id: 'f', tags: ['urgent'], updated_at: '2026-12-12' }]
  const common = { folders: [{ id: 'f', name: 'Research' }], attachments: [{ note_id: 'a', file_name: 'diagram.png' }] }
  assert.equal(filterNotes(notes, { ...common, query: 'research' }).length, 1)
  assert.equal(filterNotes(notes, { ...common, query: 'diagram' }).length, 1)
  assert.equal(filterNotes(notes, { ...common, tag: 'urgent' }).length, 1)
  assert.equal(filterNotes(notes, { ...common, view: 'attachments' }).length, 1)
  assert.equal(filterNotes(notes, { ...common, category: 'Work' }).length, 0)
})

test('Markdown, text, and JSON backup imports are parsed and invalid backup entries rejected', () => {
  assert.deepEqual(parseImportText('ideas.md', '# New idea\n\nA small plan.'), [{
    title: 'New idea', body: 'A small plan.', category: 'Personal', tags: [], content_format: 'markdown',
  }])
  assert.equal(parseImportText('ideas.txt', 'Plain text')[0].body, 'Plain text')
  assert.equal(parseImportText('backup.json', '{"notes":[{"title":"N","body":"B"}]}').length, 1)
  assert.throws(() => parseImportText('backup.json', '{"notes":[{"title":"Missing body"}]}'), /title and body/)
})

test('folder tree preserves nested order and does not recurse forever on malformed cycles', () => {
  const folders = [
    { id: 'child', parent_id: 'parent', name: 'Child', sort_order: 0 },
    { id: 'parent', parent_id: null, name: 'Parent', sort_order: 0 },
    { id: 'cycle-a', parent_id: 'cycle-b', name: 'A', sort_order: 0 },
    { id: 'cycle-b', parent_id: 'cycle-a', name: 'B', sort_order: 0 },
  ]
  assert.deepEqual(sortFolderTree(folders).map(({ id, depth }) => [id, depth]), [
    ['parent', 0], ['child', 1], ['cycle-a', 0], ['cycle-b', 0],
  ])
})

test('note usage stats exclude deleted notes and file helpers normalize values', () => {
  const stats = makeNoteStats([
    { title: 'One', body: 'one two', tags: ['work'], created_at: '2026-12-13T08:00:00' },
    { title: 'Trash', body: 'ignore', deleted_at: '2026-12-13', created_at: '2026-12-13' },
  ], new Date('2026-12-13T12:00:00'))
  assert.equal(stats.total, 1)
  assert.equal(stats.createdToday, 1)
  assert.equal(stats.words, 2)
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(safeFileName('A / note?.md'), 'A-note-md')
})
