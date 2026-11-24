import { useRef } from 'react'

export default function Sidebar ({
  stats, categories, filters,
  onToggleCategory, onDisableAllCategories, onEnableAllCategories, onCollapseChange, onHidePersonWhenAllCategoriesHiddenChange,
  search, onSearchChange,
  onRelayout, onFit, onReload, hasData, error, loading
}) {
  const inputRef = useRef(null)

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="logo">◈</span>
        <div>
          <h1>VCF Social Graph</h1>
          <p>person ↔ category map</p>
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
          <button className="btn primary" onClick={onReload} disabled={loading}>{loading ? 'Loading…' : 'Reload'}</button>
        </div>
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
