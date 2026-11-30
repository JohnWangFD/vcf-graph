function esc (v) {
  return String(v ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function line (key, value) {
  const v = String(value ?? '').trim()
  if (!v) return ''
  return `${key}:${v}\n`
}

function folded (key, raw) {
  const v = String(raw ?? '').trim()
  if (!v) return ''
  return `${key}:${esc(v)}\n`
}

export function contactToVcardQr (c) {
  if (!c) return ''
  const out = []
  out.push('BEGIN:VCARD\n')
  out.push('VERSION:3.0\n')
  if (c.uid) out.push(folded('UID', c.uid))
  out.push(folded('FN', c.name || c.uid || 'Unnamed'))
  if (c.n) out.push(line('N', c.n))
  if (c.nickname) out.push(folded('NICKNAME', c.nickname))
  if (c.org || c.dept) {
    const org = esc(c.org || '')
    const dept = esc(c.dept || '')
    out.push(`ORG:${org}${dept ? ';' + dept : ''}\n`)
  }
  if (c.title) out.push(folded('TITLE', c.title))
  if (c.role) out.push(folded('ROLE', c.role))
  for (const e of c.emails || []) {
    if (!e?.value) continue
    const type = String(e.type || 'INTERNET').toUpperCase()
    out.push(`EMAIL;TYPE=${esc(type)}:${esc(e.value)}\n`)
  }
  for (const p of c.phones || []) {
    if (!p?.value) continue
    const type = String(p.type || 'CELL').toUpperCase()
    out.push(`TEL;TYPE=${esc(type)}:${esc(p.value)}\n`)
  }
  for (const a of c.addresses || []) {
    if (!a?.value) continue
    const type = String(a.type || 'HOME').toUpperCase()
    out.push(`ADR;TYPE=${esc(type)}:;;${esc(a.value)};;;;\n`)
  }
  if (c.bday) out.push(folded('BDAY', c.bday))
  if (c.url) out.push(folded('URL', c.url))
  if (c.note) out.push(folded('NOTE', c.note))
  if (Array.isArray(c.categories) && c.categories.length) {
    out.push(`CATEGORIES:${c.categories.map(esc).join(',')}\n`)
  }
  out.push('END:VCARD\n')
  return out.join('')
}
