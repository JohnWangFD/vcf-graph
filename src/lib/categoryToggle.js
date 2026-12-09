// Pure category enable/disable rules. The frontend keeps one flat set of
// hidden category ids; hierarchy is derived from fullPath and parent links.

export function descendantIds (id, categories) {
  const target = (categories || []).find(c => c.id === id)
  const path = target?.fullPath || ''
  if (!path) return [id]
  return (categories || [])
    .filter(c => {
      const p = c.fullPath || ''
      return p === path || p.startsWith(path + '.')
    })
    .map(c => c.id)
}

export function ancestorIds (id, byId) {
  const out = []
  let cur = byId?.get(id)
  while (cur && cur.parent) {
    out.push(cur.parent)
    cur = byId.get(cur.parent)
  }
  return out
}

export function isEffectivelyEnabled (id, byId, hidden) {
  const hiddenSet = new Set(hidden || [])
  return !hiddenSet.has(id) && ancestorIds(id, byId).every(a => !hiddenSet.has(a))
}

export function applyToggle (id, categories, byId, hiddenCategories) {
  const hidden = new Set(hiddenCategories || [])
  const descendants = descendantIds(id, categories)
  if (isEffectivelyEnabled(id, byId, hidden)) {
    descendants.forEach(x => hidden.add(x))
  } else {
    ;[id, ...ancestorIds(id, byId), ...descendants].forEach(x => hidden.delete(x))
  }
  return [...hidden]
}
