import { useEffect, useRef, useState } from 'react'
import { fetchContact } from '../lib/api.js'
import { fileToSquareJpeg } from '../lib/image.js'

function Avatar ({ contact, size = 48 }) {
  if (contact.photo) {
    return <img className="avatar" src={contact.photo} style={{ width: size, height: size }} alt={contact.name} />
  }
  const letter = (contact.name || '?').trim().charAt(0).toUpperCase()
  return (
    <div className="avatar letter" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {letter}
    </div>
  )
}

async function copyToClipboard (text) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-1000px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

export default function DetailPanel ({ selected, graph, onClose, onFocusPerson, onSave, onSavePhoto, onCreateUid, saving }) {
  const [draft, setDraft] = useState(null)
  const [editing, setEditing] = useState(false)
  const [uidCopied, setUidCopied] = useState(false)
  const [uidBusy, setUidBusy] = useState(false)
  const [uidError, setUidError] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const uidTimer = useRef(null)
  const photoInputRef = useRef(null)
  const lastPersonRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    const personId = selected?.kind === 'person' ? selected.personId : null
    // The graph object is rebuilt whenever contacts change (e.g. after a photo
    // save). Only reload the draft when a *different* person is selected, so
    // an in-progress edit is not reset.
    const changed = lastPersonRef.current !== personId
    lastPersonRef.current = personId
    if (personId) {
      if (!changed) return
      const c = graph.contactById.get(personId)
      setDraft(c ? { ...c, categories: [...(c.categories || [])] } : null)
      setEditing(false)
      // fetch full contact details (D3: compact graph may not have all fields)
      fetchContact(personId).then(full => {
        if (cancelled) return
        setDraft(prev => ({ ...(prev || {}), ...full, categories: [...(full.categories || [])] }))
      }).catch(() => {})
    } else {
      setDraft(null)
      setEditing(false)
    }
    return () => { cancelled = true }
  }, [selected, graph])

  useEffect(() => {
    setUidCopied(false)
    setUidError('')
    setPhotoError('')
    setPhotoBusy(false)
  }, [selected?.personId])

  useEffect(() => () => { if (uidTimer.current) clearTimeout(uidTimer.current) }, [])

  // Picks a file, converts it to 400x400 JPEG locally, then saves just the
  // PHOTO line. The saved card is merged into the draft so a later Save of
  // other fields cannot send the previous photo back.
  const handlePhotoPick = async (event) => {
    const input = event.target
    const file = input.files?.[0]
    if (!file) return
    if (!onSavePhoto || !draft?.uid) {
      input.value = ''
      setPhotoError('Cannot update photo')
      return
    }
    setPhotoError('')
    setPhotoBusy(true)
    try {
      const photo = await fileToSquareJpeg(file)
      const saved = await onSavePhoto(draft.uid || draft.id, photo)
      setDraft(d => ({ ...d, ...saved, categories: [...(saved.categories || [])] }))
    } catch (err) {
      setPhotoError(err.message || 'Photo update failed')
    } finally {
      setPhotoBusy(false)
      // Reset only after the file has been read: clearing the input too early
      // releases the underlying file and makes it unreadable.
      input.value = ''
    }
  }

  const handleUidClick = async () => {
    if (uidBusy) return
    setUidError('')
    let uid = draft?.uid
    const hasUid = !!draft?.has_uid && !!uid
    if (!hasUid) {
      if (!onCreateUid || !draft?.id) { setUidError('Cannot create UID'); return }
      setUidBusy(true)
      try {
        const saved = await onCreateUid(draft.id)
        uid = saved?.uid
      } catch {
        setUidError('Could not create UID')
        setUidBusy(false)
        return
      }
      setUidBusy(false)
    }
    if (!uid) { setUidError('Could not create UID'); return }
    const ok = await copyToClipboard(uid.slice(-12))
    if (!ok) { setUidError('Copy failed'); return }
    setUidCopied(true)
    if (uidTimer.current) clearTimeout(uidTimer.current)
    uidTimer.current = setTimeout(() => setUidCopied(false), 1600)
  }

  if (!selected) return null

  if (selected.kind === 'category' || selected.kind === 'subcategory' || selected.kind === 'subsubcategory') {
    const cat = graph.categoryById.get(selected.id)
    if (!cat) return null
    const kindLabel = selected.kind === 'subcategory' ? 'subcategory' : selected.kind === 'subsubcategory' ? 'subsubcategory' : 'category'
    return (
      <aside className="detail">
        <header>
          <span className="kind">{kindLabel}</span>
          <button className="close" onClick={onClose} title="Close">✕</button>
        </header>
        <div className="person-head">
          <div className="avatar letter" style={{ width: 48, height: 48, fontSize: 18, background: cat.color, color: '#0b1d17' }}>#</div>
          <div>
            <h3>{cat.name}</h3>
            <div className="sub">{cat.members.length} contact{cat.members.length === 1 ? '' : 's'}</div>
          </div>
        </div>
        <div className="kv">
          <h4>Contacts</h4>
          {cat.members.map(m => (
            <button className="member-btn" key={m.id || m.uid} onClick={() => onFocusPerson(m)}>
              <Avatar contact={m} size={26} />
              <span>
                {m.name}
                <div className="sub">{m.title || (m.emails && m.emails[0]?.value) || ''}</div>
              </span>
            </button>
          ))}
        </div>
      </aside>
    )
  }

  if (selected.kind !== 'person' || !draft) return null

  const update = (field, value) => setDraft(d => ({ ...d, [field]: value }))

  const addCategory = (cat) => {
    const c = cat.trim()
    if (!c) return
    setDraft(d => d.categories.includes(c) ? d : { ...d, categories: [...d.categories, c] })
  }
  const removeCategory = (cat) => {
    setDraft(d => ({ ...d, categories: d.categories.filter(x => x !== cat) }))
  }

  const handleSave = async () => {
    if (onSave) await onSave(draft)
    setEditing(false)
  }

  return (
    <aside className="detail">
      <header>
        <span className="kind">person</span>
        <button className="close" onClick={onClose} title="Close">✕</button>
      </header>

      <div className="person-head">
        <div className="avatar-stack">
          <Avatar contact={draft} size={48} />
          {editing && (
            <>
              <button
                type="button"
                className="avatar-edit"
                onClick={() => photoInputRef.current?.click()}
                disabled={photoBusy}
                title="Change photo — converted to a 400×400 JPEG"
                aria-label="Change photo"
              >
                {photoBusy ? '…' : '📷'}
              </button>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                className="avatar-file"
                onChange={handlePhotoPick}
              />
            </>
          )}
        </div>
        <div style={{ flex: 1 }}>
          {editing ? (
            <input className="edit-input" value={draft.name} onChange={e => update('name', e.target.value)} placeholder="Name" />
          ) : (
            <h3>{draft.name || 'Unnamed'}</h3>
          )}
          <div className="sub">{[draft.title, draft.org].filter(Boolean).join(' · ') || 'No organization'}</div>
        </div>
      </div>

      <div className="uid-row">
        <span className="uid-label">UID</span>
        {draft.has_uid && draft.uid ? (
          <button
            className={'uid-box' + (uidCopied ? ' copied' : '')}
            onClick={handleUidClick}
            title={`${draft.uid}\nClick to copy the last 12 characters`}
          >
            <span className="uid-text"><span className="uid-ellipsis">…</span>{draft.uid.slice(-12)}</span>
            <span className="uid-icon">{uidCopied ? '✓' : '⧉'}</span>
          </button>
        ) : (
          <button
            className="uid-box uid-missing"
            onClick={handleUidClick}
            disabled={uidBusy}
            title="This vCard has no UID — click to create one"
          >
            {uidBusy ? 'creating…' : 'none — click to create'}
            {!uidBusy && <span className="uid-icon">＋</span>}
          </button>
        )}
        {uidCopied && <span className="uid-note">Copied</span>}
        {uidError && <span className="uid-note error">{uidError}</span>}
      </div>

      {photoError && <div className="photo-error">{photoError}</div>}

      {!editing && (
        <div className="btn-row" style={{ marginBottom: 12 }}>
          <button className="btn primary" onClick={() => setEditing(true)}>Edit</button>
        </div>
      )}

      {editing && (
        <div className="edit-form">
          <label>Nickname</label>
          <input className="edit-input" value={draft.nickname || ''} onChange={e => update('nickname', e.target.value)} />
          <label>Organization</label>
          <input className="edit-input" value={draft.org || ''} onChange={e => update('org', e.target.value)} />
          <label>Title</label>
          <input className="edit-input" value={draft.title || ''} onChange={e => update('title', e.target.value)} />
          <label>Role</label>
          <input className="edit-input" value={draft.role || ''} onChange={e => update('role', e.target.value)} />
          <label>Email</label>
          <input className="edit-input" value={(draft.emails && draft.emails[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, emails: v ? [{ type: 'home', value: v }] : [] }))
          }} />
          <label>Phone</label>
          <input className="edit-input" value={(draft.phones && draft.phones[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, phones: v ? [{ type: 'cell', value: v }] : [] }))
          }} />
          <label>Birthday</label>
          <input className="edit-input" value={draft.bday || ''} onChange={e => update('bday', e.target.value)} />
          <label>URL</label>
          <input className="edit-input" value={draft.url || ''} onChange={e => update('url', e.target.value)} />
          <label>Note</label>
          <textarea className="edit-input" rows={3} value={draft.note || ''} onChange={e => update('note', e.target.value)} />
          <label>Categories</label>
          <div className="chip-row">
            {(draft.categories || []).map(t => (
              <span key={t} className="chip editable">
                {t}
                <button onClick={() => removeCategory(t)}>✕</button>
              </span>
            ))}
          </div>
          <div className="add-cat">
            <input className="edit-input" placeholder="Add category…" onKeyDown={e => {
              if (e.key === 'Enter') { addCategory(e.target.value); e.target.value = '' }
            }} />
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button className="btn" onClick={() => { setDraft(graph.contactById.get(selected.personId)); setEditing(false) }}>Cancel</button>
          </div>
        </div>
      )}

      {!editing && (
        <div>
          {draft.phones?.length > 0 && (
            <div className="kv">
              <h4>Phones</h4>
              {draft.phones.map((p, i) => (
                <div className="line" key={i}><span className="tagtype">{p.type}</span><span>{p.value}</span></div>
              ))}
            </div>
          )}
          {draft.emails?.length > 0 && (
            <div className="kv">
              <h4>Emails</h4>
              {draft.emails.map((e, i) => (
                <div className="line" key={i}><span className="tagtype">{e.type}</span><span>{e.value}</span></div>
              ))}
            </div>
          )}
          {draft.addresses?.length > 0 && (
            <div className="kv">
              <h4>Addresses</h4>
              {draft.addresses.map((a, i) => (
                <div className="line" key={i}><span className="tagtype">{a.type}</span><span>{a.value}</span></div>
              ))}
            </div>
          )}
          {(draft.url || draft.bday || draft.anniversary) && (
            <div className="kv">
              {draft.url && <div className="line"><span className="tagtype">URL</span><span>{draft.url}</span></div>}
              {draft.bday && <div className="line"><span className="tagtype">Birthday</span><span>{draft.bday}</span></div>}
              {draft.anniversary && <div className="line"><span className="tagtype">Anniversary</span><span>{draft.anniversary}</span></div>}
            </div>
          )}
          {draft.note && (
            <div className="kv">
              <h4>Note</h4>
              <div className="note">{draft.note}</div>
            </div>
          )}
          {draft.categories?.length > 0 && (
            <div className="kv">
              <h4>Categories</h4>
              <div className="chip-row">
                {draft.categories.map(t => <span className="chip" key={t}>{t}</span>)}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
