import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'

const profileColumns = 'user_id, display_name, photo_path, bio, contact, interests, tiktok_url, updated_at'
const emptyForm = {
  displayName: '',
  bio: '',
  contact: '',
  interests: '',
  tiktokUrl: '',
}

function getErrorMessage(error) {
  if (error.code === '42P01' || error.code === '42703') {
    return 'User profiles are not set up yet. Run the latest supabase/schema.sql in the Supabase SQL Editor, then reload this page.'
  }
  if (error.code === '42501') {
    return 'Supabase denied access to profiles. Sign in with an approved account and run the latest supabase/schema.sql.'
  }
  return error.message || 'Could not load user profiles.'
}

function displayName(profile) {
  return profile.display_name?.trim() || 'Daylist member'
}

function Avatar({ profile, imageUrl, className = '' }) {
  return (
    <div className={`people-avatar ${className}`}>
      {imageUrl
        ? <img src={imageUrl} alt={`${displayName(profile)} profile`} />
        : <span aria-hidden="true">{displayName(profile).slice(0, 1).toUpperCase()}</span>}
    </div>
  )
}

export default function UserProfiles({ userId }) {
  const [profiles, setProfiles] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [selectedPhoto, setSelectedPhoto] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [profileRefresh, setProfileRefresh] = useState(0)

  const ownProfile = profiles.find((item) => item.user_id === userId)
  const photoPreview = useMemo(
    () => selectedPhoto ? URL.createObjectURL(selectedPhoto) : null,
    [selectedPhoto],
  )

  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview)
  }, [photoPreview])

  const fetchProfiles = useCallback(async () => {
    const { data, error: queryError } = await supabase
      .from('user_profiles')
      .select(profileColumns)
      .order('display_name', { ascending: true })
    if (queryError) throw queryError

    return Promise.all((data || []).map(async (item) => {
      if (!item.photo_path) return { ...item, photoUrl: null }
      const { data: signedPhoto, error: photoError } = await supabase.storage
        .from('profile-photos')
        .createSignedUrl(item.photo_path, 3600)
      if (photoError) throw photoError
      return { ...item, photoUrl: signedPhoto.signedUrl }
    }))
  }, [])

  useEffect(() => {
    let isCurrent = true
    async function loadProfiles() {
      try {
        const loadedProfiles = await fetchProfiles()
        if (!isCurrent) return
        setProfiles(loadedProfiles)
        setError('')
      } catch (loadError) {
        if (!isCurrent) return
        console.error('Could not load member profiles:', loadError)
        setError(getErrorMessage(loadError))
      } finally {
        if (isCurrent) setLoading(false)
      }
    }

    loadProfiles()
    return () => { isCurrent = false }
  }, [fetchProfiles, profileRefresh, userId])

  function startEditing() {
    setForm(ownProfile ? {
      displayName: ownProfile.display_name || '',
      bio: ownProfile.bio || '',
      contact: ownProfile.contact || '',
      interests: (ownProfile.interests || []).join(', '),
      tiktokUrl: ownProfile.tiktok_url || '',
    } : emptyForm)
    setSelectedPhoto(null)
    setError('')
    setNotice('')
    setEditing(true)
  }

  function selectPhoto(file) {
    setError('')
    if (!file) {
      setSelectedPhoto(null)
      return
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Choose a JPG, PNG, or WebP profile picture.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Profile pictures must be 5 MB or smaller.')
      return
    }
    setSelectedPhoto(file)
  }

  async function saveProfile(event) {
    event.preventDefault()
    if (saving) return

    const display = form.displayName.trim()
    if (!display) {
      setError('Enter a display name.')
      return
    }
    if (form.tiktokUrl.trim()) {
      try {
        const url = new URL(form.tiktokUrl.trim())
        if (url.protocol !== 'https:' || !/(^|\.)tiktok\.com$/i.test(url.hostname)) {
          throw new Error('invalid TikTok URL')
        }
      } catch {
        setError('Enter a valid TikTok profile URL starting with https://www.tiktok.com/.')
        return
      }
    }

    setSaving(true)
    setError('')
    setNotice('')
    let uploadedPath = null
    let cleanupWarning = ''
    try {
      let photoPath = ownProfile?.photo_path || null
      if (selectedPhoto) {
        const extension = selectedPhoto.type === 'image/jpeg' ? 'jpg' : selectedPhoto.type.split('/')[1]
        uploadedPath = `${userId}/${crypto.randomUUID()}.${extension}`
        const { error: uploadError } = await supabase.storage
          .from('profile-photos')
          .upload(uploadedPath, selectedPhoto, {
            contentType: selectedPhoto.type,
            cacheControl: '3600',
            upsert: false,
          })
        if (uploadError) throw uploadError
        photoPath = uploadedPath
      }

      const { error: saveError } = await supabase
        .from('user_profiles')
        .upsert({
          user_id: userId,
          display_name: display,
          photo_path: photoPath,
          bio: form.bio.trim(),
          contact: form.contact.trim(),
          interests: form.interests.split(',').map((interest) => interest.trim()).filter(Boolean),
          tiktok_url: form.tiktokUrl.trim(),
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id' })
      if (saveError) throw saveError

      if (uploadedPath && ownProfile?.photo_path) {
        const { error: removeError } = await supabase.storage
          .from('profile-photos')
          .remove([ownProfile.photo_path])
        if (removeError) {
          console.error('Could not remove the previous profile picture:', removeError)
          cleanupWarning = 'Your profile was saved, but the previous picture could not be removed.'
        }
      }

      setEditing(false)
      setSelectedPhoto(null)
      setNotice(cleanupWarning || 'Profile saved.')
      setLoading(true)
      setProfileRefresh((current) => current + 1)
    } catch (saveError) {
      console.error('Could not save member profile:', saveError)
      if (uploadedPath) {
        const { error: removeError } = await supabase.storage.from('profile-photos').remove([uploadedPath])
        if (removeError) console.error('Could not remove the unsaved profile picture:', removeError)
      }
      setError(saveError.code === '42501'
        ? getErrorMessage(saveError)
        : saveError.message || 'Could not save your profile.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="people-page">
      <header className="people-heading">
        <div>
          <p className="date-eyebrow">YOUR COMMUNITY</p>
          <h1>Member profiles</h1>
          <p className="page-subtitle">Get to know the people in your Daylist workspace. Profiles are visible to approved members only.</p>
        </div>
        {!editing && <button className="primary-button" type="button" onClick={startEditing}>{ownProfile ? 'Edit my profile' : 'Create my profile'}</button>}
      </header>

      {error && <p className="people-message people-error" role="alert">{error}</p>}
      {notice && <p className="people-message" role="status">{notice}</p>}
      {error && !loading && <button className="text-button" type="button" onClick={() => { setLoading(true); setProfileRefresh((current) => current + 1) }}>Retry loading profiles</button>}

      {editing && (
        <form className="people-editor" onSubmit={saveProfile}>
          <h2>{ownProfile ? 'Edit your profile' : 'Create your profile'}</h2>
          <p className="people-privacy-note">Anything you add here, including your contact details, can be seen by approved app members.</p>
          <div className="people-editor-photo">
            <Avatar profile={{ display_name: form.displayName }} imageUrl={photoPreview || ownProfile?.photoUrl} />
            <label className="people-photo-label">
              Profile picture
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => selectPhoto(event.target.files?.[0])}
              />
              <span>Choose JPG, PNG, or WebP (up to 5 MB)</span>
            </label>
          </div>
          <label className="people-field">
            Display name
            <input maxLength={60} required value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} />
          </label>
          <label className="people-field">
            Bio
            <textarea maxLength={500} rows={3} value={form.bio} onChange={(event) => setForm({ ...form, bio: event.target.value })} />
          </label>
          <label className="people-field">
            Contact
            <input maxLength={160} placeholder="Add a contact method you want members to see" value={form.contact} onChange={(event) => setForm({ ...form, contact: event.target.value })} />
          </label>
          <label className="people-field">
            Favorite things to do
            <input maxLength={300} placeholder="Separate interests with commas" value={form.interests} onChange={(event) => setForm({ ...form, interests: event.target.value })} />
          </label>
          <label className="people-field">
            TikTok profile URL
            <input type="url" maxLength={200} placeholder="https://www.tiktok.com/@username" value={form.tiktokUrl} onChange={(event) => setForm({ ...form, tiktokUrl: event.target.value })} />
          </label>
          <div className="people-form-actions">
            <button className="cancel-button" type="button" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
            <button className="save-button" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
          </div>
        </form>
      )}

      <section className="people-directory" aria-labelledby="people-directory-heading">
        <h2 id="people-directory-heading">Profiles</h2>
        {loading ? (
          <p className="people-empty">Loading profiles…</p>
        ) : profiles.length ? (
          <div className="people-grid">
            {profiles.map((item) => (
              <article className="people-card" key={item.user_id}>
                <div className="people-card-heading">
                  <Avatar profile={item} imageUrl={item.photoUrl} />
                  <div><h3>{displayName(item)}</h3>{item.user_id === userId && <span className="people-you-label">You</span>}</div>
                </div>
                {item.bio && <p className="people-bio">{item.bio}</p>}
                {item.contact && <p className="people-detail"><strong>Contact</strong>{item.contact}</p>}
                {item.interests?.length > 0 && (
                  <div className="people-interests">
                    <strong>Favorite things to do</strong>
                    <div>{item.interests.map((interest) => <span key={interest}>{interest}</span>)}</div>
                  </div>
                )}
                {item.tiktok_url && <a className="people-tiktok" href={item.tiktok_url} target="_blank" rel="noopener noreferrer">TikTok profile ↗</a>}
              </article>
            ))}
          </div>
        ) : (
          <p className="people-empty">No member profiles yet. Create yours to get started.</p>
        )}
      </section>
    </div>
  )
}
