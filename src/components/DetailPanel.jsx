import { useEffect, useRef, useState } from 'react'
import QRCode from 'react-qr-code'
import { fetchAttachments, fetchContact, fetchNote, openAttachmentFolder, saveNote, attachmentUrl } from '../lib/api.js'
import { fileToSquareJpeg } from '../lib/image.js'
import { contactToVcardQr } from '../lib/vcard.js'
import CategoryPicker from './CategoryPicker.jsx'

const DEFAULT_PRIVATE_FIELDS = [
  ['X-POWER', 'Power'],
  ['X-EDUCATION', 'Education'],
  ['X-BIRTHPLACE', 'Birthplace'],
  ['X-ID', 'ID'],
  ['X-PASSPORT', 'Passport'],
  ['X-WECHAT', 'WeChat'],
  ['X-XCOM', 'X.com'],
]

function normalizePrivateFields (fields) {
  const list = Array.isArray(fields) ? fields.map(f => ({ key: String(f?.key || '').trim().toUpperCase(), value: String(f?.value ?? '') })) : []
  const byKey = new Map()
  for (const f of list) {
    if (!f.key) continue
    if (!byKey.has(f.key)) byKey.set(f.key, f.value)
  }
  const out = DEFAULT_PRIVATE_FIELDS.map(([key]) => ({ key, value: byKey.get(key) ?? '' }))
  for (const [key, value] of byKey.entries()) {
    if (!DEFAULT_PRIVATE_FIELDS.some(([k]) => k === key)) out.push({ key, value })
  }
  return out
}

function privateFieldLabel (key) {
  return DEFAULT_PRIVATE_FIELDS.find(([k]) => k === key)?.[1] || key
}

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
  const [showPrivate, setShowPrivate] = useState(false)
  const [uidCopied, setUidCopied] = useState(false)
  const [uidBusy, setUidBusy] = useState(false)
  const [uidError, setUidError] = useState('')
  const [vcardCopied, setVcardCopied] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [attachments, setAttachments] = useState(null)
  const [attLoading, setAttLoading] = useState(false)
  const [attError, setAttError] = useState('')
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const [noteError, setNoteError] = useState('')
  const uidTimer = useRef(null)
  const vcardTimer = useRef(null)
  const photoInputRef = useRef(null)
  const lastPersonRef = useRef(null)

  const loadAttachments = async (id) => {
    if (!id) { setAttachments(null); return }
    setAttLoading(true)
    setAttError('')
    try {
      const data = await fetchAttachments(id)
      setAttachments(data)
    } catch (e) {
      setAttError(e.message || 'Failed to load attachments')
      setAttachments(null)
    } finally {
      setAttLoading(false)
    }
  }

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
      setDraft(c ? { ...c, categories: [...(c.categories || [])], private_fields: normalizePrivateFields(c.private_fields) } : null)
      setEditing(false)
      setNoteOpen(false)
      setNoteDraft('')
      setNoteError('')
      setAttachments(null)
      loadAttachments(personId)
      // fetch full contact details (D3: compact graph may not have all fields)
      fetchContact(personId).then(full => {
        if (cancelled) return
        setDraft(prev => ({ ...(prev || {}), ...full, categories: [...(full.categories || [])], private_fields: normalizePrivateFields(full.private_fields ?? prev?.private_fields) }))
      }).catch(() => {})
    } else {
      setDraft(null)
      setEditing(false)
      setAttachments(null)
      setNoteOpen(false)
    }
    return () => { cancelled = true }
  }, [selected, graph])

  useEffect(() => {
    setUidCopied(false)
    setUidError('')
    setVcardCopied(false)
    setPhotoError('')
    setPhotoBusy(false)
    setShowPrivate(false)
  }, [selected?.personId])

  useEffect(() => () => {
    if (uidTimer.current) clearTimeout(uidTimer.current)
    if (vcardTimer.current) clearTimeout(vcardTimer.current)
  }, [])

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
      setDraft(d => ({ ...d, ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? d?.private_fields) }))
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

  const handleVcardClick = async () => {
    const p = draft?.file_path
    if (!p) return
    const ok = await copyToClipboard(p)
    if (!ok) return
    setVcardCopied(true)
    if (vcardTimer.current) clearTimeout(vcardTimer.current)
    vcardTimer.current = setTimeout(() => setVcardCopied(false), 1600)
  }

  const openNote = async () => {
    if (!draft?.uid) return
    setNoteError('')
    try {
      const n = await fetchNote(draft.uid)
      setNoteDraft(n.content || '')
      setNoteOpen(true)
    } catch (e) {
      setNoteError(e.message || 'Failed to load note')
    }
  }

  const saveNoteHandler = async () => {
    if (!draft?.uid) return
    setNoteSaving(true)
    setNoteError('')
    try {
      await saveNote(draft.uid, noteDraft)
      setNoteOpen(false)
      await loadAttachments(draft.uid)
    } catch (e) {
      setNoteError(e.message || 'Failed to save note')
    } finally {
      setNoteSaving(false)
    }
  }

  const openFolderHandler = async () => {
    if (!draft?.uid) return
    setAttError('')
    try {
      await openAttachmentFolder(draft.uid)
      await loadAttachments(draft.uid)
    } catch (e) {
      setAttError(e.message || 'Failed to open folder')
    }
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

  const vcardQr = contactToVcardQr(draft)
  const update = (field, value) => setDraft(d => ({ ...d, [field]: value }))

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
        {draft.file_path && (
          <button
            className={'uid-box vcard-box' + (vcardCopied ? ' copied' : '')}
            onClick={handleVcardClick}
            title={`${draft.file_path}\nClick to copy VCF path`}
          >
            <span className="vcard-path">vcf</span>
            <span className="uid-icon">{vcardCopied ? '✓' : '⧉'}</span>
          </button>
        )}
        {!editing && (
          <button className="btn sm primary" onClick={() => setEditing(true)}>Edit</button>
        )}
      </div>

      {photoError && <div className="photo-error">{photoError}</div>}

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
          <CategoryPicker
            categories={graph.categories || []}
            value={draft.categories || []}
            onChange={cats => setDraft(d => ({ ...d, categories: cats }))}
          />
          <label>Private fields</label>
          {normalizePrivateFields(draft.private_fields).map(f => (
            <div key={f.key} style={{ marginBottom: 8 }}>
              <label style={{ fontSize: 11, opacity: 0.8 }}>{privateFieldLabel(f.key)}</label>
              <input
                className="edit-input"
                value={f.value}
                onChange={e => {
                  const value = e.target.value
                  setDraft(d => {
                    const list = normalizePrivateFields(d.private_fields)
                    const idx = list.findIndex(x => x.key === f.key)
                    if (idx >= 0) list[idx] = { ...list[idx], value }
                    return { ...d, private_fields: list }
                  })
                }}
              />
            </div>
          ))}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button className="btn" onClick={() => { const c = graph.contactById.get(selected.personId); setDraft(c ? { ...c, categories: [...(c.categories || [])], private_fields: normalizePrivateFields(c.private_fields) } : null); setEditing(false) }}>Cancel</button>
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

          <div className="kv attachments">
            <h4>Attachments</h4>
            {!(draft.has_uid && draft.uid) ? (
              <div className="hint">Create a UID to enable attachments.</div>
            ) : (
              <>
                <div className="btn-row" style={{ marginBottom: 8 }}>
                  <button className="btn sm" onClick={openNote}>{attachments?.note?.exists ? 'Edit note' : 'Add note'}</button>
                  <button className="btn sm" onClick={openFolderHandler}>Open folder</button>
                  <button className="btn sm" onClick={() => loadAttachments(draft.uid)} disabled={attLoading}>{attLoading ? '…' : 'Refresh'}</button>
                </div>
                {attError && <div className="photo-error">{attError}</div>}
                {noteError && <div className="photo-error">{noteError}</div>}
                {noteOpen && (
                  <div className="note-editor">
                    <textarea
                      className="edit-input"
                      rows={8}
                      value={noteDraft}
                      onChange={e => setNoteDraft(e.target.value)}
                      placeholder="Write markdown note…"
                    />
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      <button className="btn sm primary" onClick={saveNoteHandler} disabled={noteSaving}>{noteSaving ? 'Saving…' : 'Save note'}</button>
                      <button className="btn sm" onClick={() => { setNoteOpen(false); setNoteError('') }}>Cancel</button>
                    </div>
                  </div>
                )}
                {attachments?.files?.length > 0 ? (
                  <div className="att-list">
                    {attachments.files.map(f => (
                      <a
                        key={f.name}
                        className="att-file"
                        href={attachmentUrl(draft.uid, f.name)}
                        target="_blank"
                        rel="noreferrer"
                        title={f.name}
                      >
                        <span className="att-name">{f.name}</span>
                        <span className="att-meta">{Math.ceil((f.size || 0) / 1024)} KB</span>
                      </a>
                    ))}
                  </div>
                ) : (
                  !attLoading && <div className="hint">No attachment files. Use Open folder, drop files in, then Refresh.</div>
                )}
              </>
            )}
          </div>

          {draft.categories?.length > 0 && (
            <div className="kv">
              <h4>Categories</h4>
              <div className="chip-row">
                {draft.categories.map(t => <span className="chip" key={t}>{t}</span>)}
              </div>
            </div>
          )}
          {(() => {
            const vals = (draft.private_fields || []).filter(f => String(f.value || '').trim())
            if (!vals.length) return null
            return (
              <div className="kv">
                <h4>
                  Private
                  <button className="btn sm" style={{ marginLeft: 8, padding: '1px 8px', fontSize: 11 }} onClick={() => setShowPrivate(v => !v)}>
                    {showPrivate ? 'Hide' : 'Show'}
                  </button>
                </h4>
                {showPrivate && vals.map(f => (
                  <div className="line" key={f.key}><span className="tagtype">{privateFieldLabel(f.key)}</span><span>{f.value}</span></div>
                ))}
              </div>
            )
          })()}
          {!editing && vcardQr && (
            <div className="qr-block">
              <div className="uid-label">QR</div>
              <div className="qr-code">
                <QRCode value={vcardQr} size={132} level="M" bgColor="#FFFFFF" fgColor="#111827" />
              </div>
              <div className="hint">{vcardQr.length > 1800 ? 'vCard QR · photo excluded · large, may be hard to scan' : 'vCard QR · photo excluded'}</div>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
