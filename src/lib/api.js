const BASE = ''

export async function fetchContacts({ compact = false, offset = 0, limit, includeHidden = false } = {}) {
  const params = new URLSearchParams()
  if (compact) params.set('compact', '1')
  if (includeHidden) params.set('includeHidden', '1')
  if (offset) params.set('offset', String(offset))
  if (limit) params.set('limit', String(limit))
  const qs = params.toString()
  const r = await fetch(`${BASE}/api/contacts${qs ? `?${qs}` : ''}`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function fetchLayout() {
  const r = await fetch(`${BASE}/api/layout`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function fetchFolders() {
  const r = await fetch(`${BASE}/api/folders`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function setRoot(path) {
  const r = await fetch(`${BASE}/api/root`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path })
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function recomputeLayout ({ hiddenCategories = [], requireAllCategoriesVisible = false } = {}) {
  const r = await fetch(`${BASE}/api/layout?recompute=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hiddenCategories, requireAllCategoriesVisible })
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function reloadContacts() {
  const r = await fetch(`${BASE}/api/reload`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function fetchContact(uid) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(uid)}`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function fetchAttachments(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/attachments`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function fetchLogYaml(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/log-yaml`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function saveLogYaml(id, content, mtime) {
  const payload = { content }
  if (typeof mtime === 'number' && mtime > 0) payload.mtime = mtime
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/log-yaml`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  if (!r.ok) {
    let body = null
    try { body = await r.json() } catch { body = null }
    const err = new Error(body?.error || ('HTTP ' + r.status))
    err.status = r.status
    err.payload = body
    throw err
  }
  return r.json()
}

export async function appendReviews(id, entries) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries })
  })
  if (!r.ok) {
    let body = null
    try { body = await r.json() } catch { body = null }
    const err = new Error(body?.error || ('HTTP ' + r.status))
    err.status = r.status
    err.payload = body
    throw err
  }
  return r.json()
}

export async function openAttachmentFolder(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/attachments/open-folder`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function startRecording(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/recording/start`, { method: 'POST' })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data?.error || ('HTTP ' + r.status))
  return data
}

export async function stopRecording(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/recording/stop`, { method: 'POST' })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data?.error || ('HTTP ' + r.status))
  return data
}

export async function callPhone(phone, contactId = null) {
  const body = { phone }
  if (contactId) body.contactId = contactId
  const r = await fetch(`${BASE}/api/adb/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function smartCall(phone, contactId = null) {
  const body = { phone }
  if (contactId) body.contactId = contactId
  const r = await fetch(`${BASE}/api/adb/smart-call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function answerCall() {
  const r = await fetch(`${BASE}/api/adb/answer`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function endCall() {
  const r = await fetch(`${BASE}/api/adb/end-call`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function sendSms(phone, message) {
  const r = await fetch(`${BASE}/api/adb/sms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, message })
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function pullScreenRecording(contactId) {
  const r = await fetch(`${BASE}/api/adb/pull-screen-recording`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contactId })
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function exportContactAndroid(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/export-android`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function exportCategoryAndroid(categoryId) {
  const r = await fetch(`${BASE}/api/categories/export-android`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ categoryId })
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function importCallLog(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/call-log-import`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function fetchContactSource(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/source`)
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export async function saveContactSource(id, source) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/source`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source })
  })
  if (!r.ok) throw new Error(await r.text().catch(() => 'HTTP ' + r.status))
  return r.json()
}

export function attachmentUrl(id, name) {
  return `${BASE}/api/contacts/${encodeURIComponent(id)}/attachments/${encodeURIComponent(name)}`
}

export async function saveContact(contact, originalId = null) {
  const key = originalId || contact.uid || contact.id
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(contact)
  })
  if (!r.ok) {
    const msg = await r.text().catch(() => '')
    throw new Error(msg || 'HTTP ' + r.status)
  }
  return r.json()
}

// Creates a card; the backend assigns a UUID v4 and writes <uuid>.vcf.
export async function createContact(fields) {
  const r = await fetch(`${BASE}/api/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields)
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

// Creates a UID only when the vCard has none; the backend edits just the UID line.
export async function createUid(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/uid`, {
    method: 'POST'
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

// Replaces the photo; the backend only rewrites the PHOTO line of the vCard.
export async function savePhoto(id, photo) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/photo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ b64: photo.b64, type: photo.type })
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function deletePhoto(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/photo`, {
    method: 'DELETE'
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}

export async function moveContact(id, dir) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dir })
  })
  if (!r.ok) throw new Error(await r.text() || ('HTTP ' + r.status))
  return r.json()
}

export async function hideContactVcf(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/hide-vcf`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text() || ('HTTP ' + r.status))
  return r.json()
}

export async function unhideContactVcf(id) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(id)}/unhide-vcf`, { method: 'POST' })
  if (!r.ok) throw new Error(await r.text() || ('HTTP ' + r.status))
  return r.json()
}

export async function searchContacts(q) {
  const r = await fetch(`${BASE}/api/search?q=${encodeURIComponent(q)}`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}
