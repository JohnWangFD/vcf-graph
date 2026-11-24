// Builds the person / (sub)category graph model from parsed contacts (cytoscape format).
// Categories may be dot-separated paths: "sport.combat.judo"
//   -> level1 "sport" (big circle, parent)
//   -> level2 "combat" (medium circle, child of sport)
//   -> level3 "ball" (small circle, child of combat; only first segment of remainder)
// Persons stay as separate nodes connected by edges to their leaf category.

function hueFor (str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
  return h % 360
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

function colorsFor (cat) {
  const { l1 } = splitCategory(cat)
  const hue = hueFor(l1.toLowerCase())
  return {
    l1: '#4CAF50',
    l2: '#66BB6A',
    l3: '#81C784',
    person: '#9AA0A6'
  }
}

export function buildGraph (contacts) {
  const cats = new Map()

  const ensureCat = (cat) => {
    const { l1, l2, l3 } = splitCategory(cat)
    if (!l1) return null
    const id1 = `cat:${l1}`
    if (!cats.has(id1)) cats.set(id1, { id: id1, name: l1, kind: 'category', level: 1, color: colorsFor(cat).l1, parent: null, members: [] })
    if (!l2) return id1
    const id2 = `sub:${l1}.${l2}`
    if (!cats.has(id2)) cats.set(id2, { id: id2, name: l2, kind: 'subcategory', level: 2, color: colorsFor(cat).l2, parent: id1, members: [] })
    if (!l3) return id2
    const id3 = `sub2:${l1}.${l2}.${l3}`
    if (!cats.has(id3)) cats.set(id3, { id: id3, name: l3, kind: 'subsubcategory', level: 3, color: colorsFor(cat).l3, parent: id2, members: [] })
    return id3
  }

  for (const c of contacts) {
    c.tagIds = (c.categories || []).map(cat => leafId(cat))
    for (const cat of (c.categories || [])) {
      const id = ensureCat(cat)
      if (id && cats.has(id)) cats.get(id).members.push(c)
    }
  }

  const nodes = []
  const edges = []
  const elements = [] // keep for compatibility

  for (const cn of cats.values()) {
    const data = {
      id: cn.id,
      label: cn.members.length > 1 ? `${cn.name} (${cn.members.length})` : cn.name,
      name: cn.name,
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
    const firstCat = (c.categories || [])[0]
    const col = firstCat ? colorsFor(firstCat).person : '#9AA0A6'
    const contactId = c.uid || c.id
    const data = {
      id: 'p:' + contactId,
      label: c.nickname ? `${c.fn || c.name} (${c.nickname})` : (c.fn || c.name),
      kind: 'person',
      color: col,
      photo: c.photo || c.photo_url || undefined,
      contactId,
      tags: c.tagIds,
      standalone: !(c.categories && c.categories.length),
      // lightweight fields for search/hover without full contact object
      org: c.org || '',
      title: c.title || '',
      nickname: c.nickname || '',
      categories: c.categories || []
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
