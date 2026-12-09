import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { buildGraph } from './lib/graph.js'
import { fetchContacts, reloadContacts, saveContact, createUid, createContact, savePhoto, fetchLayout, recomputeLayout, fetchFolders, setRoot } from './lib/api.js'
import GraphView from './components/GraphView.jsx'
import Sidebar from './components/Sidebar.jsx'
import DetailPanel from './components/DetailPanel.jsx'

const EMPTY_FILTERS = { hiddenCategories: [], collapseCategories: false, requireAllCategoriesVisible: false, onlyOwnedCompanies: false }

export default function App () {
  const [contacts, setContacts] = useState([])
  const [positions, setPositions] = useState(null)
  const [folders, setFolders] = useState(null)
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [search, setSearch] = useState('')
  const [showHiddenVcfs, setShowHiddenVcfs] = useState(false)
  const [selected, setSelected] = useState(null)
  const [focus, setFocus] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [callSessionActive, setCallSessionActive] = useState(false)
  const [hover, setHover] = useState(null) // { data, pos }
  const [hoverXY, setHoverXY] = useState(null) // clamped position for the hover card
  const hoverCardRef = useRef(null)

  // Keep the hover card inside the graph panel: flip left/up when it would
  // overflow, then clamp. Runs before paint so the card never visibly jumps.
  useLayoutEffect(() => {
    const el = hoverCardRef.current
    if (!hover || !el) {
      setHoverXY(null)
      return
    }
    const parent = el.offsetParent || el.parentElement
    const pad = 8
    const off = 12
    const cw = parent?.clientWidth || window.innerWidth
    const ch = parent?.clientHeight || window.innerHeight
    const w = el.offsetWidth
    const h = el.offsetHeight
    let x = hover.pos.x + off
    let y = hover.pos.y + off
    if (x + w + pad > cw) x = hover.pos.x - off - w
    if (y + h + pad > ch) y = hover.pos.y - off - h
    x = Math.max(pad, Math.min(x, cw - w - pad))
    y = Math.max(pad, Math.min(y, ch - h - pad))
    setHoverXY(prev => (prev && prev.x === x && prev.y === y ? prev : { x, y }))
  }, [hover])

  const actionsRef = useRef(null)
  const focusNonce = useRef(0)
  const loadIdRef = useRef(0)

  const load = useCallback(async ({ rescan = true } = {}) => {
    const myId = ++loadIdRef.current
    setLoading(true)
    try {
      if (rescan) await reloadContacts()
      if (myId !== loadIdRef.current) return
      const posPromise = fetchLayout()
      const foldersPromise = fetchFolders()
      const chunkSize = 2000
      let offset = 0
      let all = []
      // D3: chunked loading for large datasets
      while (true) {
        if (myId !== loadIdRef.current) return
        const chunk = await fetchContacts({ compact: true, offset, limit: chunkSize, includeHidden: showHiddenVcfs })
        if (myId !== loadIdRef.current) return
        if (!Array.isArray(chunk) || chunk.length === 0) break
        all = all.concat(chunk)
        setContacts([...all])
        if (chunk.length < chunkSize) break
        offset += chunkSize
        if (offset > 200000) break // safety guard
      }
      const pos = await posPromise
      const foldersData = await foldersPromise
      if (myId !== loadIdRef.current) return
      setPositions(pos)
      setFolders(foldersData)
      setError(null)
    } catch (e) {
      if (myId === loadIdRef.current) setError('Failed to load contacts: ' + e.message)
    } finally {
      if (myId === loadIdRef.current) setLoading(false)
    }
  }, [showHiddenVcfs])

  useEffect(() => { load() }, [load])

  const graph = useMemo(() => buildGraph(contacts), [contacts])

  useEffect(() => {
    const ping = () => fetch('/api/heartbeat', { method: 'POST', keepalive: true }).catch(() => {})
    ping()
    const t = setInterval(ping, 5000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!selected) return
    const ok =
      (selected.kind === 'person' && graph.contactById.has(selected.personId)) ||
      ((selected.kind === 'category' || selected.kind === 'subcategory' || selected.kind === 'subsubcategory') && graph.categoryById.has(selected.id))
    if (!ok) setSelected(null)
  }, [graph]) // eslint-disable-line react-hooks/exhaustive-deps

  const expandCategoryIds = ids => {
    const out = new Set()
    for (const id of ids || []) {
      const target = graph.categoryById.get(id)
      const targetPath = target?.fullPath || target?.fullName || target?.name || ''
      let matched = false
      for (const c of graph.categories || []) {
        const p = c.fullPath || c.fullName || c.name || ''
        const isMatch = p === targetPath || (targetPath && p.startsWith(targetPath + '.'))
        if (isMatch) { out.add(c.id); matched = true }
      }
      if (!matched) out.add(id)
    }
    return out
  }

  const toggleCategory = id => {
    const ids = [...expandCategoryIds([id])]
    setFilters(f => {
      const hidden = new Set(f.hiddenCategories || [])
      const shouldEnable = hidden.has(id)
      if (shouldEnable) ids.forEach(x => hidden.delete(x))
      else ids.forEach(x => hidden.add(x))
      return { ...f, hiddenCategories: [...hidden] }
    })
  }



  const disableAllCategories = () =>
    setFilters(f => ({ ...f, hiddenCategories: graph.categories.map(c => c.id) }))

  const enableAllCategories = () =>
    setFilters(f => ({ ...f, hiddenCategories: [] }))

  const setCollapse = v => setFilters(f => ({ ...f, collapseCategories: v }))
  const setRequireAllCategoriesVisible = v => setFilters(f => ({ ...f, requireAllCategoriesVisible: v }))
  const setOnlyOwnedCompanies = v => setFilters(f => ({ ...f, onlyOwnedCompanies: v }))

  const focusPerson = contact => {
    if (!contact) return
    const cid = contact.uid || contact.id
    if (!cid) return
    focusNonce.current += 1
    setSelected({ kind: 'person', id: 'p:' + cid, personId: cid })
    setFocus({ id: 'p:' + cid, nonce: focusNonce.current })
  }

  const onNodeSelect = data => setSelected(data ? { ...data } : null)

  const selectPersonById = useCallback(id => {
    const c = contacts.find(x => (x.uid || x.id) === id)
    if (c) focusPerson(c)
  }, [contacts])

  const onSaveContact = useCallback(async (updated, originalId) => {
    setSaving(true)
    const oldId = originalId || updated?.uid || updated?.id
    try {
      const saved = await saveContact(updated, oldId)
      const newId = saved?.uid || saved?.id
      if (newId && oldId && newId !== oldId) {
        setContacts(prev => prev.map(c => (c.uid === oldId || c.id === oldId) ? saved : c))
        setPositions(prev => {
          if (!prev || prev[oldId] === undefined) return prev
          const next = { ...prev }
          next[newId] = prev[oldId]
          delete next[oldId]
          return next
        })
        setSelected(s => {
          if (!s || (s.personId !== oldId && s.id !== 'p:' + oldId)) return s
          return { ...s, personId: newId, id: 'p:' + newId }
        })
      } else {
        setContacts(prev => prev.map(c => (c.uid === saved.uid || c.id === saved.id) ? saved : c))
        setSelected(s => s ? { ...s } : s)
      }
      setError(null)
      return saved
    } catch (e) {
      setError('Save failed: ' + e.message)
      throw e
    } finally {
      setSaving(false)
    }
  }, [])

  // Replaces a contact's photo. The saved card is merged back so the detail
  // avatar and the graph thumbnail pick up the new versioned photo URL.
  const onSavePhoto = useCallback(async (contactId, photo) => {
    const saved = await savePhoto(contactId, photo)
    setContacts(prev => prev.map(c => (c.uid === saved.uid || c.id === saved.id) ? { ...c, ...saved } : c))
    setError(null)
    return saved
  }, [])

  const onContactUpdated = useCallback((saved, originalId) => {
    if (!saved) return
    const oldId = originalId || saved?.uid || saved?.id
    const newId = saved?.uid || saved?.id
    if (newId && oldId && newId !== oldId) {
      setContacts(prev => prev.map(c => (c.uid === oldId || c.id === oldId) ? { ...c, ...saved } : c))
      setPositions(prev => {
        if (!prev || prev[oldId] === undefined) return prev
        const next = { ...prev }
        next[newId] = prev[oldId]
        delete next[oldId]
        return next
      })
      setSelected(s => {
        if (!s || (s.personId !== oldId && s.id !== 'p:' + oldId)) return s
        return { ...s, personId: newId, id: 'p:' + newId }
      })
    } else {
      setContacts(prev => prev.map(c => (c.uid === saved.uid || c.id === saved.id) ? { ...c, ...saved } : c))
    }
    setError(null)
  }, [])

  const onContactRemoved = useCallback((id) => {
    if (!id) return
    setContacts(prev => prev.filter(c => (c.uid || c.id) !== id))
    setSelected(null)
    setError(null)
  }, [])

  // Adds a UID to a vCard that has none. The backend writes only the UID line,
  // so the contact's identity (and layout key) changes from filename to UUID.
  const onCreateUid = useCallback(async (contactId) => {
    try {
      const saved = await createUid(contactId)
      if (saved?.uid && saved.uid !== contactId) {
        setContacts(prev => prev.map(c => (c.uid === contactId || c.id === contactId) ? saved : c))
        setPositions(prev => {
          if (!prev || prev[contactId] === undefined) return prev
          const next = { ...prev }
          next[saved.uid] = prev[contactId]
          delete next[contactId]
          return next
        })
        setSelected(s => {
          if (!s || (s.personId !== contactId && s.id !== 'p:' + contactId)) return s
          return { ...s, personId: saved.uid, id: 'p:' + saved.uid }
        })
      }
      setError(saved?.attachment_move_conflict || null)
      return saved
    } catch (e) {
      setError('UID creation failed: ' + e.message)
      throw e
    }
  }, [])

  // Creates a card, reloads the vault (so the layout recomputes for the new
  // node) and centres it. The detail panel opens on the new person.
  const onCreateContact = async (fields) => {
    try {
      const saved = await createContact(fields)
      await load()
      focusPerson(saved)
      setError(null)
      return saved
    } catch (e) {
      setError('Create failed: ' + e.message)
      throw e
    }
  }

  // Switches the scanned folder; POST /api/root already rescanned, so skip the
  // extra /api/reload and just re-page contacts + layout + folders.
  const onSelectFolder = async path => {
    if (!folders || path === folders.root) return
    setLoading(true)
    try {
      await setRoot(path)
      await load({ rescan: false })
    } catch (e) {
      setError('Folder switch failed: ' + e.message)
      await load()
    }
  }

  const onDragOver = e => {
    e.preventDefault()
    if ([...e.dataTransfer.types].includes('Files')) setDragging(true)
  }
  const onDragLeave = e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false)
  }
  const onDrop = e => {
    e.preventDefault()
    setDragging(false)
  }

  return (
    <div className="app" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <Sidebar
        stats={graph.stats}
        categories={graph.categories}
        filters={filters}
        onToggleCategory={toggleCategory}
        onDisableAllCategories={disableAllCategories}
        onEnableAllCategories={enableAllCategories}
        onCollapseChange={setCollapse}
        onRequireAllCategoriesVisibleChange={setRequireAllCategoriesVisible}
        onOnlyOwnedCompaniesChange={setOnlyOwnedCompanies}
        search={search}
        onSearchChange={setSearch}
        showHiddenVcfs={showHiddenVcfs}
        onToggleShowHiddenVcfs={() => setShowHiddenVcfs(v => !v)}
        onRelayout={async () => { try { const pos = await recomputeLayout(); setPositions(pos) } catch(e){} ; actionsRef.current?.relayout() }}
        onFit={() => actionsRef.current?.fit()}
        onReload={() => load()}
        onCreateContact={onCreateContact}
        folders={folders}
        onSelectFolder={onSelectFolder}
        hasData={contacts.length > 0}
        error={error}
        loading={loading}
        callSessionActive={callSessionActive}
        onCallSessionChange={setCallSessionActive}
        contacts={contacts}
        onSelectPerson={selectPersonById}
      />

      <main className="main">
        {loading && <div className="loading">Loading contacts…</div>}
        <GraphView
          nodes={graph.nodes}
          edges={graph.edges}
          filters={filters}
          search={search}
          selected={selected}
          onSelect={onNodeSelect}
          focus={focus}
          actionsRef={actionsRef}
          positions={positions}
          onHover={(data, pos) => setHover(data && pos ? { data, pos } : null)}
        />

        {!loading && contacts.length === 0 && (
          <div className="empty">
            <div className="empty-card">
              <div className="empty-icon">🗂️</div>
              <h2>No contacts found</h2>
              <p>Put .vcf files in {folders?.root || 'the vault'} and reload.</p>
              <button className="btn primary" onClick={load}>Reload</button>
            </div>
          </div>
        )}

        {dragging && (
          <div className="drop-overlay">
            <div>⬇&nbsp; (drag disabled in server mode)</div>
          </div>
        )}

        {contacts.length > 0 && (
          <div className="legend">
            <span><i className="dot person" /> person</span>
            <span><i className="dot category" /> category</span>
            <span className="muted">click a node for details · hover to highlight connections</span>
          </div>
        )}

        {hover && (
          <div
            className="hover-card"
            ref={hoverCardRef}
            style={{
              left: (hoverXY ? hoverXY.x : hover.pos.x + 12),
              top: (hoverXY ? hoverXY.y : hover.pos.y + 12)
            }}
          >
            {hover.data.kind === 'person' && hover.data.contact && (
              <>
                {hover.data.photo && <img src={hover.data.photo} alt="" className="hc-photo" />}
                <div className="hc-name">{hover.data.contact.name}{hover.data.contact.nickname ? ` (${hover.data.contact.nickname})` : ''}</div>
                <div className="hc-sub">{[hover.data.contact.title, hover.data.contact.org].filter(Boolean).join(' · ')}</div>
                {hover.data.contact.emails?.[0] && <div className="hc-line">{hover.data.contact.emails[0].value}</div>}
                {hover.data.contact.phones?.[0] && <div className="hc-line">{hover.data.contact.phones[0].value}</div>}
                {hover.data.contact.categories?.length > 0 && (
                  <div className="hc-tags">{hover.data.contact.categories.join(', ')}</div>
                )}
              </>
            )}
            {hover.data.kind === 'category' && (
              <>
                <div className="hc-name"># {hover.data.name || hover.data.label}</div>
                <div className="hc-sub">{hover.data.members?.length || 0} contacts</div>
              </>
            )}
          </div>
        )}

        <DetailPanel
          selected={selected}
          graph={graph}
          onClose={() => setSelected(null)}
          onFocusPerson={focusPerson}
          onSave={onSaveContact}
          onSavePhoto={onSavePhoto}
          onCreateUid={onCreateUid}
          onContactUpdated={onContactUpdated}
          onContactRemoved={onContactRemoved}
          saving={saving}
          callSessionActive={callSessionActive}
          onCallSessionChange={setCallSessionActive}
          showHiddenVcfs={showHiddenVcfs}
        />
      </main>
    </div>
  )
}
