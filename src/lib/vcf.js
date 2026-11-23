// Minimal but practical vCard (.vcf) parser.
// Handles: multi-line unfolding, QUOTED-PRINTABLE values (UTF-8 / GBK),
// base64 photos, grouped properties (item1.TEL), vCard 2.1 / 3.0 / 4.0 basics.

export const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'qq.com', 'foxmail.com', '163.com', '126.com',
  'yeah.net', 'vip.qq.com', 'vip.163.com', 'sina.com', 'sina.cn', 'sohu.com',
  'aliyun.com', '139.com', '189.cn', 'outlook.com', 'hotmail.com', 'live.com',
  'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me',
  'protonmail.com', 'mail.ru', 'yandex.com', 'yandex.ru', 'gmx.com', 'zoho.com'
])

// vCard "folded" lines start with a space or tab and belong to the previous line.
function unfoldLines (text) {
  const out = []
  for (const line of text.split(/\r\n|\r|\n/)) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) {
      out[out.length - 1] += line.slice(1)
    } else {
      out.push(line)
    }
  }
  return out
}

function splitRespectingQuotes (s, sep) {
  const parts = []
  let cur = ''
  let quoted = false
  for (const ch of s) {
    if (ch === '"') quoted = !quoted
    if (ch === sep && !quoted) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  return parts
}

// "item1.TEL;TYPE=CELL:123" -> { name: 'TEL', params: { TYPE: ['CELL'] }, value: '123' }
function parseProperty (line) {
  let colon = -1
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') quoted = !quoted
    else if (ch === ':' && !quoted) { colon = i; break }
  }
  if (colon < 0) return null
  const head = splitRespectingQuotes(line.slice(0, colon), ';')
  let name = head[0]
  const dot = name.indexOf('.')
  if (dot > 0) name = name.slice(dot + 1) // strip group prefix like item1.
  const params = {}
  for (let i = 1; i < head.length; i++) {
    const p = head[i]
    if (!p) continue
    const eq = p.indexOf('=')
    const key = (eq < 0 ? p : p.slice(0, eq)).toUpperCase()
    const val = eq < 0 ? '' : p.slice(eq + 1).replace(/^"+|"+$/g, '')
    ;(params[key] = params[key] || []).push(val)
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) }
}

function decodeQP (str, charset = 'utf-8') {
  const bytes = []
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (ch === '=') {
      const hex = str.slice(i + 1, i + 3)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; continue }
    }
    const code = ch.charCodeAt(0)
    bytes.push(code < 128 ? code : code & 0xff) // latin-1 fallback for stray chars
  }
  const cs = String(charset).toLowerCase() === 'gb2312' ? 'gbk' : String(charset)
  try {
    return new TextDecoder(cs).decode(new Uint8Array(bytes))
  } catch {
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes))
  }
}

function decodeValue (prop) {
  const enc = ((prop.params.ENCODING && prop.params.ENCODING[0]) || '').toUpperCase()
  const charset = (prop.params.CHARSET && prop.params.CHARSET[0]) || 'UTF-8'
  if (enc.includes('QUOTED-PRINTABLE')) return decodeQP(prop.value, charset)
  if (enc === 'BASE64' || enc === 'B') return prop.value.replace(/\s+/g, '')
  return prop.value
}

function unescapeText (v) {
  return v.replace(/\\([;,\\"nN])/g, (m, g) => (g === 'n' || g === 'N') ? '\n' : g)
}

function typesOf (params) {
  const raw = (params.TYPE || []).join(',').split(',').map(t => t.trim().toLowerCase()).filter(Boolean)
  const skip = new Set(['pref', 'internet', 'voice', 'other', 'x400'])
  const kept = raw.filter(t => !skip.has(t))
  return kept.length ? kept : ['other']
}

function buildContact (props) {
  const c = {
    uid: '', name: '', org: '', dept: '', title: '', nickname: '', note: '',
    url: '', bday: '', photo: '',
    phones: [], emails: [], addresses: [], categories: [], related: []
  }
  let nFamily = ''
  let nGiven = ''
  for (const p of props) {
    const val = decodeValue(p)
    switch (p.name) {
      case 'UID': c.uid = val.trim(); break
      case 'FN': if (!c.name) c.name = unescapeText(val).trim(); break
      case 'N': {
        const seg = val.split(';').map(s => unescapeText(s).trim())
        nFamily = seg[0] || ''
        nGiven = seg[1] || ''
        break
      }
      case 'ORG': {
        const seg = val.split(';').map(s => unescapeText(s).trim())
        c.org = seg[0] || ''
        c.dept = seg.slice(1).filter(Boolean).join(' / ')
        break
      }
      case 'TITLE': c.title = unescapeText(val).trim(); break
      case 'TEL': {
        const v = val.replace(/^tel:/i, '').trim()
        if (v) c.phones.push({ type: typesOf(p.params).join('/'), value: v })
        break
      }
      case 'EMAIL': {
        const v = val.replace(/^mailto:/i, '').trim()
        if (v) c.emails.push({ type: typesOf(p.params).join('/'), value: v })
        break
      }
      case 'ADR': {
        const seg = val.split(';').map(s => unescapeText(s).trim())
        const text = [seg[2], seg[3], seg[4], seg[5], seg[6]].filter(Boolean).join(', ')
        if (text) c.addresses.push({ type: typesOf(p.params).join('/'), value: text })
        break
      }
      case 'CATEGORIES':
        for (const t of val.split(/[,;]/)) {
          const tag = t.trim()
          if (tag) c.categories.push(tag)
        }
        break
      case 'NICKNAME': c.nickname = unescapeText(val).trim(); break
      case 'NOTE': c.note = unescapeText(val).trim(); break
      case 'URL': c.url = val.trim(); break
      case 'BDAY': c.bday = val.trim(); break
      case 'PHOTO': {
        if (val.startsWith('data:')) { c.photo = val; break }
        const enc = ((p.params.ENCODING && p.params.ENCODING[0]) || '').toUpperCase()
        const type = (((p.params.TYPE && p.params.TYPE[0]) || 'jpeg').toLowerCase().replace('image/', '')) || 'jpeg'
        if (enc === 'BASE64' || enc === 'B') c.photo = `data:image/${type};base64,${val}`
        else if (/^https?:\/\//i.test(val)) c.photo = val
        break
      }
      case 'X-ABRELATEDNAMES':
      case 'RELATED':
        c.related.push(unescapeText(val).trim())
        break
      default: break
    }
  }
  if (!c.name && (nFamily || nGiven)) c.name = [nGiven, nFamily].filter(Boolean).join(' ')
  if (!c.name) {
    c.name = c.emails[0] ? c.emails[0].value : (c.phones[0] ? c.phones[0].value : 'Unnamed')
  }
  c.categories = [...new Set(c.categories)]
  return c
}

export function parseVCF (text) {
  const contacts = []
  let props = null
  for (const line of unfoldLines(text)) {
    const t = line.trim()
    if (/^BEGIN:VCARD$/i.test(t)) { props = []; continue }
    if (/^END:VCARD$/i.test(t)) {
      if (props && props.length) contacts.push(buildContact(props))
      props = null
      continue
    }
    if (!props || !t) continue
    const prop = parseProperty(t)
    if (prop) props.push(prop)
  }
  return contacts
}

// Stable identity: UID > email > phone > name, used to merge duplicates across files.
export function contactKey (c) {
  if (c.uid) return 'uid:' + c.uid
  if (c.emails.length) return 'em:' + c.emails[0].value.toLowerCase()
  const tel = c.phones.length ? c.phones[0].value.replace(/\D+/g, '') : ''
  if (tel) return 'tel:' + tel
  return 'nm:' + c.name.toLowerCase()
}

function mergeInto (a, b) {
  const uniq = arr => [...new Set(arr.map(x => JSON.stringify(x)))].map(s => JSON.parse(s))
  a.phones = uniq([...a.phones, ...b.phones])
  a.emails = uniq([...a.emails, ...b.emails])
  a.addresses = uniq([...a.addresses, ...b.addresses])
  a.categories = [...new Set([...a.categories, ...b.categories])]
  a.related = [...new Set([...a.related, ...b.related])]
  for (const k of ['uid', 'org', 'dept', 'title', 'nickname', 'note', 'url', 'bday', 'photo']) {
    if (!a[k] && b[k]) a[k] = b[k]
  }
  if (!a.name || a.name === 'Unnamed') a.name = b.name
}

export function mergeContacts (list) {
  const map = new Map()
  const out = []
  for (const c of list) {
    const key = contactKey(c)
    const existing = map.get(key)
    if (existing) { mergeInto(existing, c); continue }
    const copy = {
      ...c,
      id: key,
      phones: [...c.phones],
      emails: [...c.emails],
      addresses: [...c.addresses],
      categories: [...c.categories],
      related: [...c.related]
    }
    map.set(key, copy)
    out.push(copy)
  }
  return out
}
