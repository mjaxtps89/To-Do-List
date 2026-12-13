export function markdownToText(markdown = '') {
  return String(markdown)
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[^\n]*\n?|```$/g, ' '))
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>+\s?/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function wordCount(text = '') {
  const words = String(text).trim().match(/\S+/g)
  return words ? words.length : 0
}

export function estimateReadingMinutes(text = '') {
  return Math.max(1, Math.ceil(wordCount(markdownToText(text)) / 220))
}

export function formatBytes(bytes = 0) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB']
  let size = value / 1024
  let unitIndex = 0
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024
    unitIndex += 1
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unitIndex]}`
}

export function filterNotes(notes, {
  view = 'all',
  query = '',
  folderId = null,
  tag = null,
  category = null,
  folders = [],
  attachments = [],
  sort = 'updated',
  now = new Date(),
} = {}) {
  const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]))
  const attachmentNames = new Map()
  for (const attachment of attachments) {
    const names = attachmentNames.get(attachment.note_id) || []
    names.push(attachment.file_name)
    attachmentNames.set(attachment.note_id, names)
  }
  const search = query.trim().toLocaleLowerCase()
  const recentAfter = now.getTime() - 7 * 24 * 60 * 60 * 1000

  const filtered = notes.filter((note) => {
    if (view === 'trash') {
      if (!note.deleted_at) return false
    } else {
      if (note.deleted_at) return false
      if (view === 'archive' && !note.archived_at) return false
      if (view !== 'archive' && note.archived_at) return false
      if (view === 'pinned' && !note.is_pinned) return false
      if (view === 'favorites' && !note.is_favorite) return false
      if (view === 'recent' && new Date(note.updated_at || note.created_at).getTime() < recentAfter) return false
      if (view === 'checklists' && !(note.checklist || []).length) return false
      if (view === 'attachments' && !(attachmentNames.get(note.id) || []).length) return false
    }

    if (folderId && note.folder_id !== folderId) return false
    if (tag && !(note.tags || []).includes(tag)) return false
    if (category && note.category !== category) return false

    if (search) {
      const searchable = [
        note.title,
        note.body,
        note.category,
        folderNames.get(note.folder_id),
        ...(note.tags || []),
        ...(attachmentNames.get(note.id) || []),
      ].filter(Boolean).join(' ').toLocaleLowerCase()
      if (!searchable.includes(search)) return false
    }
    return true
  })

  return filtered.sort((first, second) => {
    if (sort === 'oldest') return new Date(first.updated_at) - new Date(second.updated_at)
    if (sort === 'title-asc') return first.title.localeCompare(second.title)
    if (sort === 'title-desc') return second.title.localeCompare(first.title)
    if (sort === 'largest') return wordCount(markdownToText(second.body)) - wordCount(markdownToText(first.body))
    return new Date(second.updated_at || second.created_at) - new Date(first.updated_at || first.created_at)
  })
}

export function parseImportText(fileName, text) {
  const extension = fileName.split('.').pop()?.toLowerCase()
  if (extension === 'json') {
    const parsed = JSON.parse(text)
    const notes = Array.isArray(parsed) ? parsed : parsed?.notes
    if (!Array.isArray(notes)) throw new Error('The JSON backup must contain a notes array.')
    return notes.map((note) => {
      if (!note || typeof note.title !== 'string' || typeof note.body !== 'string') {
        throw new Error('Every imported note needs a title and body.')
      }
      return {
        title: note.title.slice(0, 200),
        body: note.body,
        category: typeof note.category === 'string' ? note.category : 'Personal',
        tags: Array.isArray(note.tags) ? note.tags.filter((tag) => typeof tag === 'string') : [],
        content_format: 'markdown',
      }
    })
  }

  if (!['md', 'markdown', 'txt'].includes(extension)) {
    throw new Error('Import Markdown, plain text, or a Notepad JSON backup file.')
  }

  const content = String(text).replace(/^\uFEFF/, '').trim()
  const heading = content.match(/^#\s+(.+)\s*(?:\r?\n|$)/)
  const title = heading?.[1]?.trim() || fileName.replace(/\.[^.]+$/, '').slice(0, 200) || 'Imported note'
  const body = heading ? content.slice(heading[0].length).trimStart() : content
  return [{ title, body, category: 'Personal', tags: [], content_format: 'markdown' }]
}

export function makeNoteStats(notes, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const weekStart = today - ((now.getDay() + 6) % 7) * 24 * 60 * 60 * 1000
  const active = notes.filter((note) => !note.deleted_at && !note.archived_at)
  const createdToday = active.filter((note) => new Date(note.created_at).getTime() >= today).length
  const createdThisWeek = active.filter((note) => new Date(note.created_at).getTime() >= weekStart).length
  return {
    total: active.length,
    folders: 0,
    tags: new Set(active.flatMap((note) => note.tags || [])).size,
    createdToday,
    createdThisWeek,
    archived: notes.filter((note) => note.archived_at && !note.deleted_at).length,
    trash: notes.filter((note) => note.deleted_at).length,
    attachments: 0,
    words: active.reduce((sum, note) => sum + wordCount(markdownToText(note.body)), 0),
  }
}

export function sortFolderTree(folders) {
  const foldersByParent = new Map()
  for (const folder of folders) {
    const key = folder.parent_id || ''
    const children = foldersByParent.get(key) || []
    children.push(folder)
    foldersByParent.set(key, children)
  }
  for (const children of foldersByParent.values()) {
    children.sort((first, second) => first.sort_order - second.sort_order || first.name.localeCompare(second.name))
  }

  const result = []
  const visited = new Set()
  function visit(parentId, depth) {
    for (const folder of foldersByParent.get(parentId || '') || []) {
      if (visited.has(folder.id)) continue
      visited.add(folder.id)
      result.push({ ...folder, depth })
      visit(folder.id, depth + 1)
    }
  }
  visit(null, 0)
  for (const folder of folders) {
    if (!visited.has(folder.id)) result.push({ ...folder, depth: 0 })
  }
  return result
}

export function safeFileName(value = 'note') {
  const safe = String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return safe || 'note'
}
