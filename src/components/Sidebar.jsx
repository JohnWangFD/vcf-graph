import { useMemo, useRef, useState } from 'react'
import CategoryPicker from './CategoryPicker.jsx'
import { upcomingEvents } from '../lib/dates.js'
import { extractUpcomingTodos, extractUpcomingDoing } from '../lib/todoNote.js'

const PREVIEW_COUNT = 3

export default function Sidebar ({
  stats, categories, filters,
  onToggleCategory, onDisableAllCategories, onEnableAllCategories, onOnlyOwnedCompaniesChange,
  search, onSearchChange,
  showHiddenVcfs, onToggleShowHiddenVcfs,
  onRelayout, layouting, onFit, onReload, onCreateContact, folders, onSelectFolder, hasData, error, loading,
  contacts, onSelectPerson
}) {
  const inputRef = useRef(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newLastName, setNewLastName] = useState('')
  const [newFirstName, setNewFirstName] = useState('')
  const [newCats, setNewCats] = useState([])
  const [creating, setCreating] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState('')
  const [todosExpanded, setTodosExpanded] = useState(false)
  const [eventsExpanded, setEventsExpanded] = useState(false)

  const upcoming = useMemo(() => upcomingEvents(contacts || []), [contacts])
  const upcomingTodos = useMemo(() => extractUpcomingTodos(contacts || []), [contacts])
  const upcomingDoing = useMemo(() => extractUpcomingDoing(contacts || []), [contacts])
  const nearUpcoming = useMemo(() => upcoming.filter(e => (e.dayOffset ?? 0) <= 1), [upcoming])
  const nearTodos = useMemo(() => upcomingTodos.filter(t => (t.dayOffset ?? 0) <= 1), [upcomingTodos])
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase()
    const qCompact = q.replace(/\s+/g, '')
    const qPhone = (search || '').replace(/[^\d+]/g, '')
    const qTerms = q.split(/\s+/).filter(Boolean)
    if (!q) return []
    const match = (c) => {
      const first = (c.first_name || '').trim()
      const last = (c.last_name || '').trim()
      const hay = [
        c.name, c.nickname, c.org, c.title, c.note,
        c.uid, c.id, c.first_name, c.last_name,
        ...(c.categories || []),
        ...(c.emails || []).map(e => e.value),
        ...(c.phones || []).map(p => p.value),
        ...(c.addresses || []).map(a => a.value),
        ...(c.private_fields || []).flatMap(f => [f.key, f.value]),
      ].filter(Boolean).join(' ').toLowerCase()
      const hayCompact = hay.replace(/\s+/g, '')
      if (hay.includes(q) || (qCompact && hayCompact.includes(qCompact))) return true
      // Support Chinese/Western name order with or without space: last+first and first+last
      if (qCompact && (last || first)) {
        const nameCombos = [
          `${last}${first}`,
          `${first}${last}`,
          `${last} ${first}`,
          `${first} ${last}`,
        ].map(s => s.toLowerCase().replace(/\s+/g, '')).filter(Boolean)
        if (nameCombos.some(n => n.includes(qCompact) || qCompact.includes(n) || n === qCompact)) return true
      }
      if (qPhone) return (c.phones || []).some(p => (p.value || '').replace(/[^\d+]/g, '').includes(qPhone))
      // Combined phonetic name search: match terms across X-PHONETIC-LAST-NAME + X-PHONETIC-FIRST-NAME in either order
      const pf = c.private_fields || []
      const pLast = (pf.find(f => String(f.key || '').toUpperCase() === 'X-PHONETIC-LAST-NAME')?.value || '').toLowerCase()
      const pFirst = (pf.find(f => String(f.key || '').toUpperCase() === 'X-PHONETIC-FIRST-NAME')?.value || '').toLowerCase()
      if (pLast || pFirst) {
        const phoneticHay = `${pLast} ${pFirst} ${pFirst} ${pLast}`.trim()
        const phoneticCompact = phoneticHay.replace(/\s+/g, '')
        if ((qTerms.length > 0 && qTerms.every(t => phoneticHay.includes(t))) || (qCompact && phoneticCompact.includes(qCompact))) return true
      }
      return false
    }
    const score = (c) => {
      const qLower = q
      const qC = qCompact
      const name = (c.name || '').toLowerCase()
      const nameC = name.replace(/\s+/g, '')
      const first = (c.first_name || '').trim().toLowerCase()
      const last = (c.last_name || '').trim().toLowerCase()
      const combos = [`${last}${first}`, `${first}${last}`, `${last} ${first}`, `${first} ${last}`].map(s => s.replace(/\s+/g, ''))
      let s = 0
      if (name === qLower || nameC === qC) s += 100
      if (combos.some(n => n === qC)) s += 100
      if (name.startsWith(qLower) || nameC.startsWith(qC)) s += 20
      if ((c.nickname || '').toLowerCase().includes(qLower)) s += 10
      if (name.includes(qLower) || nameC.includes(qC)) s += 5
      return s
    }
    return (contacts || []).filter(match).sort((a, b) => score(b) - score(a) || (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })).slice(0, 20)
  }, [contacts, search])

  const visibleCategories = useMemo(() => {
    const ownedIds = new Set((contacts || [])
      .filter(c => (c.private_fields || []).some(f => String(f.key || '').toUpperCase() === 'X-OWNED-COMPANIES' && String(f.value || '').trim()))
      .map(c => c.uid || c.id))
    const list = (categories || []).filter(c => !filters?.onlyOwnedCompanies || (c.members || []).some(mid => ownedIds.has(mid)))
    return [...list].sort((a, b) => (a.fullPath || a.fullName || a.name || '').localeCompare(b.fullPath || b.fullName || b.name || '', undefined, { sensitivity: 'base' }))
  }, [categories, contacts, filters?.onlyOwnedCompanies])

  const matchedCategories = useMemo(() => {
    const q = categoryFilter.trim().toLowerCase()
    const qCompact = q.replace(/\s+/g, '')
    if (!q) return visibleCategories
    return visibleCategories.filter(c => {
      const hay = `${c.fullPath || ''} ${c.fullName || ''} ${c.name || ''}`.toLowerCase()
      const hayCompact = hay.replace(/\s+/g, '')
      return hay.includes(q) || (qCompact && hayCompact.includes(qCompact))
    })
  }, [visibleCategories, categoryFilter])

  const resetNew = () => {
    setNewOpen(false)
    setNewLastName('')
    setNewFirstName('')
    setNewCats([])
  }

  const submitNew = async e => {
    e.preventDefault()
    const first_name = newFirstName.trim()
    const last_name = newLastName.trim()
    const name = [first_name, last_name].filter(Boolean).join(' ')
    if ((!first_name && !last_name) || creating) return
    setCreating(true)
    try {
      await onCreateContact({ name, first_name, last_name, categories: newCats })
      resetNew()
    } catch {
      // App shows the error; keep the row open so the input is not lost.
    } finally {
      setCreating(false)
    }
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <svg className="logo-mark" viewBox="0 0 64 64" aria-hidden="true">
          <path d="M21 45 L32 18 L43 45" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="32" cy="18" r="6.5" fill="currentColor" />
          <circle cx="21" cy="45" r="6" fill="currentColor" />
          <circle cx="43" cy="45" r="6" fill="currentColor" />
        </svg>
        <div>
          <h1>VcfGraph</h1>
          <p>people and their circles</p>
        </div>
      </div>

      <section>
        <div className="section-head">
          <h2>Folder</h2>
          <div className="btn-row">
            <button className="btn sm" onClick={onReload} disabled={loading}>{loading ? 'Loading…' : 'Reload'}</button>
            <button className="btn sm primary" onClick={() => setNewOpen(v => !v)} disabled={creating}>+ New</button>
          </div>
        </div>
        <select
          className="folder-select"
          value={folders?.root || ''}
          disabled={!folders || loading}
          onChange={e => onSelectFolder(e.target.value)}
        >
          {!folders && <option value="">Loading…</option>}
          {folders && (() => {
            const attRoot = folders.start ? `${folders.start.replace(/\/+$/, '')}/attachments` : ''
            return folders.entries
              .filter(e => !attRoot || (e.path !== attRoot && !e.path.startsWith(attRoot + '/')))
              .map(e => (
              <option key={e.path} value={e.path}>
                {e.kind === 'root' ? e.path
                  : e.kind === 'start' ? `⌂ ${e.label}`
                  : e.kind === 'parent' ? `↑ ${e.label}`
                  : `${'\u00a0'.repeat(e.depth * 2)}${e.label}`}
                {e.contacts != null ? ` — ${e.contacts.toLocaleString()}` : ''}
              </option>
            ))
          })()}
        </select>
        <p className="hint">{folders
          ? `${folders.root} · ${(folders.entries.find(e => e.kind === 'root')?.contacts ?? 0).toLocaleString()} cards`
          : 'Reading the vault…'}</p>
        <p className="hint">{stats.contacts} contacts · {stats.categories} categories</p>
        {newOpen && (
          <form className="new-contact" onSubmit={submitNew}>
            <input
              className="edit-input"
              placeholder="Last name"
              value={newLastName}
              autoFocus
              onChange={e => setNewLastName(e.target.value)}
            />
            <input
              className="edit-input"
              placeholder="First name"
              value={newFirstName}
              onChange={e => setNewFirstName(e.target.value)}
            />
            <CategoryPicker
              categories={categories}
              value={newCats}
              onChange={setNewCats}
              placeholder="Category (optional)"
            />
            <div className="btn-row">
              <button className="btn primary" type="submit" disabled={creating || (!newLastName.trim() && !newFirstName.trim())}>
                {creating ? 'Adding…' : 'Add'}
              </button>
              <button className="btn" type="button" onClick={resetNew} disabled={creating}>Cancel</button>
            </div>
          </form>
        )}
      </section>

      <section>
        <h2>Search</h2>
        <div className="search-wrap">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="search"
              style={{ flex: 1 }}
              placeholder="Find a person, nickname, email, title or category…"
              value={search}
              onChange={e => onSearchChange(e.target.value)}
            />
            <button
              type="button"
              className={'btn sm' + (showHiddenVcfs ? ' primary' : '')}
              onClick={onToggleShowHiddenVcfs}
              title={showHiddenVcfs ? 'Showing hidden VCFs (click to hide)' : 'Show hidden VCFs'}
              aria-label={showHiddenVcfs ? 'Hide hidden VCFs' : 'Show hidden VCFs'}
            >{showHiddenVcfs ? '👁' : '◌'}</button>
          </div>
          {search.trim() && (
            <div className="search-results">
              {searchResults.length === 0 ? (
                <div className="search-empty">No matches</div>
              ) : searchResults.map(c => {
                const id = c.uid || c.id
                const sub = [c.title, c.org].filter(Boolean).join(' · ') || (c.categories || []).join(', ')
                return (
                  <button
                    key={id}
                    type="button"
                    className="search-result"
                    onClick={() => onSelectPerson?.(id)}
                    title={c.name}
                  >
                    <span className="search-result-name">{c.name || 'Unnamed'}{c.hidden ? ' (hidden)' : ''}</span>
                    {sub && <span className="search-result-sub">{sub}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
        {upcomingDoing.length > 0 && (
          <div className="upcoming">
            <div className="upcoming-head">
              <span className="upcoming-title">Doing</span>
            </div>
            {upcomingDoing.map((t, i) => (
              <button
                key={`${t.contactId}-${t.date}-${t.time}-${i}`}
                type="button"
                className="upcoming-line"
                onClick={() => onSelectPerson?.(t.contactId)}
                title={`${t.name} — ${String(t.text).replace(/\\n/g, '\n')}`}
              >
                {t.name} — {String(t.text).replace(/\\n/g, '\n')}
              </button>
            ))}
          </div>
        )}
        {upcomingTodos.length > 0 && (() => {
          const collapsed = nearTodos.slice(0, PREVIEW_COUNT)
          const visible = todosExpanded ? upcomingTodos : collapsed
          const hasMore = upcomingTodos.length > collapsed.length
          return (
          <div className="upcoming">
            <div className="upcoming-head">
              <span className="upcoming-title">Todo</span>
              {hasMore && (
                <button
                  type="button"
                  className="upcoming-toggle"
                  aria-expanded={todosExpanded}
                  onClick={() => setTodosExpanded(v => !v)}
                >
                  {todosExpanded ? 'hide' : 'more'}
                </button>
              )}
            </div>
            {visible.map((t, i) => (
              <button
                key={`${t.contactId}-${t.date}-${t.time}-${i}`}
                type="button"
                className="upcoming-line"
                onClick={() => onSelectPerson?.(t.contactId)}
                title={`${t.name} — ${String(t.text).replace(/\\n/g, '\n')}`}
              >
                {t.name} — {String(t.text).replace(/\\n/g, '\n')}
              </button>
            ))}
          </div>
          )
        })()}
        {upcoming.length > 0 && (() => {
          const collapsed = nearUpcoming.slice(0, PREVIEW_COUNT)
          const visible = eventsExpanded ? upcoming : collapsed
          const hasMore = upcoming.length > collapsed.length
          return (
          <div className="upcoming">
            <div className="upcoming-head">
              <span className="upcoming-title">Birthday / Anniversary</span>
              {hasMore && (
                <button
                  type="button"
                  className="upcoming-toggle"
                  aria-expanded={eventsExpanded}
                  onClick={() => setEventsExpanded(v => !v)}
                >
                  {eventsExpanded ? 'hide' : 'more'}
                </button>
              )}
            </div>
            {visible.map(e => (
              <button
                key={`${e.contactId}-${e.kind}-${e.dayOffset ?? e.when}`}
                type="button"
                className="upcoming-line"
                onClick={() => onSelectPerson?.(e.contactId)}
                title={`${e.name} — ${e.kind} (${e.when})`}
              >
                {e.name} — {e.kind} · {e.when}
              </button>
            ))}
          </div>
          )
        })()}
      </section>

      <section>
        <div className="section-head">
          <h2>View</h2>
          <div className="btn-row">
            <button className="btn sm" onClick={onFit} disabled={!hasData}>Fit view</button>
            <button className="btn sm" onClick={onRelayout} disabled={!hasData || layouting}>{layouting ? 'Layouting…' : 'Re-layout'}</button>
          </div>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={!!filters.onlyOwnedCompanies}
            onChange={e => onOnlyOwnedCompaniesChange(e.target.checked)}
          />
          Only contacts with owned companies
        </label>
      </section>

      <section>
        <div className="section-head nowrap">
          <h2>Categories <span className="soft">({visibleCategories.length})</span></h2>
          <div className="btn-row">
            <button className="btn sm" onClick={onDisableAllCategories} disabled={!visibleCategories.length || filters.hiddenCategories.length === categories.length}>Disable all</button>
            <button className="btn sm" onClick={onEnableAllCategories} disabled={!filters.hiddenCategories.length}>Enable all</button>
          </div>
        </div>
        <input
          className="search"
          type="text"
          placeholder="Filter categories…"
          value={categoryFilter}
          onChange={e => setCategoryFilter(e.target.value)}
          style={{ marginBottom: 8 }}
        />
        <div className="chip-row">
          {matchedCategories.map(c => (
            <button
              key={c.id}
              className={'chip' + (filters.hiddenCategories.includes(c.id) ? ' off' : '')}
              onClick={() => onToggleCategory(c.id)}
              title={c.fullName || c.name}
            >
              <span className="dot" style={{ background: c.color }} />
              {c.fullName || c.name}
              <span className="count">{c.members.length}</span>
            </button>
          ))}
        </div>
      </section>

      {error && <div className="error">{error}</div>}
    </aside>
  )
}
