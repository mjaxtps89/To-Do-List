import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { supabase } from './lib/supabase'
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

marked.setOptions({ gfm: true, breaks: true })

const viewItems = [
  ['all', 'All notes'],
  ['recent', 'Recent'],
  ['pinned', 'Pinned'],
  ['favorites', 'Favorites'],
  ['checklists', 'Checklists'],
  ['attachments', 'With files'],
  ['archive', 'Archive'],
  ['trash', 'Trash'],
]

const defaultTemplates = [
  {
    id: 'daily-journal',
    name: 'Daily Journal',
    title: 'Daily Journal',
    category: 'Personal',
    body: '# Today\n\n## Activities\n\n## Thoughts\n\n## Wins\n\n## Challenges\n\n## Tomorrow',
  },
  {
    id: 'meeting-notes',
    name: 'Meeting Notes',
    title: 'Meeting Notes',
    category: 'Work',
    body: '# Meeting\n\n**Date:** \n**Participants:** \n\n## Agenda\n\n## Discussion\n\n## Decisions\n\n## Action items\n\n## Next meeting',
  },
  {
    id: 'project-documentation',
    name: 'Project Documentation',
    title: 'Project Documentation',
    category: 'Projects',
    body: '# Project overview\n\n## Objectives\n\n## Requirements\n\n## Progress\n\n## Problems and solutions\n\n## Next steps',
  },
  {
    id: 'study-notes',
    name: 'Study Notes',
    title: 'Study Notes',
    category: 'Study',
    body: '# Subject and topic\n\n## Key concepts\n\n## Definitions\n\n## Examples\n\n## Questions\n\n## Summary',
  },
  {
    id: 'it-support-report',
    name: 'IT Support Report',
    title: 'IT Support Report',
    category: 'Work',
    body: '# Support report\n\n**Date:** \n**Device / user:** \n**Status:** Open\n\n## Problem\n\n## Troubleshooting\n\n## Solution\n\n## Additional notes',
  },
  {
    id: 'checklist',
    name: 'To-do List',
    title: 'To-do List',
    category: 'Personal',
    body: '# Tasks\n\n- [ ] First task\n- [ ] Second task\n- [ ] Third task',
  },
]

const emptyForm = () => ({
  id: null,
  title: '',
  body: '',
  category: 'Personal',
  folder_id: '',
  tags_csv: '',
  color: '#ffffff',
  is_pinned: false,
  is_favorite: false,
  checklist: [],
  linked_event_id: '',
  linked_note_ids: [],
  base_updated_at: null,
})

const cacheKey = (userId) => `daylist-notepad-cache:${userId}`
const pendingKey = (userId) => `daylist-notepad-pending:${userId}`

function formFromNote(note, links = []) {
  return {
    ...emptyForm(),
    ...note,
    folder_id: note.folder_id || '',
    tags_csv: (note.tags || []).join(', '),
    checklist: Array.isArray(note.checklist) ? note.checklist : [],
    linked_event_id: note.linked_event_id || '',
    linked_note_ids: links.filter((link) => link.from_note_id === note.id).map((link) => link.to_note_id),
    base_updated_at: note.updated_at || null,
  }
}

function noteUpdatePayload(note) {
  const values = { ...note }
  delete values.id
  delete values.user_id
  delete values.created_at
  delete values.pending_sync
  return values
}

function tagsFromText(value) {
  return [...new Set(String(value || '').split(',').map((tag) => tag.trim()).filter(Boolean))]
    .map((tag) => tag.slice(0, 40))
    .slice(0, 20)
}

function notePayload(form, userId, existing) {
  const timestamp = new Date().toISOString()
  return {
    id: form.id || crypto.randomUUID(),
    user_id: userId,
    title: String(form.title || '').trim().slice(0, 200) || 'Untitled note',
    body: String(form.body || ''),
    category: String(form.category || 'Personal').trim().slice(0, 50) || 'Personal',
    folder_id: form.folder_id || null,
    tags: tagsFromText(form.tags_csv),
    color: /^#[0-9a-f]{6}$/i.test(form.color || '') ? form.color : '#ffffff',
    is_pinned: Boolean(form.is_pinned),
    is_favorite: Boolean(form.is_favorite),
    checklist: Array.isArray(form.checklist) ? form.checklist : [],
    linked_event_id: form.linked_event_id || null,
    content_format: 'markdown',
    created_at: existing?.created_at || form.created_at || timestamp,
    updated_at: timestamp,
  }
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch (error) {
    console.error('Could not read the local Notepad cache:', error)
    return fallback
  }
}

function markdownHtml(source) {
  const parsed = marked.parse(String(source || ''))
  return DOMPurify.sanitize(parsed, { USE_PROFILES: { html: true } })
}

function noteFingerprint(form) {
  if (!form) return ''
  return JSON.stringify({
    id: form.id || null,
    title: String(form.title || '').trim(),
    body: String(form.body || ''),
    category: form.category || 'Personal',
    folder_id: form.folder_id || '',
    tags: tagsFromText(form.tags_csv),
    color: form.color || '#ffffff',
    is_pinned: Boolean(form.is_pinned),
    is_favorite: Boolean(form.is_favorite),
    checklist: form.checklist || [],
    linked_event_id: form.linked_event_id || '',
    linked_note_ids: form.linked_note_ids || [],
  })
}

function dateLabel(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function shouldSnapshotVersion(latest, existing, automatic) {
  const latestMatches = latest
    && latest.title === existing.title
    && latest.body === existing.body
    && latest.content_format === existing.content_format
  const versionIsOld = !latest || new Date().getTime() - new Date(latest.created_at).getTime() >= 5 * 60 * 1000
  return !latestMatches && (!automatic || versionIsOld)
}

function NotepadWorkspace({ userId }) {
  const [initialCache] = useState(() => readLocalJson(cacheKey(userId), {}))
  const [notes, setNotes] = useState(() => initialCache.notes || [])
  const [folders, setFolders] = useState(() => initialCache.folders || [])
  const [tags, setTags] = useState(() => initialCache.tags || [])
  const [attachments, setAttachments] = useState(() => initialCache.attachments || [])
  const [templates, setTemplates] = useState(() => initialCache.templates || [])
  const [links, setLinks] = useState(() => initialCache.links || [])
  const [calendarEvents, setCalendarEvents] = useState([])
  const [form, setForm] = useState(() => initialCache.draft || null)
  const [selectedId, setSelectedId] = useState(() => initialCache.draft?.id || null)
  const [activeView, setActiveView] = useState('all')
  const [activeFolder, setActiveFolder] = useState(null)
  const [activeTag, setActiveTag] = useState(null)
  const [activeCategory, setActiveCategory] = useState(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('updated')
  const [display, setDisplay] = useState(() => initialCache.settings?.default_view || 'grid')
  const [editorMode, setEditorMode] = useState('write')
  const [focusMode, setFocusMode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [hasMoreNotes, setHasMoreNotes] = useState(false)
  const [loadingMoreNotes, setLoadingMoreNotes] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveStatus, setSaveStatus] = useState(() => initialCache.draft ? 'Recovered local draft' : 'Saved')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [localCacheError, setLocalCacheError] = useState(false)
  const [folderDraft, setFolderDraft] = useState({ name: '', parent_id: '' })
  const [tagDraft, setTagDraft] = useState({ name: '', color: '#4c9a7d' })
  const [showFolderForm, setShowFolderForm] = useState(false)
  const [showTagForm, setShowTagForm] = useState(false)
  const [templateDraft, setTemplateDraft] = useState('')
  const [showTemplateForm, setShowTemplateForm] = useState(false)
  const [checklistDraft, setChecklistDraft] = useState('')
  const [flashcardDraft, setFlashcardDraft] = useState({ question: '', answer: '' })
  const [showFlashcardForm, setShowFlashcardForm] = useState(false)
  const [scheduleDate, setScheduleDate] = useState(new Date().toISOString().slice(0, 10))
  const [showHistory, setShowHistory] = useState(false)
  const [versions, setVersions] = useState([])
  const [syncConflicts, setSyncConflicts] = useState([])
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const [settings, setSettings] = useState(() => initialCache.settings || { default_view: 'grid', editor_width: 'comfortable' })
  const formRef = useRef(form)
  const notesRef = useRef(notes)
  const tagsRef = useRef(tags)
  const linksRef = useRef(links)
  const cacheRef = useRef(initialCache)
  const savingRef = useRef(false)
  const pendingSaveRef = useRef(null)
  const saveTimerRef = useRef(null)
  const persistRef = useRef(null)
  const lastSavedFingerprintRef = useRef('')

  const writeCache = useCallback((patch) => {
    const next = { ...cacheRef.current, ...patch }
    cacheRef.current = next
    try {
      localStorage.setItem(cacheKey(userId), JSON.stringify(next))
      setLocalCacheError(false)
    } catch (cacheError) {
      console.error('Could not save the local Notepad cache:', cacheError)
      setLocalCacheError(true)
    }
  }, [userId])

  const setNotesCached = useCallback((nextNotes) => {
    notesRef.current = nextNotes
    setNotes(nextNotes)
    writeCache({ notes: nextNotes })
  }, [writeCache])

  const setLinksCached = useCallback((nextLinks) => {
    linksRef.current = nextLinks
    setLinks(nextLinks)
    writeCache({ links: nextLinks })
  }, [writeCache])

  useEffect(() => { formRef.current = form }, [form])
  useEffect(() => { notesRef.current = notes }, [notes])
  useEffect(() => { tagsRef.current = tags }, [tags])
  useEffect(() => { linksRef.current = links }, [links])

  function scheduleSave(nextForm) {
    setSaveStatus('Unsaved changes')
    writeCache({ draft: nextForm })
    window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      persistRef.current?.(nextForm, true)
    }, 900)
  }

  function updateForm(patch) {
    const current = formRef.current || emptyForm()
    const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch }
    formRef.current = next
    setForm(next)
    scheduleSave(next)
  }

  useEffect(() => {
    let active = true
    const local = initialCache
    cacheRef.current = local
    async function loadNotepad() {
      setLoading(true)
      setError('')
      setHasMoreNotes(false)
      try {
        const results = await Promise.all([
          supabase.from('notes').select('*').order('updated_at', { ascending: false }).order('id').range(0, 499),
          supabase.from('notepad_folders').select('*').order('sort_order').order('name'),
          supabase.from('notepad_tags').select('*').order('name'),
          supabase.from('notepad_attachments').select('*').order('created_at', { ascending: false }),
          supabase.from('notepad_templates').select('*').order('name'),
          supabase.from('notepad_note_links').select('*'),
          supabase.from('notepad_settings').select('*').maybeSingle(),
          supabase.from('calendar_events').select('id,title,event_date').order('event_date', { ascending: false }).limit(200),
        ])
        if (!active) return
        const coreError = results.slice(0, 6).find((result) => result.error)?.error
          || results[6].error
        if (coreError) throw coreError
        const remoteNotes = results[0].data || []
        setHasMoreNotes(remoteNotes.length === 500)
        const nextFolders = results[1].data || []
        const nextTags = results[2].data || []
        const nextAttachments = results[3].data || []
        const nextTemplates = results[4].data || []
        const nextLinks = results[5].data || []
        setNotes(remoteNotes)
        notesRef.current = remoteNotes
        setFolders(nextFolders)
        setTags(nextTags)
        setAttachments(nextAttachments)
        setTemplates(nextTemplates)
        setLinks(nextLinks)
        linksRef.current = nextLinks
        if (results[6].data) {
          setSettings(results[6].data)
          setDisplay(results[6].data.default_view || 'grid')
        }
        writeCache({
          notes: remoteNotes,
          folders: nextFolders,
          tags: nextTags,
          attachments: nextAttachments,
          templates: nextTemplates,
          links: nextLinks,
          settings: results[6].data || local.settings || { default_view: 'grid', editor_width: 'comfortable' },
          draft: local.draft || null,
        })
        if (results[7].error) {
          console.warn('Calendar links are unavailable:', results[7].error)
          setNotice('Calendar integration is unavailable. Apply the latest schema to link notes to events.')
        } else {
          setCalendarEvents(results[7].data || [])
        }
        if (!local.draft && remoteNotes.length) {
          const firstNote = remoteNotes.find((note) => !note.deleted_at && !note.archived_at) || remoteNotes[0]
          const firstForm = formFromNote(firstNote, nextLinks)
          setForm(firstForm)
          setSelectedId(firstNote.id)
          lastSavedFingerprintRef.current = noteFingerprint(firstForm)
        }
      } catch (loadError) {
        if (!active) return
        console.error('Could not load Notepad data:', loadError)
        if (Array.isArray(local.notes)) {
          setNotice('Showing your saved local copy. Reconnect and refresh to sync.')
          setSaveStatus('Offline copy')
        } else {
          setError('Notepad data could not be loaded. Apply the latest supabase/schema.sql and check your connection.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    loadNotepad()
    function handleOnline() { setOnline(true) }
    function handleOffline() { setOnline(false) }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      active = false
      window.clearTimeout(saveTimerRef.current)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [userId, initialCache, writeCache])

  const saveNote = useCallback(async (values = formRef.current, automatic = false) => {
    if (!values || (!values.title.trim() && !markdownToText(values.body).trim() && !(values.checklist || []).length)) return
    if (savingRef.current) {
      pendingSaveRef.current = { values, automatic }
      return
    }
    savingRef.current = true
    setSaving(true)
    setError('')
    setSaveStatus('Saving…')
    const existing = notesRef.current.find((note) => note.id === values.id) || null
    const payload = notePayload(values, userId, existing)
    const submittedFingerprint = noteFingerprint(values)

    if (!navigator.onLine) {
      const queue = readLocalJson(pendingKey(userId), [])
      const prior = queue.find((item) => item.note.id === payload.id)
      const pending = {
        note: payload,
        base_updated_at: prior?.base_updated_at || existing?.updated_at || values.base_updated_at || null,
      }
      const nextQueue = [...queue.filter((item) => item.note.id !== payload.id), pending]
      try {
        localStorage.setItem(pendingKey(userId), JSON.stringify(nextQueue))
      } catch (queueError) {
        console.error('Could not queue this offline note:', queueError)
        setError('This note could not be queued for offline sync. Free device storage and try again.')
      }
      const nextNotes = existing
        ? notesRef.current.map((note) => note.id === payload.id ? { ...note, ...payload, pending_sync: true } : note)
        : [{ ...payload, pending_sync: true }, ...notesRef.current]
      setNotesCached(nextNotes)
      if (noteFingerprint(formRef.current) === submittedFingerprint) {
        setSelectedId(payload.id)
        const nextForm = formFromNote(payload, linksRef.current)
        formRef.current = nextForm
        setForm(nextForm)
        writeCache({ draft: nextForm })
        lastSavedFingerprintRef.current = noteFingerprint(nextForm)
      }
      setSaveStatus('Offline draft')
      savingRef.current = false
      setSaving(false)
      return
    }

    try {
      let savedNote
      if (existing && (existing.title !== payload.title || existing.body !== payload.body || existing.content_format !== payload.content_format)) {
        const lastVersion = await supabase.from('notepad_note_versions')
          .select('title,body,content_format,created_at')
          .eq('note_id', existing.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (lastVersion.error) throw lastVersion.error
        if (shouldSnapshotVersion(lastVersion.data, existing, automatic)) {
          const versionResult = await supabase.from('notepad_note_versions').insert({
            user_id: userId,
            note_id: existing.id,
            title: existing.title,
            body: existing.body,
            content_format: existing.content_format || 'markdown',
          })
          if (versionResult.error) throw versionResult.error
        }
      }

      const result = existing
        ? await supabase.from('notes').update(noteUpdatePayload(payload)).eq('id', payload.id).select('*').single()
        : await supabase.from('notes').insert(payload).select('*').single()
      if (result.error) throw result.error
      savedNote = result.data

      const missingTagNames = (savedNote.tags || []).filter((name) => !tagsRef.current.some((tag) => tag.name.toLowerCase() === name.toLowerCase()))
      if (missingTagNames.length) {
        const tagResult = await supabase.from('notepad_tags').upsert(
          missingTagNames.map((name) => ({ user_id: userId, name, color: '#4c9a7d' })),
          { onConflict: 'user_id,name', ignoreDuplicates: true },
        )
        if (tagResult.error) {
          console.error('Note saved, but tag definitions could not be updated:', tagResult.error)
          setNotice('Note saved, but tag colors could not be refreshed.')
        } else {
          const refreshedTags = await supabase.from('notepad_tags').select('*').order('name')
          if (refreshedTags.error) {
            console.error('Note saved, but tag list could not be refreshed:', refreshedTags.error)
            setNotice('Note saved, but tag colors could not be refreshed.')
          } else {
            tagsRef.current = refreshedTags.data || []
            setTags(tagsRef.current)
            writeCache({ tags: tagsRef.current })
          }
        }
      }

      const nextLinks = (values.linked_note_ids || [])
        .filter((id) => id !== payload.id && notesRef.current.some((note) => note.id === id && !note.deleted_at))
      const deleteLinks = await supabase.from('notepad_note_links').delete().eq('from_note_id', payload.id)
      if (deleteLinks.error) throw deleteLinks.error
      if (nextLinks.length) {
        const linkResult = await supabase.from('notepad_note_links').insert(
          nextLinks.map((toNoteId) => ({ user_id: userId, from_note_id: payload.id, to_note_id: toNoteId })),
        )
        if (linkResult.error) throw linkResult.error
      }
      const updatedLinks = [
        ...linksRef.current.filter((link) => link.from_note_id !== payload.id),
        ...nextLinks.map((toNoteId) => ({ user_id: userId, from_note_id: payload.id, to_note_id: toNoteId })),
      ]
      setLinksCached(updatedLinks)

      const nextNotes = existing
        ? notesRef.current.map((note) => note.id === savedNote.id ? savedNote : note)
        : [savedNote, ...notesRef.current]
      setNotesCached(nextNotes)
      const savedForm = formFromNote(savedNote, updatedLinks)
      if (noteFingerprint(formRef.current) === submittedFingerprint) {
        setSelectedId(savedNote.id)
        setForm(savedForm)
        formRef.current = savedForm
        lastSavedFingerprintRef.current = noteFingerprint(savedForm)
        writeCache({ draft: null })
      }
      setSaveStatus('Saved')
      setNotice(automatic ? '' : 'Note saved.')
    } catch (saveError) {
      console.error('Could not save Notepad note:', saveError)
      setError(`Could not save this note. ${saveError.message || 'Check your connection and schema.'}`)
      setSaveStatus('Save failed')
    } finally {
      savingRef.current = false
      setSaving(false)
      if (pendingSaveRef.current) {
        const pending = pendingSaveRef.current
        pendingSaveRef.current = null
        window.setTimeout(() => persistRef.current?.(pending.values, pending.automatic), 200)
      }
    }
  }, [userId, setNotesCached, setLinksCached, writeCache])

  useEffect(() => { persistRef.current = saveNote }, [saveNote])

  useEffect(() => {
    if (!online || loading) return undefined
    let cancelled = false
    async function syncPendingNotes() {
      const queue = readLocalJson(pendingKey(userId), [])
      const nextQueue = [...queue]
      const conflictIds = []
      for (const item of queue) {
        const pendingNote = item.note
        try {
          const remoteResult = await supabase.from('notes').select('*').eq('id', pendingNote.id).maybeSingle()
          if (remoteResult.error) throw remoteResult.error
          const remote = remoteResult.data
          const baseTime = item.base_updated_at ? new Date(item.base_updated_at).getTime() : null
          const remoteTime = remote?.updated_at ? new Date(remote.updated_at).getTime() : null
          const conflict = (baseTime != null && (!remote || remoteTime !== baseTime))
            || (baseTime == null && Boolean(remote))
          if (conflict) {
            conflictIds.push(pendingNote.id)
            continue
          }
          const saved = remote
            ? await supabase.from('notes').update(noteUpdatePayload(pendingNote)).eq('id', pendingNote.id).select('*').single()
            : await supabase.from('notes').insert(pendingNote).select('*').single()
          if (saved.error) throw saved.error
          nextQueue.splice(nextQueue.findIndex((entry) => entry.note.id === pendingNote.id), 1)
          if (!cancelled) {
            const nextNotes = notesRef.current.some((note) => note.id === saved.data.id)
              ? notesRef.current.map((note) => note.id === saved.data.id ? saved.data : note)
              : [saved.data, ...notesRef.current]
            setNotesCached(nextNotes)
            if (formRef.current?.id === saved.data.id) {
              const nextForm = formFromNote(saved.data, linksRef.current)
              formRef.current = nextForm
              setForm(nextForm)
              writeCache({ draft: null })
              lastSavedFingerprintRef.current = noteFingerprint(nextForm)
            }
          }
        } catch (syncError) {
          console.error('Could not sync an offline note:', syncError)
          if (!cancelled) setError(`An offline note could not sync. ${syncError.message || 'Please retry.'}`)
        }
      }
      if (!cancelled) {
        try {
          localStorage.setItem(pendingKey(userId), JSON.stringify(nextQueue))
        } catch (queueError) {
          console.error('Could not update the offline sync queue:', queueError)
          setError('The offline sync queue could not be updated on this device.')
        }
        setSyncConflicts(conflictIds)
        if (conflictIds.length) setNotice(`${conflictIds.length} offline change(s) conflict with newer cloud versions. Resolve each before syncing.`)
        else if (!nextQueue.length) setNotice('Offline changes synced.')
      }
    }
    syncPendingNotes()
    return () => { cancelled = true }
  }, [online, loading, userId, setNotesCached, writeCache])

  const folderTree = useMemo(() => sortFolderTree(folders), [folders])
  const visibleNotes = useMemo(() => filterNotes(notes, {
    view: activeView,
    query,
    folderId: activeFolder,
    tag: activeTag,
    category: activeCategory,
    folders,
    attachments,
    sort,
  }), [notes, activeView, query, activeFolder, activeTag, activeCategory, folders, attachments, sort])
  const activeNote = notes.find((note) => note.id === selectedId) || null
  const selectedAttachments = attachments.filter((item) => item.note_id === selectedId)
  const selectedLinks = links.filter((link) => link.from_note_id === selectedId)
  const incomingLinks = links.filter((link) => link.to_note_id === selectedId)
  const stats = makeNoteStats(notes)
  stats.folders = folders.length
  stats.attachments = attachments.length
  const storageSize = notes.reduce((sum, note) => sum + new Blob([note.title, note.body]).size, 0)
    + attachments.reduce((sum, item) => sum + Number(item.file_size || 0), 0)
  const checklistCount = (form?.checklist || []).filter((item) => item.done).length
  const checklistTotal = (form?.checklist || []).length
  const currentWordCount = wordCount(markdownToText(form?.body || ''))
  const defaultTemplateItems = defaultTemplates.map((template) => ({ ...template, is_default: true }))
  const templateItems = [...defaultTemplateItems, ...templates]

  async function loadMoreNotes() {
    if (loadingMoreNotes || !hasMoreNotes || !online) return
    setLoadingMoreNotes(true)
    try {
      const start = notesRef.current.length
      const result = await supabase.from('notes').select('*')
        .order('updated_at', { ascending: false }).order('id').range(start, start + 499)
      if (result.error) throw result.error
      const knownIds = new Set(notesRef.current.map((note) => note.id))
      const nextNotes = [...notesRef.current, ...(result.data || []).filter((note) => !knownIds.has(note.id))]
      setNotesCached(nextNotes)
      setHasMoreNotes((result.data || []).length === 500)
    } catch (loadError) {
      console.error('Could not load more notes:', loadError)
      setError('Could not load more notes. Please retry.')
    } finally {
      setLoadingMoreNotes(false)
    }
  }

  function openNote(note) {
    if (formRef.current && noteFingerprint(formRef.current) !== lastSavedFingerprintRef.current) {
      persistRef.current?.(formRef.current, true)
    }
    window.clearTimeout(saveTimerRef.current)
    const nextForm = formFromNote(note, linksRef.current)
    formRef.current = nextForm
    setForm(nextForm)
    setSelectedId(note.id)
    setEditorMode('write')
    setShowHistory(false)
    lastSavedFingerprintRef.current = noteFingerprint(nextForm)
    void supabase.from('notes').update({ viewed_at: new Date().toISOString() }).eq('id', note.id)
      .then(({ error: viewError }) => {
        if (viewError) console.error('Could not update note access time:', viewError)
      })
  }

  function createNote(template = null) {
    if (formRef.current && noteFingerprint(formRef.current) !== lastSavedFingerprintRef.current) {
      persistRef.current?.(formRef.current, true)
    }
    window.clearTimeout(saveTimerRef.current)
    const nextForm = {
      ...emptyForm(),
      category: template?.category || settings.default_category || 'Personal',
      title: template?.title || '',
      body: template?.body || '',
      content_format: 'markdown',
    }
    formRef.current = nextForm
    setForm(nextForm)
    setSelectedId(null)
    setActiveView('all')
    setActiveFolder(null)
    setActiveTag(null)
    setActiveCategory(null)
    setEditorMode('write')
    setShowHistory(false)
    lastSavedFingerprintRef.current = ''
  }

  function chooseView(view) {
    setActiveView(view)
    setActiveFolder(null)
    setActiveTag(null)
    setActiveCategory(null)
  }

  function applyTemplate(template) {
    if (formRef.current?.id && noteFingerprint(formRef.current) !== lastSavedFingerprintRef.current) {
      persistRef.current?.(formRef.current, true)
    }
    createNote(template)
    setNotice(`Started a note from “${template.name}”.`)
  }

  function formatSelection(prefix, suffix = prefix) {
    const editor = document.querySelector('.notepad-editor-input')
    const start = editor?.selectionStart ?? formRef.current?.body.length ?? 0
    const end = editor?.selectionEnd ?? start
    const body = formRef.current?.body || ''
    const selection = body.slice(start, end) || 'text'
    const nextBody = `${body.slice(0, start)}${prefix}${selection}${suffix}${body.slice(end)}`
    updateForm({ body: nextBody })
    requestAnimationFrame(() => {
      editor?.focus()
      editor?.setSelectionRange(start + prefix.length, start + prefix.length + selection.length)
    })
  }

  function addChecklistItem(event) {
    event.preventDefault()
    const text = checklistDraft.trim()
    if (!text || !form) return
    updateForm({ checklist: [...(form.checklist || []), { id: crypto.randomUUID(), text, done: false, due_date: '', priority: 'medium', note: '' }] })
    setChecklistDraft('')
  }

  function updateChecklistItem(id, patch) {
    updateForm({
      checklist: (form.checklist || []).map((item) => item.id === id ? { ...item, ...patch } : item),
    })
  }

  function moveChecklistItem(index, offset) {
    const checklist = [...(form.checklist || [])]
    const nextIndex = index + offset
    if (nextIndex < 0 || nextIndex >= checklist.length) return
    ;[checklist[index], checklist[nextIndex]] = [checklist[nextIndex], checklist[index]]
    updateForm({ checklist })
  }

  async function createFolder(event) {
    event.preventDefault()
    const name = folderDraft.name.trim()
    if (!name) return
    const result = await supabase.from('notepad_folders').insert({
      user_id: userId,
      name,
      parent_id: folderDraft.parent_id || null,
    }).select('*').single()
    if (result.error) {
      console.error('Could not create Notepad folder:', result.error)
      setError('Could not create this folder. Please try another name.')
      return
    }
    const next = [...folders, result.data]
    setFolders(next)
    writeCache({ folders: next })
    setFolderDraft({ name: '', parent_id: '' })
    setShowFolderForm(false)
    setNotice('Folder created.')
  }

  async function removeFolder(folder) {
    if (!window.confirm(`Delete “${folder.name}”? Notes will move to its parent or the root; nothing will be deleted.`)) return
    const moveNotes = await supabase.from('notes')
      .update({ folder_id: folder.parent_id || null })
      .eq('folder_id', folder.id)
    if (moveNotes.error) {
      console.error('Could not move notes out of the folder:', moveNotes.error)
      setError('Could not move notes out of this folder.')
      return
    }
    const result = await supabase.from('notepad_folders').delete().eq('id', folder.id)
    if (result.error) {
      console.error('Could not delete Notepad folder:', result.error)
      setError('Could not delete this folder. Child folders may need to be moved first.')
      return
    }
    const nextFolders = folders.filter((item) => item.id !== folder.id)
    const nextNotes = notes.map((note) => note.folder_id === folder.id ? { ...note, folder_id: folder.parent_id || null } : note)
    setFolders(nextFolders)
    setNotesCached(nextNotes)
    writeCache({ folders: nextFolders })
    if (activeFolder === folder.id) setActiveFolder(null)
    setNotice('Folder deleted; notes were preserved.')
  }

  async function createTag(event) {
    event.preventDefault()
    const name = tagDraft.name.trim()
    if (!name) return
    const result = await supabase.from('notepad_tags').upsert({
      user_id: userId,
      name,
      color: tagDraft.color,
    }, { onConflict: 'user_id,name' }).select('*').single()
    if (result.error) {
      console.error('Could not create Notepad tag:', result.error)
      setError('Could not create this tag.')
      return
    }
    const next = [...tags.filter((tag) => tag.id !== result.data.id), result.data].sort((a, b) => a.name.localeCompare(b.name))
    setTags(next)
    writeCache({ tags: next })
    setTagDraft({ name: '', color: '#4c9a7d' })
    setShowTagForm(false)
    if (form) updateForm({ tags_csv: [...tagsFromText(form.tags_csv), result.data.name].join(', ') })
  }

  async function updateTagColor(tag, color) {
    const result = await supabase.from('notepad_tags').update({ color }).eq('id', tag.id).select('*').single()
    if (result.error) {
      console.error('Could not update Notepad tag color:', result.error)
      setError('Could not update this tag color.')
      return
    }
    const next = tags.map((item) => item.id === tag.id ? result.data : item)
    setTags(next)
    writeCache({ tags: next })
  }

  async function deleteTag(tag) {
    if (!window.confirm(`Remove the “${tag.name}” tag from all notes?`)) return
    const changedNotes = notes.filter((note) => (note.tags || []).includes(tag.name))
    for (const note of changedNotes) {
      const result = await supabase.from('notes').update({ tags: note.tags.filter((name) => name !== tag.name) }).eq('id', note.id)
      if (result.error) {
        console.error('Could not remove tag from every note:', result.error)
        setError('Some notes may have been updated, but this tag was not deleted. Refresh and retry.')
        return
      }
    }
    const result = await supabase.from('notepad_tags').delete().eq('id', tag.id)
    if (result.error) {
      console.error('Could not delete Notepad tag:', result.error)
      setError('Could not delete this tag.')
      return
    }
    setTags((current) => current.filter((item) => item.id !== tag.id))
    setNotesCached(notes.map((note) => changedNotes.some((changed) => changed.id === note.id)
      ? { ...note, tags: note.tags.filter((name) => name !== tag.name) }
      : note))
    if (form) updateForm({ tags_csv: tagsFromText(form.tags_csv).filter((name) => name !== tag.name).join(', ') })
    if (activeTag === tag.name) setActiveTag(null)
    setNotice('Tag removed from notes.')
  }

  async function uploadAttachments(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length || !selectedId) return
    setAttachmentBusy(true)
    setError('')
    try {
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} exceeds the 20 MB file limit.`)
        const path = `${userId}/${selectedId}/${crypto.randomUUID()}-${safeFileName(file.name)}`
        const uploaded = await supabase.storage.from('notepad-files').upload(path, file, { upsert: false })
        if (uploaded.error) throw uploaded.error
        const result = await supabase.from('notepad_attachments').insert({
          user_id: userId,
          note_id: selectedId,
          storage_path: path,
          file_name: file.name.slice(0, 255),
          mime_type: file.type || 'application/octet-stream',
          file_size: file.size,
        }).select('*').single()
        if (result.error) {
          const cleanup = await supabase.storage.from('notepad-files').remove([path])
          if (cleanup.error) console.error('Could not clean up an unlinked Notepad upload:', cleanup.error)
          throw result.error
        }
        setAttachments((current) => {
          const next = [result.data, ...current]
          writeCache({ attachments: next })
          return next
        })
      }
      setNotice('Attachment uploaded.')
    } catch (uploadError) {
      console.error('Could not upload Notepad attachment:', uploadError)
      setError(`Could not upload attachment. ${uploadError.message || 'Check the file and try again.'}`)
    } finally {
      setAttachmentBusy(false)
    }
  }

  async function downloadAttachment(attachment) {
    const result = await supabase.storage.from('notepad-files').createSignedUrl(attachment.storage_path, 60)
    if (result.error) {
      console.error('Could not create a private attachment link:', result.error)
      setError('Could not open this private attachment.')
      return
    }
    window.open(result.data.signedUrl, '_blank', 'noopener,noreferrer')
  }

  async function removeAttachment(attachment) {
    if (!window.confirm(`Remove “${attachment.file_name}”?`)) return
    const removed = await supabase.storage.from('notepad-files').remove([attachment.storage_path])
    if (removed.error) {
      console.error('Could not remove stored Notepad attachment:', removed.error)
      setError('Could not remove the stored file.')
      return
    }
    const result = await supabase.from('notepad_attachments').delete().eq('id', attachment.id)
    if (result.error) {
      console.error('File removed, but attachment metadata could not be deleted:', result.error)
      setError('The file was removed, but its attachment record could not be cleared.')
      return
    }
    setAttachments((current) => {
      const next = current.filter((item) => item.id !== attachment.id)
      writeCache({ attachments: next })
      return next
    })
  }

  function setNoteFlag(field, value) {
    if (formRef.current) updateForm({ [field]: value })
  }

  async function archiveNote() {
    if (!activeNote) return
    const archived_at = activeNote.archived_at ? null : new Date().toISOString()
    const result = await supabase.from('notes').update({ archived_at }).eq('id', activeNote.id).select('*').single()
    if (result.error) {
      console.error('Could not archive Notepad note:', result.error)
      setError('Could not update the archive status.')
      return
    }
    setNotesCached(notesRef.current.map((note) => note.id === activeNote.id ? result.data : note))
    setForm(formFromNote(result.data, linksRef.current))
    formRef.current = formFromNote(result.data, linksRef.current)
    setNotice(archived_at ? 'Note archived.' : 'Note restored from archive.')
  }

  async function moveToTrash(note = activeNote) {
    if (!note) return
    const result = await supabase.from('notes').update({ deleted_at: new Date().toISOString() }).eq('id', note.id).select('*').single()
    if (result.error) {
      console.error('Could not move note to trash:', result.error)
      setError('Could not move this note to Trash.')
      return
    }
    setNotesCached(notesRef.current.map((item) => item.id === note.id ? result.data : item))
    if (selectedId === note.id) {
      setForm(null)
      formRef.current = null
      setSelectedId(null)
      writeCache({ draft: null })
    }
    setNotice('Note moved to Trash.')
  }

  async function restoreNote(note) {
    const result = await supabase.from('notes').update({ deleted_at: null }).eq('id', note.id).select('*').single()
    if (result.error) {
      console.error('Could not restore note:', result.error)
      setError('Could not restore this note.')
      return
    }
    setNotesCached(notesRef.current.map((item) => item.id === note.id ? result.data : item))
    setNotice('Note restored.')
  }

  async function permanentlyDeleteNote(note) {
    if (!window.confirm(`Permanently delete “${note.title}” and its attachments? This cannot be undone.`)) return
    const files = attachments.filter((item) => item.note_id === note.id)
    if (files.length) {
      const removed = await supabase.storage.from('notepad-files').remove(files.map((item) => item.storage_path))
      if (removed.error) {
        console.error('Could not remove note attachments:', removed.error)
        setError('Could not permanently delete this note because one or more files are still stored.')
        return
      }
    }
    const result = await supabase.from('notes').delete().eq('id', note.id)
    if (result.error) {
      console.error('Could not permanently delete note:', result.error)
      setError('Could not permanently delete this note.')
      return
    }
    setNotesCached(notesRef.current.filter((item) => item.id !== note.id))
    setAttachments((current) => {
      const next = current.filter((item) => item.note_id !== note.id)
      writeCache({ attachments: next })
      return next
    })
    setLinksCached(linksRef.current.filter((item) => item.from_note_id !== note.id && item.to_note_id !== note.id))
    if (selectedId === note.id) {
      setSelectedId(null)
      setForm(null)
      formRef.current = null
    }
    setNotice('Note permanently deleted.')
  }

  async function duplicateNote(note = activeNote) {
    if (!note) return
    const duplicate = {
      ...note,
      id: crypto.randomUUID(),
      user_id: userId,
      title: `${note.title} (copy)`,
      is_pinned: false,
      is_favorite: false,
      archived_at: null,
      deleted_at: null,
      viewed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    delete duplicate.pending_sync
    const result = await supabase.from('notes').insert(duplicate).select('*').single()
    if (result.error) {
      console.error('Could not duplicate Notepad note:', result.error)
      setError('Could not duplicate this note.')
      return
    }
    setNotesCached([result.data, ...notesRef.current])
    openNote(result.data)
  }

  async function loadVersions() {
    if (!selectedId) return
    const result = await supabase.from('notepad_note_versions').select('*')
      .eq('note_id', selectedId).order('created_at', { ascending: false }).limit(100)
    if (result.error) {
      console.error('Could not load note history:', result.error)
      setError('Could not load this note’s version history.')
      return
    }
    setVersions(result.data || [])
    setShowHistory(true)
  }

  async function restoreVersion(version) {
    if (!form || !window.confirm('Restore this version? The current note will be kept in history.')) return
    const nextForm = { ...form, title: version.title, body: version.body }
    formRef.current = nextForm
    setForm(nextForm)
    setShowHistory(false)
    await saveNote(nextForm, false)
  }

  async function createTemplate(event) {
    event.preventDefault()
    if (!form || !templateDraft.trim()) return
    const result = await supabase.from('notepad_templates').insert({
      user_id: userId,
      name: templateDraft.trim(),
      title: form.title,
      body: form.body,
      category: form.category,
      content_format: 'markdown',
    }).select('*').single()
    if (result.error) {
      console.error('Could not save Notepad template:', result.error)
      setError('Could not create this template.')
      return
    }
    const next = [...templates, result.data]
    setTemplates(next)
    writeCache({ templates: next })
    setTemplateDraft('')
    setShowTemplateForm(false)
    setNotice('Template saved.')
  }

  async function deleteTemplate(template) {
    if (!window.confirm(`Delete the “${template.name}” template?`)) return
    const result = await supabase.from('notepad_templates').delete().eq('id', template.id)
    if (result.error) {
      console.error('Could not delete Notepad template:', result.error)
      setError('Could not delete this template.')
      return
    }
    const next = templates.filter((item) => item.id !== template.id)
    setTemplates(next)
    writeCache({ templates: next })
  }

  async function convertChecklistToTasks() {
    const items = (form?.checklist || []).filter((item) => !item.done)
    if (!items.length) {
      setNotice('All checklist items are complete.')
      return
    }
    const result = await supabase.from('calendar_tasks').insert(items.map((item) => ({
      user_id: userId,
      title: item.text,
      description: `From Notepad: ${form.title || 'Untitled note'}`,
      category: form.category || 'Personal',
      due_date: item.due_date || null,
      priority: item.priority || 'medium',
      status: 'not_started',
      notes: item.note || '',
    })))
    if (result.error) {
      console.error('Could not convert checklist items to Calendar tasks:', result.error)
      setError('Could not create Calendar tasks. Apply the latest Calendar schema.')
      return
    }
    setNotice(`${items.length} checklist item(s) added to Calendar tasks.`)
  }

  async function scheduleInCalendar(event) {
    event.preventDefault()
    if (!form || !scheduleDate) return
    const result = await supabase.from('calendar_events').insert({
      user_id: userId,
      title: form.title.trim() || 'Note follow-up',
      description: markdownToText(form.body).slice(0, 1000),
      event_date: scheduleDate,
      category: 'Other',
      color: form.color || '#77a98d',
      status: 'scheduled',
      recurrence: { frequency: 'none', interval: 1, weekdays: [] },
    }).select('id,title,event_date').single()
    if (result.error) {
      console.error('Could not schedule a note in Calendar:', result.error)
      setError('Could not create the Calendar event.')
      return
    }
    setCalendarEvents((current) => [result.data, ...current])
    updateForm({ linked_event_id: result.data.id })
    setNotice(`Calendar event created for ${result.data.event_date}.`)
  }

  async function createFlashcard(event) {
    event.preventDefault()
    const question = flashcardDraft.question.trim()
    const answer = flashcardDraft.answer.trim()
    if (!question || !answer) return
    const deckName = (form?.category || 'General').trim().slice(0, 100) || 'General'
    let deckResult = await supabase.from('flashcard_decks')
      .select('*')
      .eq('user_id', userId)
      .eq('name', deckName)
      .maybeSingle()
    if (deckResult.error) {
      console.error('Could not find a Flashcards deck for this note:', deckResult.error)
      setError('Could not find or create a Flashcards deck. Apply the latest schema and retry.')
      return
    }
    if (!deckResult.data) {
      deckResult = await supabase.from('flashcard_decks').insert({
        user_id: userId,
        name: deckName,
        category: deckName,
      }).select('*').single()
      if (deckResult.error) {
        console.error('Could not create a Flashcards deck for this note:', deckResult.error)
        setError('Could not create a Flashcards deck from this note.')
        return
      }
    }
    const result = await supabase.from('flashcards').insert({
      user_id: userId,
      deck_id: deckResult.data.id,
      question,
      answer,
      deck: deckResult.data.name,
      status: 'new',
    })
    if (result.error) {
      console.error('Could not create a flashcard from note:', result.error)
      setError('Could not create the flashcard.')
      return
    }
    setFlashcardDraft({ question: '', answer: '' })
    setShowFlashcardForm(false)
    setNotice('Flashcard created.')
  }

  async function saveSettings(patch) {
    const next = { ...settings, ...patch }
    setSettings(next)
    writeCache({ settings: next })
    const result = await supabase.from('notepad_settings').upsert({ user_id: userId, ...next }, { onConflict: 'user_id' })
    if (result.error) {
      console.error('Could not save Notepad preferences:', result.error)
      setError('Could not save Notepad preferences.')
      return
    }
  }

  function downloadFile(name, content, mimeType) {
    const blob = new Blob([content], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
    URL.revokeObjectURL(url)
  }

  function exportNote(note, type = 'md') {
    const base = safeFileName(note.title)
    if (type === 'json') {
      downloadFile(`${base}.json`, JSON.stringify(note, null, 2), 'application/json')
      return
    }
    if (type === 'txt') {
      downloadFile(`${base}.txt`, markdownToText(note.body), 'text/plain;charset=utf-8')
      return
    }
    if (type === 'html') {
      const html = `<!doctype html><meta charset="utf-8"><title>${note.title.replace(/[<&>"]/g, '')}</title><article>${markdownHtml(note.body)}</article>`
      downloadFile(`${base}.html`, html, 'text/html;charset=utf-8')
      return
    }
    downloadFile(`${base}.md`, `# ${note.title}\n\n${note.body}`, 'text/markdown;charset=utf-8')
  }

  function printNote() {
    setEditorMode('preview')
    window.setTimeout(() => window.print(), 150)
  }

  function exportVisibleNotes() {
    const data = visibleNotes.map(({ id, title, body, category, tags, created_at, updated_at }) => ({
      id, title, body, category, tags, created_at, updated_at,
    }))
    downloadFile('notepad-backup.json', JSON.stringify({ version: 1, exported_at: new Date().toISOString(), notes: data }, null, 2), 'application/json')
  }

  async function importFiles(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    setError('')
    let imported = 0
    let duplicates = 0
    try {
      for (const file of files) {
        if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} exceeds the 5 MB import limit.`)
        const parsed = parseImportText(file.name, await file.text())
        for (const note of parsed) {
          if (notesRef.current.some((item) => item.title === note.title && item.body === note.body && !item.deleted_at)) {
            duplicates += 1
            continue
          }
          const result = await supabase.from('notes').insert({
            user_id: userId,
            title: note.title || 'Imported note',
            body: note.body,
            category: note.category,
            tags: note.tags,
            content_format: 'markdown',
          }).select('*').single()
          if (result.error) throw result.error
          notesRef.current = [result.data, ...notesRef.current]
          setNotes(notesRef.current)
          imported += 1
        }
      }
      writeCache({ notes: notesRef.current })
      setNotice(`${imported} note(s) imported${duplicates ? `; skipped ${duplicates} duplicate(s)` : ''}.`)
    } catch (importError) {
      console.error('Could not import Notepad files:', importError)
      setError(`Import failed. ${importError.message || 'Check the file and try again.'}`)
    }
  }

  async function resolveSyncConflict(strategy) {
    if (!selectedId) return
    const queue = readLocalJson(pendingKey(userId), [])
    const pending = queue.find((item) => item.note.id === selectedId)
    if (!pending) {
      setSyncConflicts((current) => current.filter((id) => id !== selectedId))
      return
    }
    const remoteResult = await supabase.from('notes').select('*').eq('id', selectedId).maybeSingle()
    if (remoteResult.error) {
      console.error('Could not load the cloud copy for conflict resolution:', remoteResult.error)
      setError('Could not load the cloud copy. Please retry.')
      return
    }
    const remote = remoteResult.data
    if (strategy === 'cloud' && !remote) {
      setError('The cloud copy no longer exists. Restore the local version instead.')
      return
    }
    if (strategy === 'cloud') {
      const nextForm = formFromNote(remote, linksRef.current)
      formRef.current = nextForm
      setForm(nextForm)
      setNotesCached(notesRef.current.map((note) => note.id === remote.id ? remote : note))
      lastSavedFingerprintRef.current = noteFingerprint(nextForm)
      writeCache({ draft: null })
    } else {
      if (remote) {
        const version = await supabase.from('notepad_note_versions').insert({
          user_id: userId, note_id: remote.id, title: remote.title, body: remote.body,
          content_format: remote.content_format || 'markdown',
        })
        if (version.error) {
          console.error('Could not preserve the cloud copy before conflict resolution:', version.error)
          setError('Could not preserve the cloud version; local changes were not applied.')
          return
        }
      }
      const saved = remote
        ? await supabase.from('notes').update({
          ...noteUpdatePayload(pending.note),
          updated_at: new Date().toISOString(),
        }).eq('id', selectedId).select('*').single()
        : await supabase.from('notes').insert(pending.note).select('*').single()
      if (saved.error) {
        console.error('Could not apply the local Notepad version:', saved.error)
        setError('Could not apply your local version.')
        return
      }
      setNotesCached(notesRef.current.map((note) => note.id === selectedId ? saved.data : note))
      const nextForm = formFromNote(saved.data, linksRef.current)
      formRef.current = nextForm
      setForm(nextForm)
      lastSavedFingerprintRef.current = noteFingerprint(nextForm)
      writeCache({ draft: null })
    }
    const remaining = queue.filter((item) => item.note.id !== selectedId)
    try {
      localStorage.setItem(pendingKey(userId), JSON.stringify(remaining))
    } catch (queueError) {
      console.error('Could not clear the resolved offline note:', queueError)
      setError('The saved note is safe, but the offline queue could not be cleared.')
      return
    }
    setSyncConflicts((current) => current.filter((id) => id !== selectedId))
    setNotice(strategy === 'cloud' ? 'Cloud version restored.' : 'Local version synced; the cloud copy is preserved in history.')
  }

  useEffect(() => {
    function handleKeyDown(event) {
      const key = event.key.toLowerCase()
      const modifier = event.ctrlKey || event.metaKey
      if (modifier && key === 's') {
        event.preventDefault()
        persistRef.current?.(formRef.current, false)
      } else if (event.key === 'Escape' && focusMode) {
        setFocusMode(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [focusMode])

  function renderNoteList() {
    if (!visibleNotes.length) {
      return <div className="notepad-empty"><span aria-hidden="true">✦</span><strong>{query ? 'No matching notes' : 'Nothing here yet'}</strong><p>{query ? 'Try another search.' : 'Create a note or import one to get started.'}</p></div>
    }
    return visibleNotes.map((note) => {
      const preview = markdownToText(note.body)
      const done = (note.checklist || []).filter((item) => item.done).length
      const total = (note.checklist || []).length
      return (
        <article className={`notepad-note-card ${display === 'list' ? 'is-list' : ''} ${note.id === selectedId ? 'is-selected' : ''}`} key={note.id} style={{ '--note-color': note.color || '#ffffff' }}>
          <button className="notepad-note-open" type="button" onClick={() => openNote(note)} aria-label={`Open ${note.title || 'Untitled note'}`}>
            <div className="notepad-note-card-top">
              <span className="notepad-card-category">{note.category || 'Personal'}</span>
              <span>{note.is_pinned && <b title="Pinned">⌖</b>}{note.is_favorite && <b title="Favorite">★</b>}</span>
            </div>
            <strong>{note.title || 'Untitled note'}</strong>
            <p>{preview.slice(0, 150) || 'Start writing to capture this thought.'}</p>
            <div className="notepad-card-meta">
              <span>{dateLabel(note.updated_at)}</span>
              {total > 0 && <span>{done}/{total} checklist</span>}
              {attachments.some((item) => item.note_id === note.id) && <span>Attachment</span>}
            </div>
            {(note.tags || []).length > 0 && <div className="notepad-tag-row">{note.tags.map((tagName) => <span key={tagName}>{tagName}</span>)}</div>}
          </button>
          {note.deleted_at
            ? <div className="notepad-trash-actions"><button type="button" onClick={() => restoreNote(note)}>Restore</button><button type="button" onClick={() => permanentlyDeleteNote(note)}>Delete forever</button></div>
            : <button className="notepad-card-delete" type="button" onClick={() => moveToTrash(note)} aria-label={`Move ${note.title} to trash`}>×</button>}
        </article>
      )
    })
  }

  function renderViewButton([id, label]) {
    const count = id === 'all' ? stats.total
      : id === 'archive' ? stats.archived
        : id === 'trash' ? stats.trash
          : id === 'pinned' ? notes.filter((note) => note.is_pinned && !note.archived_at && !note.deleted_at).length
            : id === 'favorites' ? notes.filter((note) => note.is_favorite && !note.archived_at && !note.deleted_at).length
              : id === 'attachments' ? new Set(attachments.filter((item) => !notes.find((note) => note.id === item.note_id)?.deleted_at).map((item) => item.note_id)).size
                : undefined
    return <button className={`notepad-side-item ${activeView === id && !activeFolder && !activeTag && !activeCategory ? 'is-active' : ''}`} type="button" key={id} onClick={() => chooseView(id)}><span>{label}</span>{count != null && <small>{count}</small>}</button>
  }

  return (
    <div className={`workspace-tools notepad-workspace ${focusMode ? 'is-focus-mode' : ''} ${settings.editor_width === 'wide' ? 'is-wide-editor' : ''}`}>
      {!focusMode && (
        <>
          <div className="page-heading tools-heading notepad-heading">
            <div>
              <div className="date-eyebrow">YOUR PRIVATE SPACE</div>
              <h1>Notepad</h1>
              <p className="page-subtitle">Collect ideas, shape your thoughts, and find them when you need them.</p>
            </div>
            <div className="notepad-heading-actions">
              <label className="notepad-import-button">Import<input type="file" accept=".md,.markdown,.txt,.json" multiple onChange={importFiles} /></label>
              <button className="cancel-button" type="button" onClick={exportVisibleNotes}>Export view</button>
              <button className="save-button" type="button" onClick={() => createNote()}>＋ New note</button>
            </div>
          </div>

          <section className="notepad-stats" aria-label="Notepad statistics">
            <article><span>{hasMoreNotes ? 'Loaded notes' : 'Notes'}</span><strong>{stats.total}</strong><small>{stats.createdToday} new today · {stats.createdThisWeek} this week</small></article>
            <article><span>Folders</span><strong>{stats.folders}</strong><small>Keep ideas organized</small></article>
            <article><span>Tags</span><strong>{stats.tags}</strong><small>{stats.attachments} attachments</small></article>
            <article><span>Words</span><strong>{stats.words.toLocaleString()}</strong><small>Estimated {formatBytes(storageSize)} across notes and files</small></article>
          </section>

          <div className="notepad-toolbar">
            <label className="notepad-search"><span aria-hidden="true">⌕</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search notes, folders, tags, files…" aria-label="Search all notes" /></label>
            <label className="notepad-sort">Sort<select value={sort} onChange={(event) => setSort(event.target.value)}><option value="updated">Recently edited</option><option value="oldest">Oldest</option><option value="title-asc">Title A–Z</option><option value="title-desc">Title Z–A</option><option value="largest">Most words</option></select></label>
            <div className="notepad-display-toggle" aria-label="Note display">
              <button type="button" className={display === 'grid' ? 'is-active' : ''} onClick={() => setDisplay('grid')} aria-label="Grid view">▦</button>
              <button type="button" className={display === 'list' ? 'is-active' : ''} onClick={() => setDisplay('list')} aria-label="List view">☷</button>
            </div>
          </div>
        </>
      )}

      {!focusMode && (
        <div className="notepad-layout">
          <aside className="notepad-sidebar" aria-label="Notepad navigation">
            <div className="notepad-side-section">
              <div className="notepad-side-title">LIBRARY</div>
              {viewItems.filter(([id]) => ['all', 'recent', 'pinned'].includes(id)).map(renderViewButton)}
              <details className="notepad-side-more">
                <summary>More views</summary>
                {viewItems.filter(([id]) => !['all', 'recent', 'pinned'].includes(id)).map(renderViewButton)}
              </details>
            </div>
            <details className="notepad-side-section notepad-side-disclosure">
              <summary>Folders <small>{folderTree.length}</small></summary>
              <button className="notepad-add-side-item" type="button" onClick={() => setShowFolderForm((shown) => !shown)}>Add folder</button>
              {showFolderForm && <form className="notepad-mini-form" onSubmit={createFolder}>
                <input value={folderDraft.name} onChange={(event) => setFolderDraft((current) => ({ ...current, name: event.target.value }))} placeholder="Folder name" aria-label="Folder name" maxLength={80} required />
                <select value={folderDraft.parent_id} onChange={(event) => setFolderDraft((current) => ({ ...current, parent_id: event.target.value }))} aria-label="Parent folder"><option value="">Top-level</option>{folderTree.map((folder) => <option value={folder.id} key={folder.id}>{'　'.repeat(folder.depth)}{folder.name}</option>)}</select>
                <button className="save-button" type="submit">Create</button>
              </form>}
              {folderTree.map((folder) => <div className={`notepad-side-folder ${activeFolder === folder.id ? 'is-active' : ''}`} key={folder.id}>
                <button type="button" onClick={() => { setActiveFolder(folder.id); setActiveTag(null); setActiveCategory(null); setActiveView('all') }} style={{ paddingLeft: `${10 + folder.depth * 12}px` }}><span style={{ color: folder.color }}>▰</span>{folder.name}<small>{notes.filter((note) => note.folder_id === folder.id && !note.deleted_at && !note.archived_at).length}</small></button>
                <button type="button" onClick={() => removeFolder(folder)} aria-label={`Delete ${folder.name} folder`}>×</button>
              </div>)}
            </details>
            <details className="notepad-side-section notepad-side-disclosure">
              <summary>Tags <small>{tags.length}</small></summary>
              <button className="notepad-add-side-item" type="button" onClick={() => setShowTagForm((shown) => !shown)}>Add tag</button>
              {showTagForm && <form className="notepad-mini-form notepad-tag-form" onSubmit={createTag}>
                <input value={tagDraft.name} onChange={(event) => setTagDraft((current) => ({ ...current, name: event.target.value }))} placeholder="Tag name" aria-label="Tag name" maxLength={40} required />
                <input type="color" value={tagDraft.color} onChange={(event) => setTagDraft((current) => ({ ...current, color: event.target.value }))} aria-label="Tag color" />
                <button className="save-button" type="submit">Add</button>
              </form>}
              {tags.map((tag) => <div className={`notepad-tag-item ${activeTag === tag.name ? 'is-active' : ''}`} key={tag.id}>
                <button type="button" onClick={() => { setActiveTag(tag.name); setActiveFolder(null); setActiveCategory(null); setActiveView('all') }}><i style={{ backgroundColor: tag.color }} />{tag.name}<small>{notes.filter((note) => (note.tags || []).includes(tag.name) && !note.deleted_at).length}</small></button>
                <input type="color" value={tag.color} onChange={(event) => updateTagColor(tag, event.target.value)} aria-label={`Change ${tag.name} color`} />
                <button type="button" onClick={() => deleteTag(tag)} aria-label={`Delete ${tag.name} tag`}>×</button>
              </div>)}
              {!tags.length && <p className="notepad-side-empty">Your tags will appear here.</p>}
            </details>
            <details className="notepad-side-section notepad-side-disclosure">
              <summary>Categories</summary>
              {[...new Set(notes.filter((note) => !note.deleted_at && !note.archived_at).map((note) => note.category).filter(Boolean))].sort().map((category) => <button className={`notepad-side-item ${activeCategory === category ? 'is-active' : ''}`} type="button" key={category} onClick={() => { setActiveCategory(category); setActiveFolder(null); setActiveTag(null); setActiveView('all') }}><span>{category}</span><small>{notes.filter((note) => note.category === category && !note.deleted_at && !note.archived_at).length}</small></button>)}
            </details>
            <details className="notepad-side-section notepad-side-disclosure notepad-settings">
              <summary>Preferences</summary>
              <label>Editor width<select value={settings.editor_width || 'comfortable'} onChange={(event) => saveSettings({ editor_width: event.target.value })}><option value="comfortable">Comfortable</option><option value="wide">Wide</option></select></label>
              <label>Default view<select value={settings.default_view || 'grid'} onChange={(event) => { setDisplay(event.target.value); saveSettings({ default_view: event.target.value }) }}><option value="grid">Grid</option><option value="list">List</option></select></label>
              <p>{online ? '● Online · syncing enabled' : '○ Offline · edits are saved locally'}</p>
            </details>
          </aside>

          <section className="notepad-note-browser" aria-label="Notes">
            <div className="notepad-list-heading"><div><strong>{activeTag ? `# ${activeTag}` : activeCategory || (activeFolder ? folders.find((folder) => folder.id === activeFolder)?.name : viewItems.find(([id]) => id === activeView)?.[1] || 'All notes')}</strong><span>{visibleNotes.length} notes</span></div>
              <label className="notepad-template-select">Template<select value="" onChange={(event) => { const selected = templateItems.find((item) => String(item.id) === event.target.value); if (selected) applyTemplate(selected) }}><option value="">Start from template…</option>{templateItems.map((template) => <option value={template.id} key={template.id}>{template.name}{template.is_default ? ' · built-in' : ''}</option>)}</select></label>
            </div>
            {showTemplateForm && <form className="notepad-template-form" onSubmit={createTemplate}><input value={templateDraft} onChange={(event) => setTemplateDraft(event.target.value)} placeholder="Template name" aria-label="Template name" required /><button className="save-button" type="submit">Save template</button></form>}
            <div className={`notepad-note-grid ${display === 'list' ? 'is-list' : ''}`}>{renderNoteList()}</div>
            {hasMoreNotes && <button className="notepad-load-more" type="button" onClick={loadMoreNotes} disabled={loadingMoreNotes || !online}>{loadingMoreNotes ? 'Loading…' : online ? 'Load more notes' : 'Reconnect to load more'}</button>}
            {templates.length > 0 && <details className="notepad-template-manager"><summary>Manage custom templates ({templates.length})</summary>{templates.map((template) => <div key={template.id}><span>{template.name}</span><button type="button" onClick={() => deleteTemplate(template)}>Delete</button></div>)}</details>}
          </section>
        </div>
      )}

      <section className={`notepad-editor-shell ${focusMode ? 'is-focus-mode' : ''}`} aria-label="Note editor">
        {!form ? (
          <div className="notepad-editor-empty"><span aria-hidden="true">✎</span><h2>Select a note or start writing</h2><p>Your notes are private to your account and stay organized across your workspace.</p><button className="save-button" type="button" onClick={() => createNote()}>Create a note</button></div>
        ) : (
          <>
            <header className="notepad-editor-header">
              <div className="notepad-save-indicator"><i className={saveStatus === 'Saved' ? 'is-saved' : ''} />{saving ? 'Saving…' : online ? saveStatus : 'Offline draft'}{localCacheError && <span title="Local cache could not be saved"> · local storage full</span>}</div>
              <div className="notepad-editor-actions">
                {activeNote?.deleted_at ? <>
                  <button type="button" onClick={() => restoreNote(activeNote)}>Restore</button>
                  <button type="button" className="notepad-danger-action" onClick={() => permanentlyDeleteNote(activeNote)}>Delete forever</button>
                </> : <>
                  <button type="button" className={form.is_pinned ? 'is-on' : ''} onClick={() => setNoteFlag('is_pinned', !form.is_pinned)} title="Pin note">⌖</button>
                  <button type="button" className={form.is_favorite ? 'is-on' : ''} onClick={() => setNoteFlag('is_favorite', !form.is_favorite)} title="Favorite note">☆</button>
                  <button type="button" disabled={!activeNote} onClick={archiveNote}>{activeNote?.archived_at ? 'Restore' : 'Archive'}</button>
                  <button type="button" disabled={!activeNote} onClick={() => duplicateNote()}>Duplicate</button>
                  <button type="button" disabled={!activeNote} onClick={loadVersions}>History</button>
                  <button type="button" onClick={() => setFocusMode((value) => !value)}>{focusMode ? 'Exit focus' : 'Focus'}</button>
                  <details className="notepad-export-menu"><summary>Export</summary><div>
                    <button type="button" onClick={() => exportNote(notePayload(form, userId, activeNote), 'md')}>Markdown</button>
                    <button type="button" onClick={() => exportNote(notePayload(form, userId, activeNote), 'txt')}>Plain text</button>
                    <button type="button" onClick={() => exportNote(notePayload(form, userId, activeNote), 'html')}>HTML</button>
                    <button type="button" onClick={() => exportNote(notePayload(form, userId, activeNote), 'json')}>JSON</button>
                  </div></details>
                  <button type="button" onClick={printNote}>Print / PDF</button>
                  <button type="button" className="notepad-danger-action" disabled={!activeNote} onClick={() => moveToTrash()}>Move to Trash</button>
                </>}
                <button type="button" className="save-button" disabled={saving} onClick={() => saveNote(form, false)}>Save</button>
              </div>
            </header>

            {syncConflicts.includes(selectedId) && <div className="notepad-conflict" role="alert">
              <span>This note changed in the cloud while you were offline. Choose which copy to keep.</span>
              <button type="button" onClick={() => resolveSyncConflict('cloud')}>Use cloud copy</button>
              <button type="button" className="save-button" onClick={() => resolveSyncConflict('local')}>Keep my local copy</button>
            </div>}

            <div className="notepad-editor-metadata">
              <label>Folder<select value={form.folder_id || ''} onChange={(event) => updateForm({ folder_id: event.target.value })}><option value="">No folder</option>{folderTree.map((folder) => <option value={folder.id} key={folder.id}>{'　'.repeat(folder.depth)}{folder.name}</option>)}</select></label>
              <label>Category<input value={form.category || ''} onChange={(event) => updateForm({ category: event.target.value })} list="notepad-category-options" maxLength={50} /><datalist id="notepad-category-options"><option>Personal</option><option>Work</option><option>Study</option><option>Projects</option><option>Meeting</option><option>Reference</option><option>Finance</option></datalist></label>
              <label>Tags<input value={form.tags_csv || ''} onChange={(event) => updateForm({ tags_csv: event.target.value })} placeholder="Ideas, urgent, work" /></label>
              <label className="notepad-color-field">Note color<input type="color" value={form.color || '#ffffff'} onChange={(event) => updateForm({ color: event.target.value })} /></label>
            </div>

            <label className="notepad-title-wrap"><span className="sr-only">Note title</span><input className="notepad-title-input" value={form.title || ''} onChange={(event) => updateForm({ title: event.target.value })} placeholder="Untitled note" maxLength={200} /></label>

            <div className="notepad-toolbar-row">
              <div className="notepad-editor-modes"><button className={editorMode === 'write' ? 'is-active' : ''} type="button" onClick={() => setEditorMode('write')}>Write</button><button className={editorMode === 'preview' ? 'is-active' : ''} type="button" onClick={() => setEditorMode('preview')}>Preview</button><button className={editorMode === 'split' ? 'is-active' : ''} type="button" onClick={() => setEditorMode('split')}>Split</button></div>
              {editorMode !== 'preview' && <div className="notepad-format-tools" aria-label="Markdown formatting">
                <button type="button" onClick={() => formatSelection('**')} title="Bold">B</button>
                <button type="button" onClick={() => formatSelection('*')} title="Italic"><i>I</i></button>
                <button type="button" onClick={() => formatSelection('~~')} title="Strikethrough"><s>S</s></button>
                <button type="button" onClick={() => formatSelection('`')} title="Inline code">{'</>'}</button>
                <button type="button" onClick={() => formatSelection('## ', '')} title="Heading">H</button>
                <button type="button" onClick={() => formatSelection('- ', '')} title="Bullet list">• List</button>
                <button type="button" onClick={() => formatSelection('- [ ] ', '')} title="Checklist">☐</button>
                <button type="button" onClick={() => formatSelection('> ', '')} title="Quote">❞</button>
                <button type="button" onClick={() => formatSelection('[', '](https://)')} title="Insert link">↗</button>
                <button type="button" onClick={() => formatSelection('```\n', '\n```')} title="Code block">Code</button>
                <button type="button" onClick={() => updateForm({ body: `${form.body || ''}\n\n---\n\n` })} title="Divider">―</button>
              </div>}
            </div>

            <div className={`notepad-editor-content mode-${editorMode}`}>
              {editorMode !== 'preview' && <label className="sr-only" htmlFor="notepad-editor-input">Write your note in Markdown</label>}
              {editorMode !== 'preview' && <textarea id="notepad-editor-input" className="notepad-editor-input" value={form.body || ''} onChange={(event) => updateForm({ body: event.target.value })} placeholder="Start writing… Markdown is supported." spellCheck />}
              {editorMode !== 'write' && <article className="notepad-markdown-preview" dangerouslySetInnerHTML={{ __html: markdownHtml(form.body) }} />}
            </div>

            <footer className="notepad-editor-footer">
              <span>{currentWordCount} words · {String(form.body || '').length} characters · {estimateReadingMinutes(form.body || '')} min read</span>
              <span>Edited {dateLabel(form.updated_at || activeNote?.updated_at || new Date()) || 'just now'} · Ctrl/⌘ + S to save</span>
            </footer>

            <div className="notepad-editor-sections">
              <details open>
                <summary>Checklist <span>{checklistCount}/{checklistTotal} done</span></summary>
                <div className="notepad-checklist">
                  {(form.checklist || []).map((item, index) => <div className={`notepad-checklist-item ${item.done ? 'is-done' : ''}`} key={item.id}>
                    <input type="checkbox" checked={Boolean(item.done)} onChange={(event) => updateChecklistItem(item.id, { done: event.target.checked })} aria-label={`Mark ${item.text} ${item.done ? 'incomplete' : 'complete'}`} />
                    <input className="notepad-checklist-text" value={item.text} onChange={(event) => updateChecklistItem(item.id, { text: event.target.value })} aria-label="Checklist item" />
                    <input type="date" value={item.due_date || ''} onChange={(event) => updateChecklistItem(item.id, { due_date: event.target.value })} aria-label="Checklist due date" />
                    <select value={item.priority || 'medium'} onChange={(event) => updateChecklistItem(item.id, { priority: event.target.value })} aria-label="Checklist priority"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
                    <button type="button" onClick={() => moveChecklistItem(index, -1)} aria-label="Move checklist item up">↑</button>
                    <button type="button" onClick={() => moveChecklistItem(index, 1)} aria-label="Move checklist item down">↓</button>
                    <button type="button" onClick={() => updateForm({ checklist: form.checklist.filter((entry) => entry.id !== item.id) })} aria-label="Delete checklist item">×</button>
                  </div>)}
                  <form className="notepad-checklist-add" onSubmit={addChecklistItem}><input value={checklistDraft} onChange={(event) => setChecklistDraft(event.target.value)} placeholder="Add a checklist item…" aria-label="New checklist item" /><button className="cancel-button" type="submit">Add item</button></form>
                  {checklistTotal > 0 && <div className="notepad-checklist-progress"><span style={{ width: `${checklistCount / checklistTotal * 100}%` }} /></div>}
                  {checklistTotal > 0 && <button className="text-button" type="button" onClick={convertChecklistToTasks}>Add incomplete items to Calendar tasks</button>}
                </div>
              </details>

              <details>
                <summary>Files and images <span>{selectedAttachments.length}</span></summary>
                <div className="notepad-attachments">
                  {!selectedId && <p>Save this note before attaching files.</p>}
                  <label className={`notepad-upload-button ${!selectedId || attachmentBusy ? 'is-disabled' : ''}`}>＋ {attachmentBusy ? 'Uploading…' : 'Add attachments'}<input type="file" multiple disabled={!selectedId || attachmentBusy} onChange={uploadAttachments} /></label>
                  {selectedAttachments.map((attachment) => <div className="notepad-attachment" key={attachment.id}><span>{attachment.mime_type.startsWith('image/') ? '▧' : '↗'}</span><div><strong>{attachment.file_name}</strong><small>{formatBytes(attachment.file_size)}</small></div><button type="button" onClick={() => downloadAttachment(attachment)}>Open</button><button type="button" onClick={() => removeAttachment(attachment)} aria-label={`Remove ${attachment.file_name}`}>×</button></div>)}
                </div>
              </details>

              <details>
                <summary>Links and conversions</summary>
                <div className="notepad-integrations">
                  <label>Calendar event<select value={form.linked_event_id || ''} onChange={(event) => updateForm({ linked_event_id: event.target.value })}><option value="">No event linked</option>{calendarEvents.map((calendarEvent) => <option key={calendarEvent.id} value={calendarEvent.id}>{calendarEvent.event_date} · {calendarEvent.title}</option>)}</select></label>
                  <form onSubmit={scheduleInCalendar}><label>Schedule this note<input type="date" value={scheduleDate} onChange={(event) => setScheduleDate(event.target.value)} required /></label><button className="cancel-button" type="submit">Create Calendar event</button></form>
                  <label>Related notes<select multiple value={form.linked_note_ids || []} onChange={(event) => updateForm({ linked_note_ids: Array.from(event.target.selectedOptions, (option) => option.value) })} aria-label="Related notes">{notes.filter((note) => note.id !== selectedId && !note.deleted_at).map((note) => <option key={note.id} value={note.id}>{note.title || 'Untitled note'}</option>)}</select></label>
                  {(selectedLinks.length > 0 || incomingLinks.length > 0) && <div className="notepad-backlinks"><strong>Backlinks</strong>{[...selectedLinks.map((link) => link.to_note_id), ...incomingLinks.map((link) => link.from_note_id)].map((id) => { const note = notes.find((item) => item.id === id); return note ? <button type="button" key={id} onClick={() => openNote(note)}>{note.title || 'Untitled note'}</button> : null })}</div>}
                  <button className="cancel-button" type="button" onClick={() => { setFlashcardDraft({ question: form.title || '', answer: markdownToText(form.body) }); setShowFlashcardForm((shown) => !shown) }}>Convert to flashcard</button>
                  {showFlashcardForm && <form className="notepad-flashcard-form" onSubmit={createFlashcard}><label>Question<input value={flashcardDraft.question} onChange={(event) => setFlashcardDraft((current) => ({ ...current, question: event.target.value }))} required /></label><label>Answer<textarea rows={3} value={flashcardDraft.answer} onChange={(event) => setFlashcardDraft((current) => ({ ...current, answer: event.target.value }))} required /></label><button className="save-button" type="submit">Create flashcard</button></form>}
                </div>
              </details>
            </div>
          </>
        )}
      </section>

      {showHistory && <div className="notepad-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowHistory(false) }}>
        <section className="notepad-history-modal" role="dialog" aria-modal="true" aria-labelledby="notepad-history-title">
          <header><div><span className="date-eyebrow">RECOVERY</span><h2 id="notepad-history-title">Version history</h2><p>Restore an earlier version without losing the current one.</p></div><button type="button" onClick={() => setShowHistory(false)} aria-label="Close version history">×</button></header>
          {!versions.length ? <p>No previous versions yet. Versions are saved as you make meaningful edits.</p> : versions.map((version) => <article className="notepad-version-row" key={version.id}><div><strong>{version.title || 'Untitled note'}</strong><small>{new Date(version.created_at).toLocaleString()} · {wordCount(markdownToText(version.body))} words</small><p>{markdownToText(version.body).slice(0, 170)}</p></div><button className="cancel-button" type="button" onClick={() => restoreVersion(version)}>Restore</button></article>)}
        </section>
      </div>}

      {error && <p className="notepad-feedback is-error" role="alert">{error}<button type="button" onClick={() => setError('')} aria-label="Dismiss error">×</button></p>}
      {notice && <p className="notepad-feedback" role="status">{notice}<button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice">×</button></p>}
      {loading && <div className="notepad-loading" role="status">Loading your Notepad…</div>}
    </div>
  )
}

export default NotepadWorkspace
