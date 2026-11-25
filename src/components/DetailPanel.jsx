import { useEffect, useRef, useState } from 'react'
import QRCode from 'react-qr-code'
import { fetchAttachments, fetchContact, fetchNote, openAttachmentFolder, saveNote, attachmentUrl, callPhone, endCall, sendSms } from '../lib/api.js'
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
  const [callBusy, setCallBusy] = useState('')
  const [callMsg, setCallMsg] = useState(null)
  const [endBusy, setEndBusy] = useState('')
  const [smsOpen, setSmsOpen] = useState({})
  const [smsDrafts, setSmsDrafts] = useState({})
  const [smsBusy, setSmsBusy] = useState('')
  const [smsMsg, setSmsMsg] = useState(null)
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
    setCallBusy('')
    setCallMsg(null)
    setEndBusy('')
    setSmsOpen({})
    setSmsDrafts({})
    setSmsBusy('')
    setSmsMsg(null)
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

  const handleCallPhone = async (key, phone) => {
    if (!phone || callBusy) return
    setCallBusy(key)
    setCallMsg(null)
    try {
      const contactId = draft?.uid || draft?.id || selected?.personId
      const res = await callPhone(phone, contactId)
      const rec = res?.recording
      let text = 'Dialing'
      let ok = true
      if (rec?.status === 'started') text = 'Dialing · Recording'
      else if (rec?.status === 'skipped_no_bluetooth') text = 'Dialing · No Bluetooth headset; not recording'
      else if (rec?.status === 'failed') { text = `Dialing · Rec failed: ${rec.message || 'unknown'}`; ok = false }
      setCallMsg({ key, ok, text })
      setTimeout(() => setCallMsg(m => (m?.key === key ? null : m)), 4000)
    } catch (e) {
      setCallMsg({ key, ok: false, text: e.message || 'Call failed' })
    } finally {
      setCallBusy('')
    }
  }

  const handleEndCall = async (key) => {
    if (endBusy) return
    setEndBusy(key)
    setCallMsg(null)
    try {
      const res = await endCall()
      const rec = res?.recording
      const parts = []
      if (res?.ok) parts.push('Ended')
      else parts.push(res?.error || 'End call failed')
      if (rec?.status === 'saved') parts.push(`Saved ${rec.file}`)
      else if (rec?.status === 'failed') parts.push(`Rec failed: ${rec.message || 'unknown'}`)
      setCallMsg({ key, ok: !!res?.ok && rec?.status !== 'failed', text: parts.join(' · ') })
      if (rec?.status === 'saved' && (draft?.uid || draft?.id)) {
        loadAttachments(draft.uid || draft.id)
      }
      setTimeout(() => setCallMsg(m => (m?.key === key ? null : m)), 5000)
    } catch (e) {
      setCallMsg({ key, ok: false, text: e.message || 'End call failed' })
    } finally {
      setEndBusy('')
    }
  }

  const handleSendSms = async (key, phone) => {
    const msg = (smsDrafts[key] || '').trim()
    if (!phone || !msg || smsBusy) return
    setSmsBusy(key)
    setSmsMsg(null)
    try {
      await sendSms(phone, msg)
      setSmsMsg({ key, ok: true, text: 'Sent' })
      setSmsDrafts(d => ({ ...d, [key]: '' }))
      setSmsOpen(o => ({ ...o, [key]: false }))
      setTimeout(() => setSmsMsg(m => (m?.key === key && m.ok ? null : m)), 2500)
    } catch (e) {
      setSmsMsg({ key, ok: false, text: e.message || 'SMS failed' })
    } finally {
      setSmsBusy('')
    }
  }

  const savePhotoBlob = async (blob) => {
    if (!onSavePhoto || !draft?.uid) {
      setPhotoError('Cannot update photo')
      return
    }
    setPhotoError('')
    setPhotoBusy(true)
    try {
      const photo = await fileToSquareJpeg(blob)
      const saved = await onSavePhoto(draft.uid || draft.id, photo)
      setDraft(d => ({ ...d, ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? d?.private_fields) }))
    } catch (err) {
      setPhotoError(err.message || 'Photo update failed')
    } finally {
      setPhotoBusy(false)
    }
  }

  const handlePasteButton = async () => {
    if (photoBusy) return
    setPhotoError('')
    try {
      if (!navigator.clipboard?.read) {
        setPhotoError('No image in clipboard. Use your system screenshot shortcut, then press Ctrl+V.')
        return
      }
      const items = await navigator.clipboard.read()
      for (const item of items) {
        const type = item.types.find(t => /^image\//i.test(t))
        if (type) {
          const blob = await item.getType(type)
          await savePhotoBlob(blob)
          return
        }
      }
      setPhotoError('No image in clipboard. Use your system screenshot shortcut, then press Ctrl+V.')
    } catch (err) {
      setPhotoError(err.message || 'Paste failed — try Ctrl+V')
    }
  }

  useEffect(() => {
    if (!editing || !draft?.uid) return
    const onPaste = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return
      const items = Array.from(e.clipboardData?.items || [])
      const img = items.find(it => /^image\//i.test(it.type || ''))
      if (!img) return
      e.preventDefault()
      const blob = img.getAsFile?.()
      if (blob) savePhotoBlob(blob)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [editing, draft?.uid, onSavePhoto])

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

  const handleGenerateUid = () => {
    if (draft?.has_uid && draft?.uid) {
      const ok = window.confirm('Generate a new UID? This will rename the vCard file and move attachments on Save.')
      if (!ok) return
    }
    const newUid = crypto.randomUUID()
    setDraft(d => ({ ...d, uid: newUid, id: newUid, has_uid: true }))
  }

  const handleSave = async () => {
    if (!onSave) return
    try {
      await onSave(draft, selected.personId)
      setEditing(false)
    } catch {
      // App surfaces the error
    }
  }

  const attachmentsBlock = (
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
          {attachments?.note?.exists && (
            <div className="note-preview" title="note.md preview">{attachments.note.preview || '(empty note)'}</div>
          )}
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
  )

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
              <div className="avatar-actions">
                <button
                  type="button"
                  className="avatar-action"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={photoBusy}
                  title="Choose photo"
                  aria-label="Choose photo"
                >
                  {photoBusy ? '…' : '📷'}
                </button>
                <button
                  type="button"
                  className="avatar-action"
                  onClick={handlePasteButton}
                  disabled={photoBusy}
                  title="Paste image from clipboard (or press Ctrl+V)"
                  aria-label="Paste image"
                >
                  📋
                </button>
              </div>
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
          {editing && <div className="photo-hint">Use your system screenshot shortcut, then press Ctrl+V or click Paste.</div>}
          <h3>{[draft.first_name, draft.last_name].filter(Boolean).join(' ') || draft.name || 'Unnamed'}</h3>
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
        {editing && (
          <button
            type="button"
            className="btn sm"
            onClick={handleGenerateUid}
            title="Generate a new UUID (applied on Save)"
          >
            New UUID
          </button>
        )}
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
          <label>Last name</label>
          <input className="edit-input" value={draft.last_name || ''} onChange={e => update('last_name', e.target.value)} />
          <label>First name</label>
          <input className="edit-input" value={draft.first_name || ''} onChange={e => update('first_name', e.target.value)} />
          <label>Nickname</label>
          <input className="edit-input" value={draft.nickname || ''} onChange={e => update('nickname', e.target.value)} />

          <label>Phone</label>
          <input className="edit-input" value={(draft.phones && draft.phones[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, phones: v ? [{ type: 'cell', value: v }] : [] }))
          }} />

          <label>Email</label>
          <input className="edit-input" value={(draft.emails && draft.emails[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, emails: v ? [{ type: 'home', value: v }] : [] }))
          }} />

          <label>Address</label>
          <input className="edit-input" value={(draft.addresses && draft.addresses[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, addresses: v ? [{ type: 'home', value: v }] : [] }))
          }} />

          <label>Anniversary</label>
          <input className="edit-input" placeholder="YYYY-MM-DD, --MM-DD, or text=..." value={draft.anniversary || ''} onChange={e => update('anniversary', e.target.value)} />
          <label>Birthday</label>
          <input className="edit-input" placeholder="YYYY-MM-DD, --MM-DD, or text=..." value={draft.bday || ''} onChange={e => update('bday', e.target.value)} />

          <label>Organization</label>
          <input className="edit-input" value={draft.org || ''} onChange={e => update('org', e.target.value)} />
          <label>Title</label>
          <input className="edit-input" value={draft.title || ''} onChange={e => update('title', e.target.value)} />
          <label>Role</label>
          <input className="edit-input" value={draft.role || ''} onChange={e => update('role', e.target.value)} />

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

          <label>URL</label>
          <input className="edit-input" value={draft.url || ''} onChange={e => update('url', e.target.value)} />

          <label>Categories</label>
          <CategoryPicker
            categories={graph.categories || []}
            value={draft.categories || []}
            onChange={cats => setDraft(d => ({ ...d, categories: cats }))}
          />

          <label>Note</label>
          <textarea className="edit-input" rows={3} value={draft.note || ''} onChange={e => update('note', e.target.value)} />

          {attachmentsBlock}

          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button className="btn" onClick={() => { const c = graph.contactById.get(selected.personId); setDraft(c ? { ...c, categories: [...(c.categories || [])], private_fields: normalizePrivateFields(c.private_fields) } : null); setEditing(false) }}>Cancel</button>
          </div>
        </div>
      )}

      {!editing && (
        <div>
          {draft.nickname && <div className="kv"><div className="line"><span className="tagtype">Nickname</span><span>{draft.nickname}</span></div></div>}
          {draft.phones?.length > 0 && (
            <div className="kv">
              <h4>Phone</h4>
              {draft.phones.map((p, i) => {
                const k = String(i)
                const msg = callMsg?.key === k ? callMsg : (smsMsg?.key === k ? smsMsg : null)
                return (
                  <div key={i} className="phone-entry">
                    <div className="line phone-line">
                      <span className="tagtype">{p.type}</span>
                      <span className="phone-value">{p.value}</span>
                      {p.value && (
                        <>
                          <button
                            type="button"
                            className="btn sm call-btn"
                            onClick={() => handleCallPhone(k, p.value)}
                            disabled={callBusy === k}
                            title={`Call ${p.value} via adb`}
                            aria-label={`Call ${p.value}`}
                          >{callBusy === k ? '…' : '📞'}</button>
                          <button
                            type="button"
                            className="btn sm call-btn"
                            onClick={() => handleEndCall(k)}
                            disabled={endBusy === k}
                            title="End call via adb"
                            aria-label="End call"
                          >{endBusy === k ? '…' : '⏹'}</button>
                          <button
                            type="button"
                            className="btn sm call-btn"
                            onClick={() => setSmsOpen(o => ({ ...o, [k]: !o[k] }))}
                            title={`Send SMS to ${p.value}`}
                            aria-label={`Send SMS to ${p.value}`}
                          >💬</button>
                        </>
                      )}
                      {msg && <span className={`call-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</span>}
                    </div>
                    {smsOpen[k] && p.value && (
                      <div className="sms-compose">
                        <input
                          className="edit-input sms-input"
                          value={smsDrafts[k] || ''}
                          onChange={e => setSmsDrafts(d => ({ ...d, [k]: e.target.value }))}
                          placeholder="Message text…"
                          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSendSms(k, p.value) } }}
                        />
                        <div className="btn-row">
                          <button type="button" className="btn sm primary" onClick={() => handleSendSms(k, p.value)} disabled={smsBusy === k || !(smsDrafts[k] || '').trim()}>
                            {smsBusy === k ? 'Sending…' : 'Send'}
                          </button>
                          <button type="button" className="btn sm" onClick={() => { setSmsOpen(o => ({ ...o, [k]: false })); setSmsMsg(m => (m?.key === k ? null : m)) }}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {draft.emails?.length > 0 && (
            <div className="kv">
              <h4>Email</h4>
              {draft.emails.map((e, i) => (
                <div className="line" key={i}><span className="tagtype">{e.type}</span><span>{e.value}</span></div>
              ))}
            </div>
          )}
          {draft.addresses?.length > 0 && (
            <div className="kv">
              <h4>Address</h4>
              {draft.addresses.map((a, i) => (
                <div className="line" key={i}><span className="tagtype">{a.type}</span><span>{a.value}</span></div>
              ))}
            </div>
          )}
          {draft.anniversary && <div className="kv"><div className="line"><span className="tagtype">Anniversary</span><span>{draft.anniversary}</span></div></div>}
          {draft.bday && <div className="kv"><div className="line"><span className="tagtype">Birthday</span><span>{draft.bday}</span></div></div>}
          {(draft.org || draft.title || draft.role) && (
            <div className="kv">
              {draft.org && <div className="line"><span className="tagtype">Organization</span><span>{draft.org}{draft.dept ? ` / ${draft.dept}` : ''}</span></div>}
              {draft.title && <div className="line"><span className="tagtype">Title</span><span>{draft.title}</span></div>}
              {draft.role && <div className="line"><span className="tagtype">Role</span><span>{draft.role}</span></div>}
            </div>
          )}
          {(() => {
            const vals = (draft.private_fields || []).filter(f => String(f.value || '').trim())
            if (!vals.length) return null
            return (
              <div className="kv">
                <h4>
                  Private fields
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
          {draft.url && <div className="kv"><div className="line"><span className="tagtype">URL</span><span>{draft.url}</span></div></div>}
          {draft.categories?.length > 0 && (
            <div className="kv">
              <h4>Categories</h4>
              <div className="chip-row">
                {draft.categories.map(t => <span className="chip" key={t}>{t}</span>)}
              </div>
            </div>
          )}
          {draft.note && (
            <div className="kv">
              <h4>Note</h4>
              <div className="note">{draft.note}</div>
            </div>
          )}

          {attachmentsBlock}

          {vcardQr && (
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
