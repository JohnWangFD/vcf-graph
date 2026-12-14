function pad2(n) {
  return String(n).padStart(2, '0')
}

export function getMonthDay(dateStr) {
  const s = String(dateStr || '').trim()
  if (!s) return null
  if (s.toLowerCase().startsWith('text=')) return null

  // ---DD (day only, month unknown)
  if (/^---\d{2}$/.test(s)) return null

  // --MM-DD or --MMDD
  let m = s.match(/^--(\d{2})-?(\d{2})$/)
  if (m) return { month: Number(m[1]), day: Number(m[2]) }

  // YYYY-MM-DD or YYYYMMDD or YYYY-MM-DDTHH...
  m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:[Tt ].*)?$/)
  if (m) return { month: Number(m[2]), day: Number(m[3]) }

  return null
}

function sameMonthDay(a, b) {
  return a && b && a.month === b.month && a.day === b.day
}

function localMonthDay(date) {
  return { month: date.getMonth() + 1, day: date.getDate() }
}

function isoWeekDate(d = new Date()) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dayNum = date.getUTCDay() || 7 // Mon=1..Sun=7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil((((date - yearStart) / 86400000) + 1) / 7)
  const y = d.getFullYear()
  const m = pad2(d.getMonth() + 1)
  const da = pad2(d.getDate())
  return { ymd: `${y}-${m}-${da}`, iso: `W${pad2(weekNo)}-${dayNum}` }
}

export function todayTodoTemplate(now = new Date()) {
  const d = new Date(now)
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dayNum = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum)
  const isoYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const weekNo = Math.ceil((((date - yearStart) / 86400000) + 1) / 7)
  return `- [] ${isoYear}-W${pad2(weekNo)}-${dayNum} `
}

export function upcomingEvents(contacts, now = new Date()) {
  const today = localMonthDay(now)
  const tomorrowDate = new Date(now)
  tomorrowDate.setDate(now.getDate() + 1)
  const tomorrow = localMonthDay(tomorrowDate)

  const out = []
  const seen = new Set()
  for (const c of contacts || []) {
    const id = c?.id || c?.uid
    const name = (c?.name || [c?.first_name, c?.last_name].filter(Boolean).join(' ') || '').trim()
    if (!id || !name) continue
    for (const [kind, value] of [['Birthday', c?.bday], ['Anniversary', c?.anniversary]]) {
      const md = getMonthDay(value)
      if (!md) continue
      let when = null
      if (sameMonthDay(md, today)) when = 'Today'
      else if (sameMonthDay(md, tomorrow)) when = 'Tomorrow'
      if (!when) continue
      const key = `${id}|${kind}|${when}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ contactId: id, name, kind, when })
    }
  }

  const order = { 'Birthday|Today': 0, 'Anniversary|Today': 1, 'Birthday|Tomorrow': 2, 'Anniversary|Tomorrow': 3 }
  out.sort((a, b) => {
    const oa = order[`${a.kind}|${a.when}`] ?? 9
    const ob = order[`${b.kind}|${b.when}`] ?? 9
    if (oa !== ob) return oa - ob
    return a.name.localeCompare(b.name)
  })
  return out
}
