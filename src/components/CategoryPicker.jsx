import { useEffect, useMemo, useRef, useState } from 'react'

const PREFIX = /^(cat|sub|sub2):/

// "sub2:sport.combat.judo" -> "sport.combat.judo" (what CATEGORIES: stores).
export function categoryPath (id) {
  return String(id || '').replace(PREFIX, '')
}

function countOf (cat) {
  return Array.isArray(cat.members) ? cat.members.length : 0
}

// Searchable multi-select over the categories the graph already knows about.
// Free text is still accepted, so a brand-new category can be created inline.
export default function CategoryPicker ({
  categories,
  value,
  onChange,
  placeholder = 'Add category…',
  autoFocus = false
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const boxRef = useRef(null)
  const inputRef = useRef(null)

  const picked = useMemo(() => new Set(value || []), [value])

  const options = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const out = []
    for (const cat of categories || []) {
      const path = categoryPath(cat.id)
      if (!path || picked.has(path)) continue
      if (needle) {
        const hay = `${path} ${cat.name || ''}`.toLowerCase()
        if (!hay.includes(needle)) continue
      }
      out.push({ path, name: cat.name || path, count: countOf(cat) })
      if (out.length >= 8) break
    }
    return out
  }, [categories, picked, q])

  useEffect(() => { setActive(0) }, [q])

  useEffect(() => {
    if (!open) return
    const onDown = e => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const add = path => {
    // CATEGORIES is comma separated, so a comma would split the value.
    const clean = String(path || '').replace(/,/g, ' ').trim()
    if (!clean) return
    if (!picked.has(clean)) onChange([...(value || []), clean])
    setQ('')
    setOpen(false)
    inputRef.current?.focus()
  }

  const remove = path => onChange((value || []).filter(v => v !== path))

  const onKeyDown = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive(i => Math.min(i + 1, Math.max(options.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && options[active]) add(options[active].path)
      else if (q.trim()) add(q)
    } else if (e.key === 'Escape') {
      setOpen(false)
    } else if (e.key === 'Backspace' && !q && (value || []).length) {
      remove(value[value.length - 1])
    }
  }

  const typed = q.trim()
  const showCreate = !!typed && !options.some(o => o.path.toLowerCase() === typed.toLowerCase())

  return (
    <div className="cat-picker" ref={boxRef}>
      {(value || []).length > 0 && (
        <div className="chip-row">
          {value.map(v => (
            <span className="chip editable" key={v}>
              {v}
              <button type="button" onClick={() => remove(v)} title="Remove">✕</button>
            </span>
          ))}
        </div>
      )}
      <input
        ref={inputRef}
        className="edit-input"
        placeholder={placeholder}
        value={q}
        autoFocus={autoFocus}
        onChange={e => { setQ(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {open && (options.length > 0 || showCreate) && (
        <div className="cat-list">
          {options.map((opt, i) => {
            const parts = opt.path.split('.')
            const crumb = parts.length > 1 ? parts.slice(0, -1).join(' › ') : ''
            return (
              <button
                type="button"
                key={opt.path}
                className={'cat-opt' + (i === active ? ' active' : '')}
                onMouseDown={e => { e.preventDefault(); add(opt.path) }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="cat-name">
                  {opt.name}
                  {crumb && <span className="cat-path"> · {crumb}</span>}
                </span>
                <span className="cat-count">{opt.count}</span>
              </button>
            )
          })}
          {showCreate && (
            <button
              type="button"
              className="cat-opt new"
              onMouseDown={e => { e.preventDefault(); add(typed) }}
            >
              <span className="cat-name">Create “{typed}”</span>
              <span className="cat-count">new</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
