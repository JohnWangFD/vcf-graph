import { useEffect, useRef } from 'react'
import Graph from 'graphology'
import Sigma from 'sigma'
import { sdfCircle, sdfSquare, layerFill } from 'sigma/rendering'

function nodeSize(kind) {
  if (kind === 'category') return 22
  if (kind === 'subcategory') return 17
  if (kind === 'subsubcategory') return 13
  return 10
}

function isCategoryKind(kind) {
  return kind === 'category' || kind === 'subcategory' || kind === 'subsubcategory'
}

function buildSpatialIndex(graph, cellSize = 120) {
  const cells = new Map()
  const ids = []
  if (!graph) return { cells, cellSize, ids }
  graph.forEachNode((id, attr) => {
    if (attr.hidden) return
    ids.push(id)
    const cx = Math.floor(attr.x / cellSize)
    const cy = Math.floor(attr.y / cellSize)
    const key = cx + ',' + cy
    let arr = cells.get(key)
    if (!arr) { arr = []; cells.set(key, arr) }
    arr.push(id)
  })
  return { cells, cellSize, ids }
}

function querySpatialIndex(index, bbox) {
  if (!index) return []
  const { cells, cellSize } = index
  const minX = Math.floor(bbox.x0 / cellSize)
  const maxX = Math.floor(bbox.x1 / cellSize)
  const minY = Math.floor(bbox.y0 / cellSize)
  const maxY = Math.floor(bbox.y1 / cellSize)
  const out = []
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const arr = cells.get(x + ',' + y)
      if (arr) for (let i = 0; i < arr.length; i++) out.push(arr[i])
    }
  }
  return out
}

export default function GraphView({
  elements, nodes, edges, positions, filters, search, selected,
  onSelect, focus, actionsRef, onHover, theme = 'dark'
}) {
  const boxRef = useRef(null)
  const overlayRef = useRef(null)
  const sigmaRef = useRef(null)
  const graphRef = useRef(null)
  const imageCacheRef = useRef(new Map())
  const spatialRef = useRef(null)
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover

  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const searchRef = useRef(search)
  searchRef.current = search
  const filtersRef = useRef(filters)
  filtersRef.current = filters
  const hoverRef = useRef(null)
  const draggedRef = useRef(null)
  const isDraggingRef = useRef(false)

  // Build source arrays from either nodes/edges or elements
  const source = useRef({ nodes: [], edges: [] })
  if (nodes && edges) {
    source.current = { nodes, edges }
  } else if (elements) {
    const ns = []
    const es = []
    for (const el of elements) {
      const d = el.data
      if (!d) continue
      if (d.source && d.target) es.push(d)
      else ns.push(d)
    }
    source.current = { nodes: ns, edges: es }
  }

  // Create/recreate sigma when data/theme changes
  useEffect(() => {
    const container = boxRef.current
    const srcNodes = source.current.nodes
    const srcEdges = source.current.edges
    if (!container || !srcNodes.length) return

    // Destroy previous
    if (sigmaRef.current) {
      try { sigmaRef.current.kill() } catch {}
      sigmaRef.current = null
      graphRef.current = null
    }

    const dark = theme === 'dark'
    const labelColor = dark ? '#c9d5e1' : '#243041'
    const dimColor = dark ? '#2a3442' : '#d7dee7'
    const edgeDefault = dark ? 'rgba(120,150,170,0.25)' : 'rgba(80,100,120,0.2)'

    const g = new Graph({ multi: false, type: 'undirected' })
    const pos = positions || {}

    for (const n of srcNodes) {
      const p = pos[n.id]
      const x = p ? p.x : (Math.random() - 0.5) * 1000
      const y = p ? p.y : (Math.random() - 0.5) * 1000
      g.addNode(n.id, {
        x, y,
        size: nodeSize(n.kind),
        color: n.color || '#888',
        label: n.label || n.name || n.id,
        kind: n.kind,
        level: n.level || 0,
        name: n.name || n.label || '',
        tags: n.tags || [],
        members: n.members || [],
        contact: n.contact || null,
        photo: n.photo || null,
        standalone: !!n.standalone,
        parent: n.parent || null,
        hidden: false,
        zIndex: 0,
        shape: isCategoryKind(n.kind) ? 'circle' : 'square'
      })
    }

    for (const e of srcEdges) {
      if (!g.hasNode(e.source) || !g.hasNode(e.target)) continue
      const id = e.id || `e:${e.source}:${e.target}`
      if (g.hasEdge(id)) continue
      try {
        g.addEdgeWithKey(id, e.source, e.target, {
          kind: e.kind || 'member',
          color: e.color || edgeDefault,
          size: e.kind === 'hierarchy' ? 1.2 : 0.8,
          hidden: false
        })
      } catch {}
    }

    graphRef.current = g
    spatialRef.current = buildSpatialIndex(g)

    const state = {
      hovered: null,
      hoveredNeighbors: new Set(),
      selected: selectedRef.current?.id || null,
      selectedNeighbors: new Set()
    }

    const computeNeighbors = (id) => {
      const s = new Set()
      if (!id || !g.hasNode(id)) return s
      s.add(id)
      g.forEachNeighbor(id, (nb) => s.add(nb))
      return s
    }
    state.selectedNeighbors = computeNeighbors(state.selected)

    const rr = { current: null }
    const renderer = new Sigma(g, container, {
      primitives: {
        nodes: {
          shapes: [sdfCircle(), sdfSquare()],
          layers: [layerFill()]
        }
      },
      renderLabels: true,
      renderEdgeLabels: false,
      labelDensity: 0.07,
      labelGridCellSize: 60,
      labelRenderedSizeThreshold: 6,
      zIndex: true,
      defaultNodeColor: '#888',
      defaultEdgeColor: edgeDefault,
      labelColor: { color: labelColor },
      edgeLabelColor: { color: labelColor },
      minCameraRatio: 0.02,
      maxCameraRatio: 10,
      nodeReducer: (node, data) => {
        const res = { ...data }
        const sel = state.selected
        const hov = state.hovered
        const q = String(searchRef.current || '').trim().toLowerCase()
        const f = filtersRef.current || {}
        const hiddenCats = new Set(f.hiddenCategories || [])
        const collapse = !!f.collapseCategories

        let visible = true
        if (isCategoryKind(res.kind)) {
          let cur = node
          while (cur && g.hasNode(cur)) {
            if (hiddenCats.has(cur)) { visible = false; break }
            cur = g.getNodeAttribute(cur, 'parent')
          }
        } else {
          const tags = res.tags || []
          const tagHidden = tags.some(t => {
            let cur = t
            while (cur && g.hasNode(cur)) {
              if (hiddenCats.has(cur)) return true
              cur = g.getNodeAttribute(cur, 'parent')
            }
            return false
          })
          if (tagHidden) visible = false
          if (visible && collapse && tags.length) visible = false
        }
        if (!visible) {
          res.hidden = true
          return res
        }
        res.hidden = false

        let dimBySearch = false
        let matchSearch = false
        if (q) {
          const contact = res.contact
          const hay = (res.kind === 'person'
            ? `${res.label || ''} ${res.org || contact?.org || ''} ${res.title || contact?.title || ''} ${res.nickname || contact?.nickname || ''} ${(res.categories || contact?.categories || []).join(' ')}`
            : `${res.name || res.label || ''} ${node}`
          ).toLowerCase()
          matchSearch = hay.includes(q)
          if (!matchSearch) dimBySearch = true
        }

        let dimByFocus = false
        const focusId = hov || sel
        const focusNeighbors = hov ? state.hoveredNeighbors : state.selectedNeighbors
        if (focusId && !focusNeighbors.has(node)) dimByFocus = true

        if (dimBySearch || dimByFocus) {
          res.color = dimColor
          res.label = ''
          res.zIndex = 0
        }

        // I3 LOD: at far zoom, hide non-focused person nodes for 100K readability
        const camRatio = rr.current ? rr.current.getCamera().ratio : 1
        if (camRatio > 2.3 && res.kind === 'person' && !matchSearch) {
          const focusId = hov || sel
          const focusNeighbors = hov ? state.hoveredNeighbors : state.selectedNeighbors
          if (!focusId || !focusNeighbors.has(node)) {
            res.hidden = true
            return res
          }
        }
        if (camRatio > 1.4) {
          res.label = ''
        }

        if (matchSearch) {
          res.color = '#7dd87d'
          res.zIndex = 2
        }

        if (hov && node === hov) {
          res.highlighted = true
          res.zIndex = 3
          res.size = (data.size || 5) * 1.3
        }

        if (sel && node === sel) {
          res.highlighted = true
          res.color = '#ffd166'
          res.zIndex = 4
          res.size = (data.size || 5) * 1.35
          if (isCategoryKind(res.kind)) {
            res.label = data.label
            res.forceLabel = true
          }
        }

        return res
      },
      edgeReducer: (edge, data) => {
        const res = { ...data }
        const r = rr.current
        if (!r) return res
        const gph = r.getGraph()
        const src = gph.source(edge)
        const tgt = gph.target(edge)
        const srcAttr = gph.getNodeAttributes(src)
        const tgtAttr = gph.getNodeAttributes(tgt)

        const f = filtersRef.current || {}
        const hiddenCats = new Set(f.hiddenCategories || [])
        const collapse = !!f.collapseCategories
        const nodeVisible = (id, attr) => {
          if (isCategoryKind(attr.kind)) {
            let cur = id
            while (cur && gph.hasNode(cur)) {
              if (hiddenCats.has(cur)) return false
              cur = gph.getNodeAttribute(cur, 'parent')
            }
            return true
          }
          const tags = attr.tags || []
          const tagHidden = tags.some(t => {
            let cur = t
            while (cur && gph.hasNode(cur)) {
              if (hiddenCats.has(cur)) return true
              cur = gph.getNodeAttribute(cur, 'parent')
            }
            return false
          })
          if (tagHidden) return false
          if (collapse && tags.length) return false
          return true
        }
        if (!nodeVisible(src, srcAttr) || !nodeVisible(tgt, tgtAttr)) {
          res.hidden = true
          return res
        }

        const focusId = state.hovered || state.selected
        const focusNeighbors = state.hovered ? state.hoveredNeighbors : state.selectedNeighbors
        if (focusId) {
          const inFocus = focusNeighbors.has(src) && focusNeighbors.has(tgt) && (src === focusId || tgt === focusId)
          if (!inFocus) {
            res.hidden = true
            return res
          }
          res.color = state.hovered ? '#ffd166' : '#7fb3ff'
          res.size = (data.size || 1) * 1.6
        } else {
          res.hidden = false
          const ratio = r.getCamera().ratio
          if (ratio > 1.8 && data.kind !== 'hierarchy') res.hidden = true
        }
        return res
      }
    })

    rr.current = renderer
    sigmaRef.current = renderer

    const setHovered = (nodeId) => {
      if (state.hovered === nodeId) return
      state.hovered = nodeId
      state.hoveredNeighbors = computeNeighbors(nodeId)
      renderer.refresh({ skipIndexation: true })
    }

    const setSelectedState = (nodeId) => {
      state.selected = nodeId
      state.selectedNeighbors = computeNeighbors(nodeId)
      renderer.refresh({ skipIndexation: true })
    }

    // Initial selected state
    if (selectedRef.current?.id && g.hasNode(selectedRef.current.id)) {
      setSelectedState(selectedRef.current.id)
    }

    renderer.on('enterNode', ({ node }) => {
      if (isDraggingRef.current) return
      setHovered(node)
      const attrs = g.getNodeAttributes(node)
      const nodePos = renderer.graphToViewport({ x: attrs.x, y: attrs.y })
      onHoverRef.current?.({
        id: node,
        kind: attrs.kind,
        label: attrs.label,
        name: attrs.name,
        members: attrs.members,
        contact: attrs.contact || { name: attrs.name || attrs.label, nickname: attrs.nickname, org: attrs.org, title: attrs.title, categories: attrs.categories || [], emails: [], phones: [] },
        contactId: attrs.contactId,
        photo: attrs.photo,
        org: attrs.org,
        title: attrs.title,
        nickname: attrs.nickname,
        categories: attrs.categories || []
      }, nodePos)
    })

    renderer.on('leaveNode', () => {
      if (isDraggingRef.current) return
      setHovered(null)
      onHoverRef.current?.(null, null)
    })

    renderer.on('clickNode', ({ node }) => {
      const attrs = g.getNodeAttributes(node)
      const payload = {
        id: node,
        kind: attrs.kind,
        label: attrs.label,
        name: attrs.name,
        members: attrs.members,
        contact: attrs.contact,
        contactId: attrs.contactId,
        photo: attrs.photo,
        tags: attrs.tags,
        personId: attrs.kind === 'person' ? (attrs.contactId || attrs.contact?.uid || attrs.contact?.id || node.replace(/^p:/, '')) : undefined
      }
      setSelectedState(node)
      onSelectRef.current?.(payload)
    })

    renderer.on('clickStage', () => {
      setSelectedState(null)
      onSelectRef.current?.(null)
      setHovered(null)
      onHoverRef.current?.(null, null)
    })

    const drawPhotos = () => {
      const overlay = overlayRef.current
      const r = rr.current
      if (!overlay || !r) return
      const container = boxRef.current
      if (!container) return
      const w = container.clientWidth
      const h = container.clientHeight
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w
        overlay.height = h
      }
      const ctx = overlay.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, w, h)

      const gph = r.getGraph()
      const cam = r.getCamera()
      const ratio = cam.ratio
      const showByZoom = ratio < 0.45
      const sel = state.selected
      const hov = state.hovered
      const maxDraw = 250
      let drawn = 0

      // Viewport bbox in graph coords
      const corners = [
        r.viewportToGraph({ x: -50, y: -50 }),
        r.viewportToGraph({ x: w + 50, y: -50 }),
        r.viewportToGraph({ x: w + 50, y: h + 50 }),
        r.viewportToGraph({ x: -50, y: h + 50 })
      ]
      const xs = corners.map(c => c.x), ys = corners.map(c => c.y)
      const bbox = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
      const idx = spatialRef.current
      let candidates = idx ? querySpatialIndex(idx, bbox) : []
      // Always include focused nodes
      const focusSet = new Set(candidates)
      if (sel && gph.hasNode(sel) && !focusSet.has(sel)) candidates.push(sel)
      if (hov && gph.hasNode(hov) && !focusSet.has(hov)) candidates.push(hov)

      for (const node of candidates) {
        if (drawn >= maxDraw) break
        if (!gph.hasNode(node)) continue
        const attr = gph.getNodeAttributes(node)
        if (attr.hidden) continue
        if (attr.kind !== 'person') continue
        const photo = attr.photo || attr.contact?.photo
        if (!photo) continue
        const isFocus = node === sel || node === hov
        if (!isFocus && !showByZoom) continue
        const vp = r.graphToViewport({ x: attr.x, y: attr.y })
        if (vp.x < -60 || vp.y < -60 || vp.x > w + 60 || vp.y > h + 60) continue
        const size = r.getNodeDisplayData(node)?.size || attr.size || 8
        const screenSize = Math.max(8, size / Math.max(ratio, 0.01))
        const r2 = screenSize * 0.95

        let img = imageCacheRef.current.get(photo)
        if (!img) {
          img = new Image()
          img.crossOrigin = 'anonymous'
          img.src = photo
          imageCacheRef.current.set(photo, img)
          img.onload = () => { try { r.refresh({ skipIndexation: true }) } catch {} }
          continue
        }
        if (!img.complete || !img.naturalWidth) continue

        ctx.save()
        ctx.beginPath()
        ctx.rect(vp.x - r2, vp.y - r2, r2 * 2, r2 * 2)
        ctx.closePath()
        ctx.clip()
        const iw = img.naturalWidth, ih = img.naturalHeight
        const side = Math.min(iw, ih)
        const sx = (iw - side) / 2
        const sy = (ih - side) / 2
        ctx.drawImage(img, sx, sy, side, side, vp.x - r2, vp.y - r2, r2 * 2, r2 * 2)
        ctx.restore()

        ctx.strokeStyle = node === sel ? '#ffd166' : (node === hov ? '#ffd166' : 'rgba(255,255,255,0.35)')
        ctx.lineWidth = (node === sel || node === hov) ? 2.5 : 1.5
        ctx.strokeRect(vp.x - r2, vp.y - r2, r2 * 2, r2 * 2)
        drawn++
      }
    }

    renderer.on('afterRender', drawPhotos)

    // Drag nodes
    renderer.on('downNode', (e) => {
      isDraggingRef.current = true
      draggedRef.current = e.node
      g.setNodeAttribute(e.node, 'highlighted', true)
      if (!renderer.getCustomBBox()) renderer.setCustomBBox(renderer.getBBox())
    })

    renderer.getMouseCaptor().on('mousemovebody', (e) => {
      if (!isDraggingRef.current || !draggedRef.current) return
      const pos = renderer.viewportToGraph(e)
      g.setNodeAttribute(draggedRef.current, 'x', pos.x)
      g.setNodeAttribute(draggedRef.current, 'y', pos.y)
      e.preventSigmaDefault()
      e.original.preventDefault()
      e.original.stopPropagation()
    })

    const endDrag = () => {
      if (draggedRef.current) {
        g.removeNodeAttribute(draggedRef.current, 'highlighted')
      }
      isDraggingRef.current = false
      draggedRef.current = null
    }
    renderer.getMouseCaptor().on('mouseup', endDrag)
    renderer.getMouseCaptor().on('mouseleave', endDrag)

    // LOD on camera move
    renderer.getCamera().on('updated', () => {
      renderer.refresh({ skipIndexation: true })
    })

    // expose for actions
    renderer.__setSelected = setSelectedState
    renderer.__setHovered = setHovered

    if (actionsRef) {
      actionsRef.current = {
        fit: () => {
          renderer.getCamera().animatedReset({ duration: 300 })
        },
        relayout: () => {
          renderer.getCamera().animatedReset({ duration: 300 })
          renderer.refresh()
        }
      }
    }

    const ro = new ResizeObserver(() => {
      try { renderer.refresh(); } catch {}
    })
    ro.observe(container)

    // Focus on selected
    if (selectedRef.current?.id && g.hasNode(selectedRef.current.id)) {
      const a = g.getNodeAttributes(selectedRef.current.id)
      renderer.getCamera().animate({ x: a.x, y: a.y, ratio: 0.5 }, { duration: 300 })
    }

    return () => {
      try { ro.disconnect() } catch {}
      try { renderer.kill() } catch {}
      sigmaRef.current = null
      graphRef.current = null
      if (actionsRef) actionsRef.current = null
    }
  }, [theme, elements, nodes, edges]) // eslint-disable-line react-hooks/exhaustive-deps

  // Apply position updates (recompute layout)
  useEffect(() => {
    const renderer = sigmaRef.current
    const g = graphRef.current
    if (!renderer || !g || !positions) return
    let changed = 0
    for (const [id, p] of Object.entries(positions)) {
      if (g.hasNode(id) && p && typeof p.x === 'number') {
        g.setNodeAttribute(id, 'x', p.x)
        g.setNodeAttribute(id, 'y', p.y)
        changed++
      }
    }
    if (changed) {
      spatialRef.current = buildSpatialIndex(g)
      renderer.refresh()
    }
  }, [positions])

  // Selection prop changes
  useEffect(() => {
    const renderer = sigmaRef.current
    const g = graphRef.current
    if (!renderer || !g) return
    const id = selected?.id || null
    if (renderer.__setSelected) renderer.__setSelected(id)
    if (id && g.hasNode(id)) {
      const a = g.getNodeAttributes(id)
      renderer.getCamera().animate({ x: a.x, y: a.y, ratio: Math.min(renderer.getCamera().ratio, 0.7) }, { duration: 250 })
    }
  }, [selected])

  // Search/filter changes -> refresh reducers
  useEffect(() => {
    const renderer = sigmaRef.current
    if (!renderer) return
    renderer.refresh({ skipIndexation: true })
  }, [search, filters])

  // Focus
  useEffect(() => {
    const renderer = sigmaRef.current
    const g = graphRef.current
    if (!renderer || !g || !focus?.id) return
    if (g.hasNode(focus.id)) {
      const a = g.getNodeAttributes(focus.id)
      renderer.getCamera().animate({ x: a.x, y: a.y, ratio: 0.4 }, { duration: 350 })
    }
  }, [focus])

  return (
    <div className="graph-box" style={{ position: 'absolute', inset: 0 }}>
      <div ref={boxRef} style={{ position: 'absolute', inset: 0 }} />
      <canvas ref={overlayRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
    </div>
  )
}