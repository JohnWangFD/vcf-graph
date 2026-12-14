function normalizeNoteText(text) {
  return String(text ?? '').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n')
}

function isTodoLine(line) {
  return /^\s*-\s*\[(?:\s|)\]\s*(?:\S|$)/.test(line)
}

function isDoingLine(line) {
  return /^\s*-\s*\[(?:-|\.)\]\s*(?:\S|$)/.test(line)
}

function isActiveTaskLine(line) {
  return isTodoLine(line) || isDoingLine(line)
}

export function splitTodoNote(text) {
  const raw = normalizeNoteText(text)
  const lines = raw === '' ? [] : raw.split('\n')
  const keep = []
  const move = []
  for (const line of lines) {
    if (line.trim() === '') {
      keep.push(line)
      continue
    }
    if (isActiveTaskLine(line)) {
      keep.push(line)
      continue
    }
    move.push(line)
  }
  return { keepNote: keep.join('\n'), moveToLog: move.join('\n') }
}

export function appendToLog(existing, addition) {
  const add = String(addition ?? '').replace(/\r\n?/g, '\n')
  if (add === '') return String(existing ?? '')
  const base = String(existing ?? '').replace(/\r\n?/g, '\n')
  if (base === '') return add
  const sep = base.endsWith('\n') ? '' : '\n'
  return base + sep + add
}

function pad2(n) { return String(n).padStart(2, '0') }

function parseAnyDateToken(raw) {
  if (!raw) return null
  let y, mo, d
  if (/^\d{4}[Ww]\d{2}[1-7]$/.test(raw)) {
    const wm = raw.match(/^(\d{4})[Ww](\d{2})([1-7])$/)
    const conv = isoWeekToDate(+wm[1], +wm[2], +wm[3])
    if (!conv) return null
    y = conv.year; mo = conv.month; d = conv.day
  } else if (/^\d{4}-[Ww]\d{2}-[1-7]$/.test(raw)) {
    const wm = raw.match(/^(\d{4})-[Ww](\d{2})-([1-7])$/)
    const conv = isoWeekToDate(+wm[1], +wm[2], +wm[3])
    if (!conv) return null
    y = conv.year; mo = conv.month; d = conv.day
  } else if (/^\d{8}$/.test(raw)) {
    y = +raw.slice(0, 4); mo = +raw.slice(4, 6); d = +raw.slice(6, 8)
  } else if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(raw)) {
    const parts = raw.split(/[-/]/)
    y = +parts[0]; mo = +parts[1]; d = +parts[2]
  } else {
    return null
  }
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
  return `${y}-${pad2(mo)}-${pad2(d)}`
}

export function parseMovedLogLine(line) {
  const raw = String(line || '').trim()
  if (!raw) return { time: '', task: '' }

  // "- [x] 2026-W50-3 communicate..." or "- [x] 2026-W50-3 14:00 communicate..."
  const todo = raw.match(/^[-*]\s*\[[ xX]\]\s+(\S+)(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?(?:\s+(.*))?$/)
  if (todo) {
    const date = parseAnyDateToken(todo[1])
    const timePart = todo[2] || ''
    const rest = (todo[3] || '').trim()
    if (date) {
      return { time: timePart ? `${date} ${timePart}` : date, task: rest || raw }
    }
    // date token not parseable; treat token as part of task
    const rest2 = [todo[1], todo[2], todo[3]].filter(Boolean).join(' ').trim()
    return { time: '', task: rest2 || raw }
  }

  // "- 2026-12-14 10:30:00 regular status update" (call-end style)
  const plain = raw.match(/^[-*]\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?(?:\s+(.*))?$/)
  if (plain) {
    const date = parseAnyDateToken(plain[1])
    const timePart = plain[2] || ''
    const rest = (plain[3] || '').trim()
    if (date) return { time: timePart ? `${date} ${timePart}` : date, task: rest || raw }
  }

  // strip leading bullet only
  const stripped = raw.replace(/^[-*]\s+/, '').trim()
  return { time: '', task: stripped || raw }
}

function dateToIsoWeek(dateLike) {
  const d = new Date(Date.UTC(
    dateLike.getUTCFullYear ? dateLike.getUTCFullYear() : dateLike.getFullYear(),
    dateLike.getUTCMonth ? dateLike.getUTCMonth() : dateLike.getMonth(),
    dateLike.getUTCDate ? dateLike.getUTCDate() : dateLike.getDate()
  ))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const isoYear = d.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7)
  return { year: isoYear, week, day }
}

function isoWeekToDate(year, week, day) {
  if (!(week >= 1 && week <= 53 && day >= 1 && day <= 7)) return null
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const jan4Day = jan4.getUTCDay() || 7
  const mondayW1 = new Date(Date.UTC(year, 0, 4 - (jan4Day - 1)))
  const dt = new Date(Date.UTC(mondayW1.getUTCFullYear(), mondayW1.getUTCMonth(), mondayW1.getUTCDate() + (week - 1) * 7 + (day - 1)))
  const iso = dateToIsoWeek(dt)
  if (!iso || iso.year !== year || iso.week !== week || iso.day !== day) return null
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() }
}

function parseTodoDate(line) {
  const m = String(line || '').match(/^\s*-\s*\[(?:\s|-|\.|)\]\s+(\d{4}-\d{2}-\d{2}|\d{8}|\d{4}\/\d{2}\/\d{2}|\d{4}-[Ww]\d{2}-[1-7]|\d{4}[Ww]\d{2}[1-7])(?:[ T](\d{2}:\d{2}))?/)
  if (!m) return null
  const raw = m[1]
  let y, mo, d
  if (/^\d{4}[Ww]\d{2}[1-7]$/.test(raw)) {
    const wm = raw.match(/^(\d{4})[Ww](\d{2})([1-7])$/)
    const conv = isoWeekToDate(+wm[1], +wm[2], +wm[3])
    if (!conv) return null
    y = conv.year; mo = conv.month; d = conv.day
  } else if (/^\d{4}-[Ww]\d{2}-[1-7]$/.test(raw)) {
    const wm = raw.match(/^(\d{4})-[Ww](\d{2})-([1-7])$/)
    const conv = isoWeekToDate(+wm[1], +wm[2], +wm[3])
    if (!conv) return null
    y = conv.year; mo = conv.month; d = conv.day
  } else if (/^\d{8}$/.test(raw)) {
    y = +raw.slice(0, 4); mo = +raw.slice(4, 6); d = +raw.slice(6, 8)
  } else {
    const parts = raw.split(/[-/]/)
    y = +parts[0]; mo = +parts[1]; d = +parts[2]
  }
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
  return { year: y, month: mo, day: d, time: m[2] || '', key: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function formatUpcomingWhen(offset, date) {
  if (offset === 0) return 'Today'
  if (offset === 1) return 'Tomorrow'
  return `${WEEKDAYS[date.getDay()]} ${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function extractUpcomingBy(contacts, now, daysAhead, markerTest, stripRe) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const dayMs = 86400000
  const keys = []
  for (let off = 0; off <= daysAhead; off++) {
    const dt = new Date(start.getTime() + off * dayMs)
    keys.push({
      key: `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`,
      when: formatUpcomingWhen(off, dt),
      offset: off,
    })
  }
  const byKey = new Map(keys.map(k => [k.key, k]))
  const out = []
  for (const c of contacts || []) {
    const note = normalizeNoteText(c?.note || '')
    if (!note) continue
    for (const line of note.split('\n')) {
      if (!markerTest(line)) continue
      const pd = parseTodoDate(line)
      if (!pd) continue
      const hit = byKey.get(pd.key)
      if (!hit) continue
      const text = line.replace(stripRe, '').trim()
      out.push({ contactId: c.uid || c.id, name: c.name || 'Unnamed', when: hit.when, date: pd.key, time: pd.time, text, line, dayOffset: hit.offset })
    }
  }
  out.sort((a, b) => {
    if (a.dayOffset !== b.dayOffset) return a.dayOffset - b.dayOffset
    if (a.time !== b.time) return (a.time || '99:99').localeCompare(b.time || '99:99')
    return a.name.localeCompare(b.name)
  })
  return out
}

export function extractUpcomingTodos(contacts, now = new Date(), daysAhead = 7) {
  return extractUpcomingBy(contacts, now, daysAhead, isTodoLine, /^\s*-\s*\[(?:\s|)\]\s+/)
}

export function extractUpcomingDoing(contacts, now = new Date(), daysAhead = 7) {
  return extractUpcomingBy(contacts, now, daysAhead, isDoingLine, /^\s*-\s*\[(?:-|\.)\]\s+/)
}
