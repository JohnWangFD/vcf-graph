const BASE = ''

export async function fetchContacts({ compact = false, offset = 0, limit } = {}) {
  const params = new URLSearchParams()
  if (compact) params.set('compact', '1')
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

export async function recomputeLayout() {
  const r = await fetch(`${BASE}/api/layout?recompute=1`)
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

export async function saveContact(contact) {
  const r = await fetch(`${BASE}/api/contacts/${encodeURIComponent(contact.uid || contact.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(contact)
  })
  if (!r.ok) throw new Error('HTTP ' + r.status)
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

export async function searchContacts(q) {
  const r = await fetch(`${BASE}/api/search?q=${encodeURIComponent(q)}`)
  if (!r.ok) throw new Error('HTTP ' + r.status)
  return r.json()
}
