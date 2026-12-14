import test from 'node:test'
import assert from 'node:assert/strict'
import { extractUpcomingTodos, extractUpcomingDoing, splitTodoNote } from '../src/lib/todoNote.js'
import { upcomingEvents } from '../src/lib/dates.js'

test('extractUpcomingTodos includes next 7 days with labels', () => {
  // now = 2026-12-14 (Mon)
  const now = new Date(2026, 11, 14, 9, 0, 0)
  const contacts = [
    { uid: 'c1', name: 'Alice', note: '- [ ] 2026-12-14 today task\n- [ ] 2026-12-15 tomorrow task\n- [ ] 2026-12-16 wed task\n- [ ] 2026-12-21 next mon task\n- [ ] 2026-12-22 too far' }
  ]
  const out = extractUpcomingTodos(contacts, now)
  assert.deepEqual(out.map(t => ({ name: t.name, when: t.when, date: t.date })), [
    { name: 'Alice', when: 'Today', date: '2026-12-14' },
    { name: 'Alice', when: 'Tomorrow', date: '2026-12-15' },
    { name: 'Alice', when: 'Wed 12-16', date: '2026-12-16' },
    { name: 'Alice', when: 'Mon 12-21', date: '2026-12-21' },
  ])
})

test('upcomingEvents includes next 7 days with labels', () => {
  const now = new Date(2026, 11, 14, 9, 0, 0) // 2026-12-14
  const contacts = [
    { uid: 'a', name: 'Alice', bday: '1990-12-14' }, // today
    { uid: 'b', name: 'Bob', bday: '1985-12-15' },   // tomorrow
    { uid: 'c', name: 'Carol', bday: '1992-12-16' }, // +2
    { uid: 'd', name: 'Dave', bday: '1992-12-21' },  // +7
    { uid: 'e', name: 'Eve', bday: '1992-12-22' },   // +8 too far
  ]
  const out = upcomingEvents(contacts, now)
  assert.deepEqual(out.map(e => ({ name: e.name, kind: e.kind, when: e.when })), [
    { name: 'Alice', kind: 'Birthday', when: 'Today' },
    { name: 'Bob', kind: 'Birthday', when: 'Tomorrow' },
    { name: 'Carol', kind: 'Birthday', when: 'Wed 12-16' },
    { name: 'Dave', kind: 'Birthday', when: 'Mon 12-21' },
  ])
})

test('splitTodoNote keeps todo and doing formats, moves others to log', () => {
  const input = [
    '- [ ] 2026-12-14 todo space',
    '- [] 2026-12-14 todo empty',
    '- [-] 2026-12-14 doing dash',
    '- [.] 2026-12-14 doing dot',
    '- [x] 2026-12-13 done',
    'plain note line',
  ].join('\n')
  const out = splitTodoNote(input)
  assert.equal(out.keepNote, [
    '- [ ] 2026-12-14 todo space',
    '- [] 2026-12-14 todo empty',
    '- [-] 2026-12-14 doing dash',
    '- [.] 2026-12-14 doing dot',
  ].join('\n'))
  assert.equal(out.moveToLog, [
    '- [x] 2026-12-13 done',
    'plain note line',
  ].join('\n'))
})

test('extractUpcomingDoing includes only doing markers within 7 days', () => {
  const now = new Date(2026, 11, 14, 9, 0, 0)
  const contacts = [
    { uid: 'c1', name: 'Alice', note: '- [ ] 2026-12-14 todo\n- [-] 2026-12-14 doing dash\n- [.] 2026-12-16 doing dot\n- [-] 2026-12-22 too far\n- [x] 2026-12-14 done' }
  ]
  const out = extractUpcomingDoing(contacts, now)
  assert.deepEqual(out.map(t => ({ name: t.name, when: t.when, date: t.date, text: t.text })), [
    { name: 'Alice', when: 'Today', date: '2026-12-14', text: '2026-12-14 doing dash' },
    { name: 'Alice', when: 'Wed 12-16', date: '2026-12-16', text: '2026-12-16 doing dot' },
  ])
})
