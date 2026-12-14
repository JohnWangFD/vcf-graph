import { useEffect, useRef, useState } from 'react'
import QRCode from 'react-qr-code'
import { appendReviews, fetchAttachments, fetchContact, fetchFolders, fetchLogYaml, hideContactVcf, saveLogYaml, moveContact, openAttachmentFolder, attachmentUrl, smartCall, endCall, sendSms, pullScreenRecording, exportContactAndroid, exportCategoryAndroid, unhideContactVcf, fetchContactSource, saveContactSource, importCallLog, startRecording, stopRecording } from '../lib/api.js'
import { parseMovedLogLine, splitTodoNote } from '../lib/todoNote.js'
import { fileToSquareJpeg } from '../lib/image.js'
import { contactToVcardQr } from '../lib/vcard.js'
import { todayTodoTemplate } from '../lib/dates.js'
import CategoryPicker from './CategoryPicker.jsx'

const PHONETIC_PRIVATE_FIELDS = [
  ['X-PHONETIC-LAST-NAME', 'Phonetic Last Name'],
  ['X-PHONETIC-FIRST-NAME', 'Phonetic First Name'],
]
const DEFAULT_PRIVATE_FIELDS = [
  ['X-ID', 'ID'],
  ['X-PASSPORT', 'Passport'],
  ['X-POWER', 'Power'],
  ['X-EDUCATION', 'Education'],
  ['X-BIRTHPLACE', 'Birthplace'],
  ['X-EMERGENCY-CONTACT', 'Emergency Contact'],
  ['X-RELATIONSHIP', 'Relationship'],
  ['X-WECHAT', 'WeChat'],
  ['X-XCOM', 'X.com'],
  ['X-WHATSAPP', 'WhatsApp'],
  ['X-OWNED-COMPANIES', 'Owned Companies'],
]
const ALL_PRIVATE_FIELDS = [...PHONETIC_PRIVATE_FIELDS, ...DEFAULT_PRIVATE_FIELDS]

function normalizePrivateFields (fields) {
  const list = Array.isArray(fields) ? fields.map(f => ({ key: String(f?.key || '').trim().toUpperCase(), value: String(f?.value ?? '') })) : []
  const byKey = new Map()
  for (const f of list) {
    if (!f.key) continue
    if (!byKey.has(f.key)) byKey.set(f.key, f.value)
  }
  const out = ALL_PRIVATE_FIELDS.map(([key]) => ({ key, value: byKey.get(key) ?? '' }))
  for (const [key, value] of byKey.entries()) {
    if (!ALL_PRIVATE_FIELDS.some(([k]) => k === key)) out.push({ key, value })
  }
  return out
}

function privateFieldLabel (key) {
  return ALL_PRIVATE_FIELDS.find(([k]) => k === key)?.[1] || key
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

export default function DetailPanel ({ selected, graph, onClose, onFocusPerson, onSave, onSavePhoto, onCreateUid, onContactUpdated, onContactRemoved, saving, callSessionActive, onCallSessionChange, showHiddenVcfs }) {
  const [draft, setDraft] = useState(null)
  const [editing, setEditing] = useState(false)
  const [showPrivate, setShowPrivate] = useState(false)
  const [noteEditing, setNoteEditing] = useState(false)
  const [noteDraftText, setNoteDraftText] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [noteMsg, setNoteMsg] = useState(null)
  const [uidCopied, setUidCopied] = useState(false)
  const [uidShortCopied, setUidShortCopied] = useState(false)
  const [uidBusy, setUidBusy] = useState(false)
  const [uidError, setUidError] = useState('')
  const [vcardCopied, setVcardCopied] = useState(false)
  const [vcfMoveOpen, setVcfMoveOpen] = useState(false)
  const [vcfMoveBusy, setVcfMoveBusy] = useState(false)
  const [vcfMoveError, setVcfMoveError] = useState('')
  const [vcfHideBusy, setVcfHideBusy] = useState(false)
  const [vcfFolders, setVcfFolders] = useState(null)
  const [vcfMoveDir, setVcfMoveDir] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [attachments, setAttachments] = useState(null)
  const [attLoading, setAttLoading] = useState(false)
  const [attError, setAttError] = useState('')
  const [logOpen, setLogOpen] = useState(false)
  const [yamlDraft, setYamlDraft] = useState('')
  const [yamlMtime, setYamlMtime] = useState(0)
  const [yamlSaving, setYamlSaving] = useState(false)
  const [yamlError, setYamlError] = useState('')
  const [yamlWarnings, setYamlWarnings] = useState([])
  const [yamlConflict, setYamlConflict] = useState(false)
  const [callBusy, setCallBusy] = useState('')
  const [callMsg, setCallMsg] = useState(null)
  const [endBusy, setEndBusy] = useState('')
  const [pullBusy, setPullBusy] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportMsg, setExportMsg] = useState(null)
  const [catExportBusy, setCatExportBusy] = useState(false)
  const [catExportMsg, setCatExportMsg] = useState(null)
  const [recBusy, setRecBusy] = useState(false)
  const [recOwnerId, setRecOwnerId] = useState('')
  const [recError, setRecError] = useState('')
  const [recStartedAt, setRecStartedAt] = useState(0)
  const [recNow, setRecNow] = useState(0)
  const [callLogBusy, setCallLogBusy] = useState(false)
  const [callLogMsg, setCallLogMsg] = useState(null)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [sourceDraft, setSourceDraft] = useState('')
  const [sourcePath, setSourcePath] = useState('')
  const [sourceBusy, setSourceBusy] = useState(false)
  const [sourceError, setSourceError] = useState('')
  const [sourceMsg, setSourceMsg] = useState(null)
  const [activeCallKey, setActiveCallKey] = useState('')
  const [smsOpen, setSmsOpen] = useState({})
  const [smsDrafts, setSmsDrafts] = useState({})
  const [smsBusy, setSmsBusy] = useState('')
  const [smsMsg, setSmsMsg] = useState(null)
  const uidTimer = useRef(null)
  const uidShortTimer = useRef(null)
  const vcardTimer = useRef(null)
  const photoInputRef = useRef(null)
  const lastPersonRef = useRef(null)
  const pendingCallLogRef = useRef(null)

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
    if (!recOwnerId) return
    setRecNow(Date.now())
    const t = setInterval(() => setRecNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [recOwnerId])

  useEffect(() => {
    if (!callSessionActive) setActiveCallKey('')
  }, [callSessionActive])

  useEffect(() => {
    let cancelled = false
    const personId = selected?.kind === 'person' ? selected.personId : null
    const catId = selected?.kind === 'category' || selected?.kind === 'subcategory' || selected?.kind === 'subsubcategory' ? selected.id : null
    const changed = lastPersonRef.current !== (personId || catId || null)
    lastPersonRef.current = personId || catId || null
    if (personId) {
      if (!changed) return
      const c = graph.contactById.get(personId)
      setDraft(c ? { ...c, categories: [...(c.categories || [])], private_fields: normalizePrivateFields(c.private_fields) } : null)
      setEditing(false)
      setNoteEditing(false)
      setNoteMsg(null)
      setNoteDraftText(String(c?.note || '').replace(/\\n/g, '\n'))
      setLogOpen(false)
      setAttachments(null)
      loadAttachments(personId)
      fetchContact(personId).then(full => {
        if (cancelled) return
        setDraft(prev => ({ ...(prev || {}), ...full, categories: [...(full.categories || [])], private_fields: normalizePrivateFields(full.private_fields ?? prev?.private_fields) }))
        setNoteEditing(editingNow => { if (!editingNow) setNoteDraftText(String(full.note || '').replace(/\\n/g, '\n')); return editingNow })
      }).catch(() => {})
    } else if (catId) {
      if (!changed) return
      const cat = graph.categoryById.get(catId)
      setDraft(null)
      setEditing(false)
      setNoteEditing(false)
      setNoteMsg(null)
      setNoteDraftText('')
      setLogOpen(false)
      setCatExportMsg(null)
      setAttachments(null)
      if (cat?.categoryUuid) loadAttachments(cat.categoryUuid)
    } else {
      setDraft(null)
      setEditing(false)
      setNoteEditing(false)
      setNoteMsg(null)
      setNoteDraftText('')
      setAttachments(null)
      setLogOpen(false)
    }
    return () => { cancelled = true }
  }, [selected, graph])

  useEffect(() => {
    setUidCopied(false)
    setUidShortCopied(false)
    setUidError('')
    setVcardCopied(false)
    setVcfMoveOpen(false)
    setVcfMoveBusy(false)
    setVcfMoveError('')
    setPhotoError('')
    setPhotoBusy(false)
    setShowPrivate(false)
    setNoteEditing(false)
    setNoteMsg(null)
    setCallBusy('')
    setCallMsg(null)
    setEndBusy('')
    setExportBusy(false)
    setExportMsg(null)
    setCallLogBusy(false)
    setCallLogMsg(null)
    setSourceOpen(false)
    setSourceDraft('')
    setSourcePath('')
    setSourceBusy(false)
    setSourceError('')
    setSourceMsg(null)
    pendingCallLogRef.current = null
    setSmsOpen({})
    setSmsDrafts({})
    setSmsBusy('')
    setSmsMsg(null)
  }, [selected?.personId])

  useEffect(() => () => {
    if (uidTimer.current) clearTimeout(uidTimer.current)
    if (uidShortTimer.current) clearTimeout(uidShortTimer.current)
    if (vcardTimer.current) clearTimeout(vcardTimer.current)
  }, [])

  useEffect(() => {
    if (!editing) { setVcfMoveOpen(false); setVcfMoveError('') }
  }, [editing])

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
      setDraft(d => ({ ...d, ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? d?.private_fields), file_path: saved.file_path || d?.file_path || '' }))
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
    const ok = await copyToClipboard(uid)
    if (!ok) { setUidError('Copy failed'); return }
    setUidCopied(true)
    if (uidTimer.current) clearTimeout(uidTimer.current)
    uidTimer.current = setTimeout(() => setUidCopied(false), 1600)
  }

  const handleUidShortClick = async () => {
    const uid = draft?.uid
    if (!uid) return
    const ok = await copyToClipboard(uid.slice(0, 8))
    if (!ok) { setUidError('Copy failed'); return }
    setUidShortCopied(true)
    if (uidShortTimer.current) clearTimeout(uidShortTimer.current)
    uidShortTimer.current = setTimeout(() => setUidShortCopied(false), 1600)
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

  const openVcfMove = async () => {
    if (!draft?.uid || !draft?.file_path) return
    setVcfMoveError('')
    setVcfMoveBusy(true)
    try {
      const data = await fetchFolders()
      setVcfFolders(data)
      const currentDir = draft.file_path.split('/').slice(0, -1).join('/') || data?.root || ''
      setVcfMoveDir(currentDir)
      setVcfMoveOpen(true)
    } catch (e) {
      setVcfMoveError(e.message || 'Failed to load folders')
    } finally {
      setVcfMoveBusy(false)
    }
  }

  const submitVcfMove = async () => {
    if (!draft?.uid || !vcfMoveDir) return
    setVcfMoveBusy(true)
    setVcfMoveError('')
    try {
      const saved = await moveContact(draft.uid, vcfMoveDir)
      setDraft(prev => ({ ...(prev || {}), ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? prev?.private_fields), file_path: saved.file_path || prev?.file_path || '' }))
      onContactUpdated?.(saved, selected?.personId)
      setVcfMoveOpen(false)
    } catch (e) {
      setVcfMoveError(e.message || 'Move failed')
    } finally {
      setVcfMoveBusy(false)
    }
  }

  const handleToggleHideVcf = async () => {
    const id = draft?.uid || draft?.id
    if (!id || vcfHideBusy) return
    const isHidden = !!draft?.hidden
    if (!isHidden) {
      if (!window.confirm('Hide this VCF? It will be renamed to a hidden file.')) return
    }
    setVcfHideBusy(true)
    setVcfMoveError('')
    try {
      if (isHidden) {
        const updated = await unhideContactVcf(id)
        setDraft(prev => ({ ...(prev || {}), ...updated, categories: [...(updated.categories || [])], private_fields: normalizePrivateFields(updated.private_fields ?? prev?.private_fields), file_path: updated.file_path || prev?.file_path || '' }))
        onContactUpdated?.(updated, id)
      } else {
        const updated = await hideContactVcf(id)
        if (showHiddenVcfs) {
          setDraft(prev => ({ ...(prev || {}), ...updated, categories: [...(updated.categories || [])], private_fields: normalizePrivateFields(updated.private_fields ?? prev?.private_fields), file_path: updated.file_path || prev?.file_path || '' }))
          onContactUpdated?.(updated, id)
        } else {
          onContactRemoved?.(updated?.uid || id)
        }
      }
    } catch (e) {
      setVcfMoveError(e.message || (isHidden ? 'Unhide failed' : 'Hide failed'))
    } finally {
      setVcfHideBusy(false)
    }
  }

  const selectedCategory = selected?.kind === 'category' || selected?.kind === 'subcategory' || selected?.kind === 'subsubcategory'
    ? graph.categoryById.get(selected.id)
    : null
  const attachmentOwnerId = draft?.uid || selectedCategory?.categoryUuid || null

  const openLog = async () => {
    if (!attachmentOwnerId) return
    setYamlError('')
    setYamlWarnings([])
    setYamlConflict(false)
    try {
      const y = await fetchLogYaml(attachmentOwnerId)
      setYamlDraft(y.content || '')
      setYamlMtime(y.mtime || 0)
      setLogOpen(true)
    } catch (e) {
      setYamlError(e.message || 'Failed to load log.yaml')
    }
  }

  const saveYamlHandler = async (force = false) => {
    if (!attachmentOwnerId) return
    if (yamlConflict && !force) return
    setYamlSaving(true)
    setYamlError('')
    try {
      const res = await saveLogYaml(attachmentOwnerId, yamlDraft, force ? null : yamlMtime)
      setYamlWarnings(res.warnings || [])
      setYamlConflict(false)
      const y = await fetchLogYaml(attachmentOwnerId)
      setYamlMtime(y.mtime || 0)
      await loadAttachments(attachmentOwnerId)
      setLogOpen(false)
    } catch (e) {
      const payload = e.payload || {}
      if (e.status === 409) {
        setYamlConflict(true)
        setYamlError('log.yaml changed on disk — choose Reload or Overwrite')
      } else {
        setYamlError(`${payload.path ? payload.path + ': ' : ''}${payload.error || e.message || 'Failed to save'}`)
      }
    } finally {
      setYamlSaving(false)
    }
  }

  const reloadYaml = async () => {
    if (!attachmentOwnerId) return
    try {
      const y = await fetchLogYaml(attachmentOwnerId)
      setYamlDraft(y.content || '')
      setYamlMtime(y.mtime || 0)
      setYamlConflict(false)
      setYamlError('')
    } catch (e) {
      setYamlError(e.message || 'Failed to reload')
    }
  }

  useEffect(() => {
    if (!logOpen) return
    const onKey = (e) => {
      if (e.key === 'Escape') { setLogOpen(false); setYamlError(''); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (yamlSaving) return
        saveYamlHandler()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [logOpen, yamlSaving, saveYamlHandler])

  const insertNoteTemplate = () => {
    const tpl = todayTodoTemplate()
    setNoteMsg(null)
    if (!noteEditing) {
      const base = String(draft?.note || '').replace(/\\n/g, '\n')
      const next = base && !base.endsWith('\n') ? base + '\n' + tpl : (base || '') + tpl
      setNoteDraftText(next)
      setNoteEditing(true)
      return
    }
    setNoteDraftText(prev => {
      const base = String(prev || '')
      return base && !base.endsWith('\n') ? base + '\n' + tpl : base + tpl
    })
  }

  const saveViewNote = async () => {
    if (!draft) return
    const { keepNote, moveToLog } = splitTodoNote(noteDraftText)
    if (moveToLog !== '' && !(draft.has_uid && draft.uid)) {
      setNoteMsg({ ok: false, text: 'Create a UID before moving lines to log.' })
      return
    }
    setNoteBusy(true)
    setNoteMsg(null)
    try {
      if (moveToLog !== '' && draft.uid) {
        const entries = moveToLog.split('\n').filter(l => l.trim()).map(line => {
          const { time, task } = parseMovedLogLine(line)
          return { time: time || undefined, task: task || line.trim(), kind: 'note' }
        })
        await appendReviews(draft.uid, entries)
      }
      const nextDraft = { ...draft, note: keepNote }
      if (onSave) {
        const saved = await onSave(nextDraft, selected?.personId)
        if (saved) {
          setDraft(prev => ({ ...(prev || {}), ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? prev?.private_fields), file_path: saved.file_path || prev?.file_path || '' }))
        } else {
          setDraft(nextDraft)
        }
      } else {
        setDraft(nextDraft)
      }
      setNoteDraftText(String(keepNote).replace(/\\n/g, '\n'))
      setNoteEditing(false)
      if (draft.uid) await loadAttachments(draft.uid)
      setNoteMsg({ ok: true, text: moveToLog !== '' ? 'Saved. Moved lines to log.' : 'Saved.' })
    } catch (e) {
      setNoteMsg({ ok: false, text: e.message || 'Failed to save note' })
    } finally {
      setNoteBusy(false)
    }
  }

  const importCallLogHandler = async () => {
    if (!draft?.uid || callLogBusy) return
    setCallLogBusy(true)
    setCallLogMsg(null)
    try {
      const res = await importCallLog(draft.uid)
      if (res?.ok) {
        await loadAttachments(draft.uid)
        setCallLogMsg({ ok: true, text: res.message || `Imported ${res.imported || 0} review(s)` })
      } else {
        setCallLogMsg({ ok: false, text: res?.error || 'Call log import failed' })
      }
    } catch (e) {
      setCallLogMsg({ ok: false, text: e.message || 'Call log import failed' })
    } finally {
      setCallLogBusy(false)
    }
  }

  const openFolderHandler = async () => {
    if (!attachmentOwnerId) return
    setAttError('')
    try {
      await openAttachmentFolder(attachmentOwnerId)
      await loadAttachments(attachmentOwnerId)
    } catch (e) {
      setAttError(e.message || 'Failed to open folder')
    }
  }

  const handleCallPhone = async (key, phone) => {
    if (!phone || callBusy || callSessionActive) return
    setCallBusy(key)
    setCallMsg(null)
    setActiveCallKey(key)
    onCallSessionChange?.(true)
    try {
      const contactId = draft?.uid || draft?.id || selected?.personId
      const res = await smartCall(phone, contactId)
      if (!res?.ok) {
        setCallMsg({ key, ok: false, text: res?.error || 'Call failed' })
        setActiveCallKey('')
        pendingCallLogRef.current = null
        onCallSessionChange?.(false)
        return
      }
      const uid = draft?.uid
      if (uid) pendingCallLogRef.current = { uid, note: 'regular status update' }
      let text = res.action === 'answer' ? 'Answered incoming' : res.action === 'offhook' ? 'Call in progress' : 'Dialing'
      if (res.incomingNumber) text += ` · ${res.incomingNumber}`
      setCallMsg({ key, ok: true, text })
    } catch (e) {
      setCallMsg({ key, ok: false, text: e.message || 'Call failed' })
      setActiveCallKey('')
      onCallSessionChange?.(false)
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
      let text = res?.ok ? 'Ended' : (res?.error || 'End call failed')
      let ok = !!res?.ok
      const pending = pendingCallLogRef.current
      pendingCallLogRef.current = null
      if (res?.ok && pending?.uid) {
        try {
          const note = String(pending.note || '').trim() || 'regular status update'
          const now = new Date()
          const pad = n => String(n).padStart(2, '0')
          const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
          const line = `- ${ts} ${note}`
          try {
            const { time, task } = parseMovedLogLine(line)
            await appendReviews(pending.uid, [{ time: time || undefined, task: task || line.replace(/^-\s*/, ''), kind: 'note' }])
          } catch (e2) {
            text += ` · Log yaml failed: ${e2.message || 'unknown'}`
          }
          if (draft?.uid === pending.uid) await loadAttachments(pending.uid)
          text += ' · Logged'
        } catch (e) {
          text += ` · Log failed: ${e.message || 'unknown'}`
        }
      }
      setCallMsg({ key, ok, text })
    } catch (e) {
      setCallMsg({ key, ok: false, text: e.message || 'End call failed' })
    } finally {
      setEndBusy('')
      setActiveCallKey('')
      onCallSessionChange?.(false)
    }
  }

  const handlePullScreenRecording = async (key) => {
    const contactId = draft?.uid || draft?.id
    if (!contactId || pullBusy) return
    setPullBusy(key)
    setCallMsg(null)
    try {
      const res = await pullScreenRecording(contactId)
      if (res?.ok) {
        setCallMsg({ key, ok: true, text: `Pulled ${res.name || 'recording'}` })
        if (draft?.uid) await loadAttachments(draft.uid)
      } else {
        setCallMsg({ key, ok: false, text: res?.error || 'Pull failed' })
      }
    } catch (e) {
      setCallMsg({ key, ok: false, text: e.message || 'Pull failed' })
    } finally {
      setPullBusy('')
    }
  }

  const handleExportAndroid = async () => {
    const contactId = draft?.uid || draft?.id
    if (!contactId || exportBusy) return
    setExportBusy(true)
    setExportMsg(null)
    try {
      const res = await exportContactAndroid(contactId)
      if (res?.ok) {
        const msg = res.import_started
          ? `Pushed ${res.name} and opened import`
          : `Pushed ${res.name} to ${res.remote_path || '/sdcard/Download/'}${res.import_message ? ` (import not auto-started: ${res.import_message})` : ''}`
        setExportMsg({ ok: true, text: msg })
      } else {
        setExportMsg({ ok: false, text: res?.error || 'Export failed' })
      }
    } catch (e) {
      setExportMsg({ ok: false, text: e.message || 'Export failed' })
    } finally {
      setExportBusy(false)
    }
  }

  const handleToggleRecording = async (ownerId) => {
    if (!ownerId || recBusy) return
    setRecBusy(true)
    setRecError('')
    try {
      if (recOwnerId === ownerId) {
        const res = await stopRecording(ownerId)
        setRecOwnerId('')
        setRecStartedAt(0)
        await loadAttachments(ownerId)
        if (res?.warning) setRecError(res.warning)
      } else if (recOwnerId) {
        throw new Error('Recording already in progress for another contact')
      } else {
        await startRecording(ownerId)
        setRecOwnerId(ownerId)
        setRecStartedAt(Date.now())
        setRecNow(Date.now())
      }
    } catch (e) {
      setRecError(e.message || 'Recording failed')
    } finally {
      setRecBusy(false)
    }
  }

  const handleCategoryExport = async () => {
    const categoryId = selected?.id
    if (!categoryId || catExportBusy) return
    setCatExportBusy(true)
    setCatExportMsg(null)
    try {
      const res = await exportCategoryAndroid(categoryId)
      if (res?.ok) {
        const n = res.count || 0
        const label = `${n} contact${n === 1 ? '' : 's'}`
        const msg = res.import_started
          ? `Pushed ${label} as ${res.name} and opened import`
          : `Pushed ${label} to ${res.remote_path || '/sdcard/Download/'}${res.import_message ? ` (import not auto-started: ${res.import_message})` : ''}`
        setCatExportMsg({ ok: true, text: msg })
      } else {
        setCatExportMsg({ ok: false, text: res?.error || 'Push failed' })
      }
    } catch (e) {
      setCatExportMsg({ ok: false, text: e.message || 'Push failed' })
    } finally {
      setCatExportBusy(false)
    }
  }

  const openSourceEditor = async () => {
    const contactId = draft?.uid || draft?.id
    if (!contactId) return
    setSourceError('')
    setSourceMsg(null)
    try {
      const res = await fetchContactSource(contactId)
      setSourceDraft(res.source || '')
      setSourcePath(res.file_path || '')
      setSourceOpen(true)
    } catch (e) {
      setSourceError(e.message || 'Failed to load VCF source')
    }
  }

  const saveSourceEditor = async () => {
    const contactId = draft?.uid || draft?.id
    if (!contactId || sourceBusy) return
    setSourceBusy(true)
    setSourceError('')
    try {
      const updated = await saveContactSource(contactId, sourceDraft)
      setDraft(prev => ({ ...(prev || {}), ...updated, categories: [...(updated.categories || [])], private_fields: normalizePrivateFields(updated.private_fields ?? prev?.private_fields), file_path: updated.file_path || prev?.file_path || '' }))
      if (onContactUpdated) onContactUpdated(updated, contactId)
      setSourceOpen(false)
      setSourceMsg({ ok: true, text: 'VCF source saved.' })
    } catch (e) {
      setSourceError(e.message || 'Failed to save VCF source')
    } finally {
      setSourceBusy(false)
    }
  }

  useEffect(() => {
    if (!sourceOpen) return
    const onKey = (e) => {
      if (e.key === 'Escape' && !sourceBusy) { setSourceOpen(false); setSourceError(''); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!sourceBusy) saveSourceEditor()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sourceOpen, sourceBusy, sourceDraft, draft])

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
      setDraft(d => ({ ...d, ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? d?.private_fields), file_path: saved.file_path || d?.file_path || '' }))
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

  const attachmentOwnerLabel = selectedCategory
    ? (selectedCategory.fullPath || selectedCategory.fullName || selectedCategory.name || selectedCategory.categoryUuid)
    : ([draft?.first_name, draft?.last_name].filter(Boolean).join(' ') || draft?.name || draft?.uid || '')
  const attachmentsBlock = (
    <div className="kv attachments">
      <h4>Attachments</h4>
      {!attachmentOwnerId ? (
        <div className="hint">Create a UID to enable attachments.</div>
      ) : (
        <>
          <div className="btn-row" style={{ marginBottom: 8 }}>
            {!selectedCategory && (
              <button className="btn sm" onClick={importCallLogHandler} disabled={!draft?.uid || callLogBusy} title="Import matching Android call logs (last 7 days)">
                {callLogBusy ? 'Importing…' : 'Call log'}
              </button>
            )}
            <button className="btn sm" onClick={openLog}>Edit log</button>
            <button className="btn sm" onClick={openFolderHandler}>Open folder</button>
            <button className="btn sm" onClick={() => loadAttachments(attachmentOwnerId)} disabled={attLoading}>{attLoading ? '…' : 'Refresh'}</button>
          </div>
          {attachments?.log_yaml?.exists && (
            <div className="note-preview" title="log.yaml preview" style={{ whiteSpace: 'pre-wrap' }}>{attachments.log_yaml.preview || '(empty log.yaml)'}</div>
          )}
          {callLogMsg && <div className={`call-msg ${callLogMsg.ok ? 'ok' : 'err'}`} style={{ marginBottom: 6 }}>{callLogMsg.text}</div>}
          {attError && <div className="photo-error">{attError}</div>}
          {logOpen && (
            <div className="log-modal-overlay" onClick={() => { if (!yamlSaving) { setLogOpen(false); setYamlError('') } }}>
              <div className="log-modal" onClick={e => e.stopPropagation()}>
                <div className="log-modal-header">
                  <div>
                    <h4 style={{ margin: 0 }}>Edit log.yaml</h4>
                    <div className="hint" style={{ marginTop: 4 }}>{attachmentOwnerLabel}</div>
                  </div>
                  <button className="btn sm" onClick={() => { if (!yamlSaving) { setLogOpen(false); setYamlError('') } }}>Close</button>
                </div>
                <div className="log-modal-body">
                  <textarea
                    className="edit-input log-modal-textarea"
                    value={yamlDraft}
                    onChange={e => setYamlDraft(e.target.value)}
                    placeholder={'version: 1\nreviews:\nproperties: []\n'}
                    spellCheck={false}
                  />
                  {yamlWarnings.length > 0 && (
                    <div className="hint" style={{ marginTop: 6 }}>{yamlWarnings.join('; ')}</div>
                  )}
                  {yamlError && (
                    <div className="photo-error" style={{ marginTop: 6 }}>{yamlError}</div>
                  )}
                  {yamlConflict && (
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      <button className="btn sm" onClick={reloadYaml} disabled={yamlSaving}>Reload</button>
                      <button className="btn sm" onClick={() => saveYamlHandler(true)} disabled={yamlSaving}>Overwrite</button>
                    </div>
                  )}
                </div>
                <div className="log-modal-actions">
                  <button className="btn sm" onClick={() => { if (!yamlSaving) { setLogOpen(false); setYamlError('') } }} disabled={yamlSaving || yamlConflict}>Cancel</button>
                  <button className="btn sm primary" onClick={() => saveYamlHandler(false)} disabled={yamlSaving || yamlConflict}>{yamlSaving ? 'Saving…' : 'Save'}</button>
                </div>
              </div>
            </div>
          )}
          {attachments?.files?.length > 0 ? (
            <div className="att-list">
              {attachments.files.map(f => (
                <a
                  key={f.name}
                  className="att-file"
                  href={attachmentUrl(attachmentOwnerId, f.name)}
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

  if (!selected) return null

  if (selected.kind === 'category' || selected.kind === 'subcategory' || selected.kind === 'subsubcategory') {
    const cat = selectedCategory
    if (!cat) return null
    const kindLabel = selected.kind === 'subcategory' ? 'subcategory' : selected.kind === 'subsubcategory' ? 'subsubcategory' : 'category'
    const catPath = cat.fullPath || cat.fullName || cat.name
    return (
      <aside className="detail">
        <header>
          <span className="kind">{kindLabel}</span>
          <button className="close" onClick={onClose} title="Close">✕</button>
        </header>
        <div className="person-head">
          <div className="avatar letter" style={{ width: 48, height: 48, fontSize: 18, background: cat.color, color: '#0b1d17' }}>#</div>
          <div>
            <h3>{catPath}</h3>
            <div className="sub">{cat.members.length} contact{cat.members.length === 1 ? '' : 's'}</div>
          </div>
        </div>
        <div className="uid-row">
          <button
            className="btn sm"
            onClick={handleCategoryExport}
            disabled={catExportBusy || cat.members.length === 0}
            title="Bundle this category's visible vCards, push them to /sdcard/Download/, and open Contacts import"
          >
            {catExportBusy ? 'Pushing…' : 'Push'}
          </button>
          {(() => {
            const ownerId = selectedCategory?.categoryUuid || ''
            const active = recOwnerId === ownerId
            const secs = active && recStartedAt ? Math.max(0, Math.floor((recNow - recStartedAt) / 1000)) : 0
            const mm = String(Math.floor(secs / 60)).padStart(2, '0')
            const ss = String(secs % 60).padStart(2, '0')
            return (
              <button
                className={'btn sm' + (active ? ' rec-active' : '')}
                onClick={() => handleToggleRecording(ownerId)}
                disabled={recBusy || !ownerId || (!!recOwnerId && !active)}
                title={active ? 'Stop and save recording (mic + speaker, 2 tracks)' : (ownerId ? 'Record microphone + speaker (2 tracks, m4a)' : 'Category UUID required for recording')}
              >
                {recBusy && (active || (!recOwnerId && !active)) ? '…' : active ? `● Stop ${mm}:${ss}` : 'Rec'}
              </button>
            )
          })()}
        </div>
        {recError && selectedCategory?.categoryUuid && (
          <div className="hint" style={{ color: '#b42318', margin: '0 12px 10px' }}>{recError}</div>
        )}
        {catExportMsg && (
          <div className={`hint ${catExportMsg.ok ? '' : 'error'}`} style={{ margin: '0 12px 10px', whiteSpace: 'pre-wrap' }}>
            {catExportMsg.text}
          </div>
        )}
        {attachmentsBlock}
        <div className="kv">
          <h4>Contacts</h4>
          {(cat.members || []).map(member => {
            const rawId = typeof member === 'string' ? member : (member?.uid || member?.id || '')
            const byId = graph?.contactById
            const fromMap = rawId && byId
              ? (typeof byId.get === 'function' ? byId.get(rawId) : byId[rawId])
              : null
            const obj = typeof member === 'object' && member ? member : null
            const base = fromMap || obj || { uid: rawId, id: rawId, name: rawId || '?' }
            const m = { ...base, photo: base.photo || base.photo_url || obj?.photo || obj?.photo_url || fromMap?.photo || fromMap?.photo_url || '' }
            return (
              <button className="member-btn" key={rawId || m.uid || m.id} onClick={() => onFocusPerson(m)}>
                <Avatar contact={m} size={26} />
                <span>
                  {m.name || m.fn || rawId}
                  <div className="sub">{m.title || (m.emails && m.emails[0]?.value) || m.org || ''}</div>
                </span>
              </button>
            )
          })}
        </div>
      </aside>
    )
  }

  if (selected.kind !== 'person' || !draft) return null

  const vcardQr = contactToVcardQr(draft)
  const update = (field, value) => setDraft(d => ({ ...d, [field]: value }))

  const handleSave = async () => {
    if (!onSave || !draft) return
    try {
      const { keepNote, moveToLog } = splitTodoNote(draft.note || '')
      if (moveToLog !== '' && !(draft.has_uid && draft.uid)) {
        const msg = 'Create a UID before moving lines to log.'
        setNoteMsg({ ok: false, text: msg })
        setAttError(msg)
        return
      }
      if (moveToLog !== '' && draft.uid) {
        const entries = moveToLog.split('\n').filter(l => l.trim()).map(line => {
          const { time, task } = parseMovedLogLine(line)
          return { time: time || undefined, task: task || line.trim(), kind: 'note' }
        })
        await appendReviews(draft.uid, entries)
        await loadAttachments(draft.uid)
      }
      const nextDraft = { ...draft, note: keepNote }
      const saved = await onSave(nextDraft, selected?.personId)
      if (saved) setDraft(prev => ({ ...(prev || {}), ...saved, categories: [...(saved.categories || [])], private_fields: normalizePrivateFields(saved.private_fields ?? prev?.private_fields), file_path: saved.file_path || prev?.file_path || '' }))
      setNoteDraftText(String(keepNote).replace(/\\n/g, '\n'))
      setEditing(false)
    } catch {
      // App surfaces the error
    }
  }

  return (
    <aside className="detail">
      <header>
        <span className="kind">person{draft.hidden ? ' · hidden' : ''}</span>
        <button className="close" onClick={onClose} title="Close">✕</button>
      </header>

      <div className="person-head">
        <div className="avatar-stack">
          {!editing ? (
            <button type="button" onClick={() => setEditing(true)} title="Click to edit" style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer', lineHeight: 0 }}>
              <Avatar contact={draft} size={48} />
            </button>
          ) : (
            <Avatar contact={draft} size={48} />
          )}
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
        {!editing && draft.has_uid && draft.uid && (
          <button
            className={'uid-box' + (uidCopied ? ' copied' : '')}
            onClick={handleUidClick}
            title={`${draft.uid}\nClick to copy full UID`}
          >
            <span className="uid-text">{draft.uid.slice(0, 8)}</span>
            <span className="uid-icon">{uidCopied ? '✓' : '⧉'}</span>
          </button>
        )}
        {!editing && !(draft.has_uid && draft.uid) && (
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
        {draft.file_path && !editing && (
          <button
            className={'uid-box vcard-box' + (vcardCopied ? ' copied' : '')}
            onClick={handleVcardClick}
            title={`${draft.file_path}\nClick to copy VCF path`}
          >
            <span className="vcard-path">vcf</span>
            <span className="uid-icon">{vcardCopied ? '✓' : '⧉'}</span>
          </button>
        )}
        {!editing && (draft?.uid || draft?.id) && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button className="btn sm" onClick={openSourceEditor} title="Edit raw VCF source">
              Edit
            </button>
            <button className="btn sm" onClick={handleExportAndroid} disabled={exportBusy || !(draft?.uid || draft?.id)} title="Convert to vCard 3.0, push to /sdcard/Download/, and open Contacts import">
              {exportBusy ? 'Exporting…' : 'Push'}
            </button>
            {(() => {
              const ownerId = draft?.uid || draft?.id || ''
              const active = recOwnerId === ownerId
              const secs = active && recStartedAt ? Math.max(0, Math.floor((recNow - recStartedAt) / 1000)) : 0
              const mm = String(Math.floor(secs / 60)).padStart(2, '0')
              const ss = String(secs % 60).padStart(2, '0')
              return (
                <button
                  className={'btn sm' + (active ? ' rec-active' : '')}
                  onClick={() => handleToggleRecording(ownerId)}
                  disabled={recBusy || !ownerId || (!!recOwnerId && !active)}
                  title={active ? 'Stop and save recording (mic + speaker, 2 tracks)' : 'Record microphone + speaker (2 tracks, m4a)'}
                >
                  {recBusy && (active || (!recOwnerId && !active)) ? '…' : active ? `● Stop ${mm}:${ss}` : 'Rec'}
                </button>
              )
            })()}
          </div>
        )}
        {recError && !editing && (draft?.uid || draft?.id) && (
          <div className="hint" style={{ color: '#b42318', marginTop: 6 }}>{recError}</div>
        )}
        {draft.file_path && editing && (
          <button
            className="uid-box vcard-box"
            onClick={openVcfMove}
            disabled={vcfMoveBusy}
            title={`${draft.file_path}\nClick to move VCF to another folder`}
          >
            <span className="vcard-path">{vcfMoveBusy ? '…' : 'Move vcf'}</span>
            <span className="uid-icon">↗</span>
          </button>
        )}
        {editing && (
          <>
            {draft.file_path && (
              <button className="btn sm danger" onClick={handleToggleHideVcf} disabled={vcfHideBusy || saving} title={draft.hidden ? 'Unhide VCF and return it to graph' : 'Rename VCF to hidden file'}>
                {vcfHideBusy ? (draft.hidden ? 'Unhiding…' : 'Hiding…') : (draft.hidden ? 'Unhide VCF' : 'Hide VCF')}
              </button>
            )}
            <button className="btn sm" onClick={() => {
              const c = graph.contactById.get(selected.personId)
              setDraft(prev => {
                const base = c ? { ...c, categories: [...(c.categories || [])], private_fields: normalizePrivateFields(c.private_fields) } : null
                if (base && prev?.file_path && !base.file_path) base.file_path = prev.file_path
                return base
              })
              setEditing(false)
              if (selected?.personId) fetchContact(selected.personId).then(full => setDraft(prev => prev ? ({ ...prev, ...full, categories: [...(full.categories || [])], private_fields: normalizePrivateFields(full.private_fields ?? prev.private_fields), file_path: full.file_path || prev.file_path || '' }) : prev)).catch(() => {})
            }}>Cancel</button>
            <button className="btn sm primary" onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </>
        )}

      </div>
      {!editing && (uidCopied || uidShortCopied) && <div className="uid-note" style={{ margin: '-4px 0 10px 12px' }}>Copied</div>}
      {!editing && uidError && <div className="uid-note error" style={{ margin: '-4px 0 10px 12px' }}>{uidError}</div>}
      {exportMsg && (
        <div className={`hint ${exportMsg.ok ? '' : 'error'}`} style={{ margin: '0 12px 10px', whiteSpace: 'pre-wrap' }}>
          {exportMsg.text}
        </div>
      )}
      {sourceMsg && (
        <div className={`hint ${sourceMsg.ok ? '' : 'error'}`} style={{ margin: '0 12px 10px', whiteSpace: 'pre-wrap' }}>
          {sourceMsg.text}
        </div>
      )}
      {!sourceOpen && sourceError && (
        <div className="photo-error" style={{ margin: '0 12px 10px' }}>{sourceError}</div>
      )}
      {sourceOpen && (
        <div className="log-modal-overlay" onClick={() => { if (!sourceBusy) { setSourceOpen(false); setSourceError('') } }}>
          <div className="log-modal" onClick={e => e.stopPropagation()}>
            <div className="log-modal-header">
              <div>
                <h4 style={{ margin: 0 }}>Edit VCF source</h4>
                <div className="hint" style={{ marginTop: 4, wordBreak: 'break-all' }}>{sourcePath || (draft?.file_path || '')}</div>
              </div>
              <button className="btn sm" onClick={() => { if (!sourceBusy) { setSourceOpen(false); setSourceError('') } }}>Close</button>
            </div>
            <div className="log-modal-body">
              <textarea
                className="edit-input log-modal-textarea"
                value={sourceDraft}
                onChange={e => setSourceDraft(e.target.value)}
                placeholder="VCF source…"
                spellCheck={false}
              />
            </div>
            {sourceError && <div className="photo-error" style={{ margin: '0 16px 12px' }}>{sourceError}</div>}
            <div className="log-modal-actions">
              <button className="btn sm primary" onClick={saveSourceEditor} disabled={sourceBusy}>{sourceBusy ? 'Saving…' : 'Save VCF'}</button>
              <button className="btn sm" onClick={() => { if (!sourceBusy) { setSourceOpen(false); setSourceError('') } }} disabled={sourceBusy}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {editing && vcfMoveOpen && (
        <div className="kv" style={{ marginBottom: 12 }}>
          <h4>Move VCF</h4>
          <div className="hint" style={{ marginBottom: 6, wordBreak: 'break-all' }}>{draft.file_path}</div>
          <select className="edit-input" value={vcfMoveDir} onChange={e => setVcfMoveDir(e.target.value)}>
            {(() => {
              const start = vcfFolders?.start || ''
              const attRoot = start ? `${start.replace(/\/+$/, '')}/attachments` : ''
              const entries = (vcfFolders?.entries || []).filter(e => !attRoot || (e.path !== attRoot && !e.path.startsWith(attRoot + '/')))
              return entries.map(e => (
                <option key={e.path} value={e.path}>
                  {e.kind === 'root' ? e.path : `${'\u00a0'.repeat((e.depth || 0) * 2)}${e.label}`}
                </option>
              ))
            })()}
          </select>
          {vcfMoveError && <div className="photo-error" style={{ marginTop: 6 }}>{vcfMoveError}</div>}
          <div className="btn-row" style={{ marginTop: 8 }}>
            <button className="btn sm primary" onClick={submitVcfMove} disabled={vcfMoveBusy || !vcfMoveDir}>{vcfMoveBusy ? 'Moving…' : 'Move'}</button>
            <button className="btn sm" onClick={() => { setVcfMoveOpen(false); setVcfMoveError('') }} disabled={vcfMoveBusy}>Cancel</button>
          </div>
        </div>
      )}

      {photoError && <div className="photo-error">{photoError}</div>}

      {editing && (
        <div className="edit-form">
          <div className="edit-row edit-row-3">
            <div className="edit-field">
              <label>Last name</label>
              <input className="edit-input" value={draft.last_name || ''} onChange={e => update('last_name', e.target.value)} />
            </div>
            <div className="edit-field">
              <label>First name</label>
              <input className="edit-input" value={draft.first_name || ''} onChange={e => update('first_name', e.target.value)} />
            </div>
            <div className="edit-field">
              <label>Nickname</label>
              <input className="edit-input" value={draft.nickname || ''} onChange={e => update('nickname', e.target.value)} />
            </div>
          </div>

          <div className="edit-row edit-row-2">
            {PHONETIC_PRIVATE_FIELDS.map(([key, label]) => {
              const list = normalizePrivateFields(draft.private_fields)
              const field = list.find(f => f.key === key) || { key, value: '' }
              return (
                <div className="edit-field" key={key}>
                  <label>{label}</label>
                  <input
                    className="edit-input"
                    value={field.value}
                    onChange={e => {
                      const value = e.target.value
                      setDraft(d => {
                        const next = normalizePrivateFields(d.private_fields)
                        const idx = next.findIndex(x => x.key === key)
                        if (idx >= 0) next[idx] = { ...next[idx], value }
                        return { ...d, private_fields: next }
                      })
                    }}
                  />
                </div>
              )
            })}
          </div>

          <div className="edit-row edit-row-2">
            <div className="edit-field">
              <label>Phone</label>
              <input className="edit-input" value={(draft.phones && draft.phones[0]?.value) || ''} onChange={e => {
                const v = e.target.value
                setDraft(d => ({ ...d, phones: v ? [{ type: 'cell', value: v }] : [] }))
              }} />
            </div>
            <div className="edit-field">
              <label>Email</label>
              <input className="edit-input" value={(draft.emails && draft.emails[0]?.value) || ''} onChange={e => {
                const v = e.target.value
                setDraft(d => ({ ...d, emails: v ? [{ type: 'home', value: v }] : [] }))
              }} />
            </div>
          </div>

          <div className="edit-row edit-row-2">
            <div className="edit-field">
              <label>Birthday</label>
              <input className="edit-input" placeholder="YYYY-MM-DD, --MM-DD, or text=..." value={draft.bday || ''} onChange={e => update('bday', e.target.value)} />
            </div>
            <div className="edit-field">
              <label>Anniversary</label>
              <input className="edit-input" placeholder="YYYY-MM-DD, --MM-DD, or text=..." value={draft.anniversary || ''} onChange={e => update('anniversary', e.target.value)} />
            </div>
          </div>

          <label>Categories</label>
          <CategoryPicker
            categories={graph.categories || []}
            value={draft.categories || []}
            onChange={cats => setDraft(d => ({ ...d, categories: cats }))}
          />

          <label>Note</label>
          <textarea className="edit-input" rows={3} value={String(draft.note || '').replace(/\\n/g, '\n')} onChange={e => update('note', e.target.value)} />

          <label>Address</label>
          <input className="edit-input" value={(draft.addresses && draft.addresses[0]?.value) || ''} onChange={e => {
            const v = e.target.value
            setDraft(d => ({ ...d, addresses: v ? [{ type: 'home', value: v }] : [] }))
          }} />

          <label>Organization</label>
          <input className="edit-input" value={draft.org || ''} onChange={e => update('org', e.target.value)} />
          <label>Title</label>
          <input className="edit-input" value={draft.title || ''} onChange={e => update('title', e.target.value)} />
          <label>Role</label>
          <input className="edit-input" value={draft.role || ''} onChange={e => update('role', e.target.value)} />

          <label>Private fields</label>
          {normalizePrivateFields(draft.private_fields)
            .filter(f => !PHONETIC_PRIVATE_FIELDS.some(([k]) => k === f.key) && f.key !== 'X-OWNED-COMPANIES')
            .map(f => (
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

          <label>Owned Companies</label>
          <input
            className="edit-input"
            placeholder="Acme Inc; Beta LLC"
            value={normalizePrivateFields(draft.private_fields).find(f => f.key === 'X-OWNED-COMPANIES')?.value || ''}
            onChange={e => {
              const value = e.target.value
              setDraft(d => {
                const list = normalizePrivateFields(d.private_fields)
                const idx = list.findIndex(x => x.key === 'X-OWNED-COMPANIES')
                if (idx >= 0) list[idx] = { ...list[idx], value }
                else list.push({ key: 'X-OWNED-COMPANIES', value })
                return { ...d, private_fields: list }
              })
            }}
          />

          <label>URL</label>
          <input className="edit-input" value={draft.url || ''} onChange={e => update('url', e.target.value)} />

          {attachmentsBlock}
        </div>
      )}

      {!editing && (
        <div>
          {draft.nickname && <div className="kv"><div className="line"><span className="tagtype">Nickname</span><span>{draft.nickname}</span></div></div>}
          {draft.phones?.length > 0 && (
            <div className="kv">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <h4 style={{ margin: 0 }}>Phone</h4>
                <button
                  type="button"
                  className="btn sm call-btn"
                  onClick={() => handlePullScreenRecording('phone')}
                  disabled={pullBusy === 'phone' || !(draft?.uid)}
                  title="Pull latest screen recording from Android"
                  aria-label="Pull latest screen recording"
                >{pullBusy === 'phone' ? '…' : '📥'}</button>
                {callMsg?.key === 'phone' && <span className={`call-msg ${callMsg.ok ? 'ok' : 'err'}`}>{callMsg.text}</span>}
              </div>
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
                            disabled={callBusy === k || callSessionActive}
                            title={`Call/check ${p.value} via adb`}
                            aria-label={`Call ${p.value}`}
                          >{callBusy === k ? '…' : '📞'}</button>
                          <button
                            type="button"
                            className="btn sm call-btn"
                            onClick={() => handleEndCall(k)}
                            disabled={endBusy === k || !callSessionActive}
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
            const owned = (draft.private_fields || []).find(f => String(f.key || '').toUpperCase() === 'X-OWNED-COMPANIES')
            const val = String(owned?.value || '').trim()
            if (!val) return null
            return <div className="kv"><div className="line"><span className="tagtype">Owned Companies</span><span>{val}</span></div></div>
          })()}
          {(() => {
            const vals = (draft.private_fields || []).filter(f => String(f.value || '').trim() && String(f.key || '').toUpperCase() !== 'X-OWNED-COMPANIES')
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
          <div className="kv">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <h4 style={{ margin: 0 }}>Note</h4>
              {!noteEditing && (
                <button className="btn sm" onClick={() => { setNoteDraftText(String(draft.note || '').replace(/\\n/g, '\n')); setNoteMsg(null); setNoteEditing(true) }}>Edit</button>
              )}
              <button className="btn sm" onClick={insertNoteTemplate} title="Insert today todo template">Template</button>
            </div>
            {!noteEditing ? (
              <div className="note" style={{ minHeight: 24 }}>
                {String(draft.note || '').replace(/\\n/g, '\n') || <span className="hint">No todo items. Click Edit to add.</span>}
              </div>
            ) : (
              <div className="note-editor">
                <textarea
                  className="edit-input"
                  rows={6}
                  value={noteDraftText}
                  onChange={e => setNoteDraftText(e.target.value)}
                  placeholder="- [ ] 2026-11-28 10:00 will do what"
                />
                <div className="btn-row" style={{ marginTop: 8 }}>
                  <button className="btn sm primary" onClick={saveViewNote} disabled={noteBusy}>{noteBusy ? 'Saving…' : 'Save'}</button>
                  <button className="btn sm" onClick={() => { setNoteEditing(false); setNoteDraftText(String(draft.note || '').replace(/\\n/g, '\n')); setNoteMsg(null) }}>Cancel</button>
                </div>
              </div>
            )}
            {noteMsg && <div className={`call-msg ${noteMsg.ok ? 'ok' : 'err'}`} style={{ marginTop: 6 }}>{noteMsg.text}</div>}
          </div>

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
