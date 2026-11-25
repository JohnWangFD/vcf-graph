import { useRef, useState } from 'react'
import CategoryPicker from './CategoryPicker.jsx'

export default function Sidebar ({
  stats, categories, filters,
  onToggleCategory, onDisableAllCategories, onEnableAllCategories, onCollapseChange, onHidePersonWhenAllCategoriesHiddenChange,
  search, onSearchChange,
  onRelayout, onFit, onReload, onCreateContact, hasData, error, loading
}) {
  const inputRef = useRef(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newCats, setNewCats] = useState([])
  const [creating, setCreating] = useState(false)

  const resetNew = () => {
    setNewOpen(false)
    setNewName('')
    setNewCats([])
  }

  const submitNew = async e => {
    e.preventDefault()
    const name = newName.trim()
    if (!name || creating) return
    setCreating(true)
    try {
      await onCreateContact({ name, categories: newCats })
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
          <h1>KinGraph</h1>
          <p>people and their circles</p>
        </div>
      </div>

      <div className="stats">
        {stats.contacts} contacts · {stats.categories} categories
      </div>

      <section>
        <h2>Search</h2>
        <input
          className="search"
          placeholder="Find a person, nickname, email, title or category…"
          value={search}
          onChange={e => onSearchChange(e.target.value)}
        />
      </section>

      <section>
        <h2>Data</h2>
        <div className="btn-row">
          <button className="btn primary" onClick={() => setNewOpen(v => !v)} disabled={creating}>+ New</button>
          <button className="btn" onClick={onReload} disabled={loading}>{loading ? 'Loading…' : 'Reload'}</button>
        </div>
        {newOpen && (
          <form className="new-contact" onSubmit={submitNew}>
            <input
              className="edit-input"
              placeholder="Name"
              value={newName}
              autoFocus
              onChange={e => setNewName(e.target.value)}
            />
            <CategoryPicker
              categories={categories}
              value={newCats}
              onChange={setNewCats}
              placeholder="Category (optional)"
            />
            <div className="btn-row">
              <button className="btn primary" type="submit" disabled={creating || !newName.trim()}>
                {creating ? 'Adding…' : 'Add'}
              </button>
              <button className="btn" type="button" onClick={resetNew} disabled={creating}>Cancel</button>
            </div>
          </form>
        )}
        <p className="hint">Files are read from /home/dc/AI/friends by the Rust backend.</p>
      </section>

      <section>
        <h2>View</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={filters.collapseCategories}
            onChange={e => onCollapseChange(e.target.checked)}
          />
          Collapse categories
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={!!filters.hidePersonWhenAllCategoriesHidden}
            onChange={e => onHidePersonWhenAllCategoriesHiddenChange(e.target.checked)}
          />
          Hide person only when all categories hidden
        </label>
        <div className="btn-row">
          <button className="btn" onClick={onRelayout} disabled={!hasData}>Re-layout</button>
          <button className="btn" onClick={onFit} disabled={!hasData}>Fit view</button>
        </div>
      </section>

      <section>
        <h2>Categories <span className="soft">({categories.length})</span></h2>
        <div className="btn-row">
          <button className="btn" onClick={onDisableAllCategories} disabled={!categories.length || filters.hiddenCategories.length === categories.length}>Disable all</button>
          <button className="btn" onClick={onEnableAllCategories} disabled={!filters.hiddenCategories.length}>Enable all</button>
        </div>
        <div className="chip-row">
          {categories.map(c => (
            <button
              key={c.id}
              className={'chip' + (filters.hiddenCategories.includes(c.id) ? ' off' : '')}
              onClick={() => onToggleCategory(c.id)}
            >
              <span className="dot" style={{ background: c.color }} />
              {c.name}
              <span className="count">{c.members.length}</span>
            </button>
          ))}
        </div>
      </section>

      {error && <div className="error">{error}</div>}
    </aside>
  )
}
