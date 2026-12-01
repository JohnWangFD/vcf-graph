import { categoryUuid } from './md5.js'

// Builds the person / (sub)category graph model from parsed contacts (cytoscape format).
// Categories may be dot-separated paths: "sport.combat.judo"
//   -> level1 "sport" (big circle, parent)
//   -> level2 "combat" (medium circle, child of sport)
//   -> level3 "ball" (small circle, child of combat; only first segment of remainder)
// Persons stay as separate nodes connected by edges to their leaf category.

function hslToHex (h, s, l) {
  const hue = ((h % 360) + 360) % 360
  const sat = s / 100
  const light = l / 100
  const k = n => (n + hue / 30) % 12
  const a = sat * Math.min(light, 1 - light)
  const f = n => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  const hex = x => Math.round(255 * x).toString(16).padStart(2, '0')
  return '#' + hex(f(0)) + hex(f(8)) + hex(f(4))
}

function splitCategory (cat) {
  const parts = String(cat || '').split('.').map(s => s.trim()).filter(Boolean)
  const l1 = parts[0] || ''
  const l2 = parts[1] || ''
  const l3 = parts[2] || '' // first segment of remainder only
  return { l1, l2, l3, full: parts.join('.') }
}

function leafId (cat) {
  const { l1, l2, l3 } = splitCategory(cat)
  if (l3) return `sub2:${l1}.${l2}.${l3}`
  if (l2) return `sub:${l1}.${l2}`
  return `cat:${l1}`
}

const PERSON_COLOR = '#9AA0A6'

// Golden-angle hues: walk the sorted top-level category list and step the hue
// by 137.5deg each time. Any two categories sit as far apart on the colour
// wheel as possible, the assignment is deterministic across reloads, and it
// always covers the full category set (filters never reshuffle colours).
const GOLDEN_ANGLE = 137.508

function assignCategoryColors (cats) {
  const all = [...cats.values()]
  const tops = all
    .filter(c => c.level === 1)
    .sort((a, b) => a.name.localeCompare(b.name))
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i]
    const hue = (i * GOLDEN_ANGLE) % 360
    top.color = hslToHex(hue, 58, 46)
    const kids = all
      .filter(c => c.parent === top.id)
      .sort((a, b) => a.name.localeCompare(b.name))
    kids.forEach((kid, j) => {
      kid.color = hslToHex(hue + 10 + j * 4, 52, 56)
      const grand = all
        .filter(c => c.parent === kid.id)
        .sort((a, b) => a.name.localeCompare(b.name))
      grand.forEach((g, k) => {
        g.color = hslToHex(hue + 20 + j * 4 + k * 4, 46, 64)
      })
    })
  }
}

export function buildGraph (contacts) {
  const cats = new Map()

  const ensureCat = (cat) => {
    const { l1, l2, l3 } = splitCategory(cat)
    if (!l1) return null
    const id1 = `cat:${l1}`
    if (!cats.has(id1)) cats.set(id1, { id: id1, name: l1, kind: 'category', level: 1, color: '', parent: null, members: [] })
    if (!l2) return id1
    const id2 = `sub:${l1}.${l2}`
    if (!cats.has(id2)) cats.set(id2, { id: id2, name: l2, kind: 'subcategory', level: 2, color: '', parent: id1, members: [] })
    if (!l3) return id2
    const id3 = `sub2:${l1}.${l2}.${l3}`
    if (!cats.has(id3)) cats.set(id3, { id: id3, name: l3, kind: 'subsubcategory', level: 3, color: '', parent: id2, members: [] })
    return id3
  }

  const UNCATEGORIZED_ID = 'cat:__uncategorized__'
  for (const c of contacts) {
    const realCats = (c.categories || []).filter(Boolean)
    c.tagIds = realCats.map(cat => leafId(cat))
    for (const cat of realCats) {
      const id = ensureCat(cat)
      if (id && cats.has(id)) cats.get(id).members.push(c)
    }
  }
  const uncategorized = contacts.filter(c => !((c.categories || []).filter(Boolean).length))
  if (uncategorized.length) {
    cats.set(UNCATEGORIZED_ID, {
      id: UNCATEGORIZED_ID,
      name: 'Uncategorized',
      kind: 'category',
      level: 1,
      color: '#94a3b8',
      parent: null,
      members: uncategorized
    })
    for (const c of uncategorized) c.tagIds = [UNCATEGORIZED_ID]
  }

  const nodes = []
  const edges = []
  const elements = [] // keep for compatibility

  assignCategoryColors(cats)
  if (cats.has(UNCATEGORIZED_ID)) cats.get(UNCATEGORIZED_ID).color = '#94a3b8'

  const rawPathOf = (cn) => cn.id.startsWith('cat:') ? cn.id.slice(4)
    : cn.id.startsWith('sub2:') ? cn.id.slice(5)
    : cn.id.startsWith('sub:') ? cn.id.slice(4)
    : cn.name
  for (const cn of cats.values()) {
    cn.fullPath = rawPathOf(cn)
    cn.fullName = cn.fullPath
    cn.categoryUuid = categoryUuid(cn.fullPath)
  }
  const ownMembers = new Map([...cats.values()].map(c => [c.id, [...(c.members || [])]]))
  for (const cn of cats.values()) {
    const seen = new Set()
    const agg = []
    for (const other of cats.values()) {
      const op = other.fullPath
      const isDescendant = op === cn.fullPath || op.startsWith(cn.fullPath + '.')
      if (!isDescendant) continue
      for (const m of (ownMembers.get(other.id) || [])) {
        const mid = m.uid || m.id
        if (!mid || seen.has(mid)) continue
        seen.add(mid)
        agg.push(m)
      }
    }
    cn.members = agg
  }

  for (const cn of cats.values()) {
    const data = {
      id: cn.id,
      label: cn.members.length > 1 ? `${cn.name} (${cn.members.length})` : cn.name,
      name: cn.name,
      fullName: cn.fullName,
      fullPath: cn.fullPath,
      categoryUuid: cn.categoryUuid,
      kind: cn.kind,
      color: cn.color,
      level: cn.level,
      members: cn.members.map(m => m.uid || m.id),
      tags: [],
      parent: cn.parent || null
    }
    nodes.push(data)
    elements.push({ data: { ...data } })
  }

  for (const c of contacts) {
    const contactId = c.uid || c.id
    const data = {
      id: 'p:' + contactId,
      label: c.nickname ? `${c.fn || c.name} (${c.nickname})` : (c.fn || c.name),
      kind: 'person',
      color: PERSON_COLOR,
      photo: c.photo || c.photo_url || undefined,
      contactId,
      tags: c.tagIds,
      standalone: !(c.categories && c.categories.length),
      // lightweight fields for search/hover without full contact object
      org: c.org || '',
      title: c.title || '',
      nickname: c.nickname || '',
      categories: c.categories || [],
      hasOwnedCompanies: !!((c.private_fields || []).find(f => String(f.key || '').toUpperCase() === 'X-OWNED-COMPANIES' && String(f.value || '').trim()))
    }
    nodes.push(data)
    elements.push({ data: { ...data } })
  }

  // Person -> leaf category edges
  for (const c of contacts) {
    const pid = 'p:' + (c.uid || c.id)
    for (const tid of (c.tagIds || [])) {
      const e = { id: `e:${pid}:${tid}`, source: pid, target: tid, kind: 'member', color: 'hsl(160, 45%, 46%)' }
      edges.push(e)
      elements.push({ data: { ...e } })
    }
  }

  // Hierarchy edges: subsubcategory -> subcategory -> category
  for (const cn of cats.values()) {
    if (cn.parent) {
      const e = { id: `h:${cn.id}:${cn.parent}`, source: cn.id, target: cn.parent, kind: 'hierarchy', color: cn.color }
      edges.push(e)
      elements.push({ data: { ...e } })
    }
  }

  const catList = [...cats.values()].sort((a, b) => b.members.length - a.members.length)
  return {
    nodes,
    edges,
    elements,
    categories: catList,
    categoryById: new Map(catList.map(x => [x.id, x])),
    contactById: new Map(contacts.map(c => [c.uid || c.id, c])),
    stats: { contacts: contacts.length, categories: catList.length }
  }
}
