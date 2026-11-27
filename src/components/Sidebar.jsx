import { useMemo, useRef, useState } from 'react'
import CategoryPicker from './CategoryPicker.jsx'
import { answerCall, endCall } from '../lib/api.js'
import { upcomingEvents } from '../lib/dates.js'
import { extractUpcomingTodos } from '../lib/todoNote.js'

export default function Sidebar ({
  stats, categories, filters,
  onToggleCategory, onDisableAllCategories, onEnableAllCategories, onCollapseChange, onRequireAllCategoriesVisibleChange,
  search, onSearchChange,
  onRelayout, onFit, onReload, onCreateContact, folders, onSelectFolder, hasData, error, loading,
  callSessionActive, onCallSessionChange,
  contacts, onSelectPerson
}) {
  const inputRef = useRef(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newLastName, setNewLastName] = useState('')
  const [newFirstName, setNewFirstName] = useState('')
  const [newCats, setNewCats] = useState([])
  const [creating, setCreating] = useState(false)
  const [folderFilter, setFolderFilter] = useState('')
  const [answerBusy, setAnswerBusy] = useState(false)
  const [endBusy, setEndBusy] = useState(false)
  const [phoneMsg, setPhoneMsg] = useState(null)
  const upcoming = useMemo(() => upcomingEvents(contacts || []), [contacts])
  const upcomingTodos = useMemo(() => extractUpcomingTodos(contacts || []), [contacts])
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase()
    const qPhone = (search || '').replace(/[^\d+]/g, '')
    if (!q) return []
    const match = (c) => {
      const hay = [
        c.name, c.nickname, c.org, c.title, c.note,
        c.uid, c.id,
        ...(c.categories || []),
        ...(c.emails || []).map(e => e.value),
        ...(c.phones || []).map(p => p.value),
        ...(c.addresses || []).map(a => a.value),
        ...(c.private_fields || []).flatMap(f => [f.key, f.value]),
      ].filter(Boolean).join(' ').toLowerCase()
      if (hay.includes(q)) return true
      if (qPhone) return (c.phones || []).some(p => (p.value || '').replace(/[^\d+]/g, '').includes(qPhone))
      return false
    }
    return (contacts || []).filter(match).slice(0, 8)
  }, [contacts, search])

  const handleAnswerCall = async () => {
    if (answerBusy || callSessionActive) return
    setAnswerBusy(true)
    setPhoneMsg(null)
    try {
      const res = await answerCall()
      const rec = res?.recording
      const recFiles = Array.isArray(rec?.files) ? rec.files : (rec?.file ? [rec.file] : [])
      let text = res?.ok ? 'Answered' : (res?.error || 'Answer failed')
      if (rec?.status === 'started') {
        text += ` · Recording: ${recFiles.join(', ')}`
        onCallSessionChange?.(true)
      } else if (rec?.status === 'failed') {
        text += ` · Recording failed: ${rec.message || ''}`
      } else if (recFiles.length) {
        text += ` · ${recFiles.join(', ')}`
      }
      if (res?.ok) onCallSessionChange?.(true)
      setPhoneMsg({ ok: !!res?.ok && rec?.status !== 'failed', text })
    } catch (e) {
      setPhoneMsg({ ok: false, text: e.message || 'Answer failed' })
    } finally {
      setAnswerBusy(false)
    }
  }

  const handleEndCall = async () => {
    if (endBusy) return
    setEndBusy(true)
    setPhoneMsg(null)
    try {
      const res = await endCall()
      const rec = res?.recording
      const recFiles = Array.isArray(rec?.files) ? rec.files : (rec?.file ? [rec.file] : [])
      const parts = []
      if (res?.ok) parts.push('Ended')
      else parts.push(res?.error || 'End call failed')
      if (rec?.status === 'saved') {
        parts.push(`Saved: ${recFiles.join(', ')}`)
        if (rec?.message) parts.push(rec.message)
      } else if (rec?.status === 'failed') parts.push(`Recording failed: ${rec.message || ''}`)
      else if (rec?.status === 'none') parts.push('No active recording')
      setPhoneMsg({ ok: !!res?.ok && rec?.status !== 'failed', text: parts.join(' · ') })
      onCallSessionChange?.(false)
    } catch (e) {
      setPhoneMsg({ ok: false, text: e.message || 'End call failed' })
      onCallSessionChange?.(false)
    } finally {
      setEndBusy(false)
    }
  }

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
          <h2>Phone</h2>
          <div className="btn-row">
            <button
              className="btn sm phone-action call-action"
              onClick={handleAnswerCall}
              disabled={answerBusy || callSessionActive}
              title="Answer incoming call via adb and start recording"
              aria-label="Answer call"
            >
              {answerBusy ? '…' : '📞 Answer'}
            </button>
            <button
              className="btn sm phone-action end-action"
              onClick={handleEndCall}
              disabled={endBusy || !callSessionActive}
              title="End call via adb and stop recording"
              aria-label="End call"
            >
              {endBusy ? '…' : '⏹ End'}
            </button>
          </div>
        </div>
        {phoneMsg && <p className={"hint " + (phoneMsg.ok ? 'ok' : 'err')}>{phoneMsg.text}</p>}
      </section>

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
        <div className="search-wrap">
          <input
            className="search"
            placeholder="Find a person, nickname, email, title or category…"
            value={search}
            onChange={e => onSearchChange(e.target.value)}
          />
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
                    <span className="search-result-name">{c.name || 'Unnamed'}</span>
                    {sub && <span className="search-result-sub">{sub}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
        {upcomingTodos.length > 0 && (
          <div className="upcoming">
            <div className="upcoming-title">Todo</div>
            {upcomingTodos.map((t, i) => (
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
        {upcoming.length > 0 && (
          <div className="upcoming">
            <div className="upcoming-title">Birthday / Anniversary</div>
            {upcoming.map(e => (
              <button
                key={`${e.contactId}-${e.kind}-${e.when}`}
                type="button"
                className="upcoming-line"
                onClick={() => onSelectPerson?.(e.contactId)}
                title={`${e.name} — ${e.kind} (${e.when})`}
              >
                {e.name} — {e.kind} · {e.when}
              </button>
            ))}
          </div>
        )}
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
