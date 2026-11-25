import { useRef, useState } from 'react'
import CategoryPicker from './CategoryPicker.jsx'

export default function Sidebar ({
  stats, categories, filters,
  onToggleCategory, onDisableAllCategories, onEnableAllCategories, onCollapseChange, onRequireAllCategoriesVisibleChange,
  search, onSearchChange,
  onRelayout, onFit, onReload, onCreateContact, folders, onSelectFolder, hasData, error, loading
}) {
  const inputRef = useRef(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newLastName, setNewLastName] = useState('')
  const [newFirstName, setNewFirstName] = useState('')
  const [newCats, setNewCats] = useState([])
  const [creating, setCreating] = useState(false)
  const [folderFilter, setFolderFilter] = useState('')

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
          <h1>KinGraph</h1>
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
        {folders?.entries.length > 20 && (
          <input
            className="folder-filter"
            placeholder="Filter folders…"
            value={folderFilter}
            onChange={e => setFolderFilter(e.target.value)}
          />
        )}
        <select
          className="folder-select"
          value={folders?.root || ''}
          disabled={!folders || loading}
          onChange={e => onSelectFolder(e.target.value)}
        >
          {!folders && <option value="">Loading…</option>}
          {folders && folders.entries
            .filter(e => e.kind === 'root' || e.path.toLowerCase().includes(folderFilter.toLowerCase()))
            .map(e => (
              <option key={e.path} value={e.path}>
                {e.kind === 'root' ? e.path
                  : e.kind === 'start' ? `⌂ ${e.label}`
                  : e.kind === 'parent' ? `↑ ${e.label}`
                  : `${'\u00a0'.repeat(e.depth * 2)}${e.label}`}
                {e.contacts != null ? ` — ${e.contacts.toLocaleString()}` : ''}
              </option>
            ))}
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
        <input
          className="search"
          placeholder="Find a person, nickname, email, title or category…"
          value={search}
          onChange={e => onSearchChange(e.target.value)}
        />
      </section>

      <section>
        <div className="section-head">
          <h2>View</h2>
          <div className="btn-row">
            <button className="btn sm" onClick={onFit} disabled={!hasData}>Fit view</button>
            <button className="btn sm" onClick={onRelayout} disabled={!hasData}>Re-layout</button>
          </div>
        </div>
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
            checked={!!filters.requireAllCategoriesVisible}
            onChange={e => onRequireAllCategoriesVisibleChange(e.target.checked)}
          />
          Show person when all categories show
        </label>
      </section>

      <section>
        <div className="section-head nowrap">
          <h2>Categories <span className="soft">({categories.length})</span></h2>
          <div className="btn-row">
            <button className="btn sm" onClick={onDisableAllCategories} disabled={!categories.length || filters.hiddenCategories.length === categories.length}>Disable all</button>
            <button className="btn sm" onClick={onEnableAllCategories} disabled={!filters.hiddenCategories.length}>Enable all</button>
          </div>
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
