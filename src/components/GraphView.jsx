import { useEffect, useRef } from 'react'
import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'

cytoscape.use(fcose)

const LAYOUT = {
  name: 'fcose',
  animate: false,
  quality: 'default',
  padding: 40,
  nodeSeparation: 70,
  idealEdgeLength: () => 80,
  nodeRepulsion: 4500,
  randomize: true,
  numIter: 1200
}

const CACHE_KEY = 'vcf-graph-positions-v1'
function loadCachedPositions() {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    return JSON.parse(raw)
  } catch { return null }
}
function saveCachedPositions(cy) {
  try {
    const pos = {}
    cy.nodes().forEach(n => { const p = n.position(); pos[n.id()] = { x: p.x, y: p.y } })
    localStorage.setItem(CACHE_KEY, JSON.stringify(pos))
  } catch {}
}

export default function GraphView ({ elements, filters, search, selected, onSelect, focus, actionsRef, onHover, theme = 'dark' }) {
  const boxRef = useRef(null)
  const cyRef = useRef(null)
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const filtersRef = useRef(filters)
  filtersRef.current = filters
  const searchRef = useRef(search)
  searchRef.current = search
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const prevSelRef = useRef(null)

  useEffect(() => {
    if (!boxRef.current || !elements || !elements.length) return

    const dark = theme === 'dark'
    const labelColor = dark ? '#aebac6' : '#2a3545'
    const borderNode = dark ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.18)'
    const borderCat = dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.25)'

    const STYLES = [
      {
        selector: 'node',
        style: {
          label: 'data(label)',
          color: labelColor,
          'font-size': 11,
          'font-family': 'Inter, Segoe UI, system-ui, sans-serif',
          'text-valign': 'top',
          'text-halign': 'center',
          'text-margin-y': 7,
          'text-wrap': 'ellipsis',
          'text-max-width': 130,
          'background-color': 'data(color)',
          'border-width': 1.5,
          'border-color': borderNode,
          'overlay-opacity': 0,
          'transition-property': 'opacity',
          'transition-duration': '150ms'
        }
      },
      {
        selector: 'node[kind = "person"]',
        style: {
          shape: 'ellipse',
          width: 34,
          height: 34,
          'background-image': 'data(photo)',
          'background-fit': 'cover',
          'background-clip': 'node'
        }
      },
      {
        selector: 'node[kind = "person"][standalone]',
        style: {
          'border-style': 'dashed',
          'border-color': '#ffd166'
        }
      },
      {
        selector: 'node[kind = "category"], node[kind = "subcategory"], node[kind = "subsubcategory"]',
        style: {
          shape: 'round-rectangle',
          'font-weight': 600,
          'border-width': 2,
          'border-color': borderCat,
          'background-opacity': 0.15,
          'font-size': 11
        }
      },
      {
        selector: 'node[kind = "category"]',
        style: { width: 50, height: 50, 'font-weight': 700, 'font-size': 12, 'z-index': 1, 'z-compound-depth': 'top' }
      },
      {
        selector: 'node[kind = "subcategory"]',
        style: { width: 36, height: 36, 'font-size': 10, 'z-index': 2, 'z-compound-depth': 'top' }
      },
      {
        selector: 'node[kind = "subsubcategory"]',
        style: { width: 26, height: 26, 'font-size': 9, 'z-index': 3, 'z-compound-depth': 'top' }
      },
      {
        selector: 'node:parent',
        style: {
          'background-opacity': 0.08,
          'border-width': 2,
          'border-style': 'solid',
          'padding': 15,
          shape: 'round-rectangle',
          'z-index': 0
        }
      },
      {
        selector: 'edge',
        style: {
          width: 1.5,
          'curve-style': 'haystack',
          'haystack-radius': 0.4,
          'line-color': 'data(color)',
          'line-opacity': 0.4,
          'overlay-opacity': 0,
          'transition-property': 'opacity',
          'transition-duration': '150ms'
        }
      },
      { selector: '.dim-hover', style: { opacity: 0.12 } },
      { selector: '.q-dim', style: { opacity: 0.15 } },
      { selector: 'node.hovered', style: { 'border-width': 4, 'border-color': '#ffd166' } },
      { selector: 'node.sel', style: { 'border-width': 4, 'border-color': '#ffd166' } },
      { selector: 'node.q-hit', style: { 'border-width': 3, 'border-color': '#7dd87d' } },
      {
        selector: 'node[kind = "category"].sel, node[kind = "subcategory"].sel, node[kind = "subsubcategory"].sel',
        style: { 'background-color': '#ffd166', 'border-color': '#ffd166', 'border-width': 4, color: '#1a2330', 'background-opacity': 1 }
      }
    ]

    const cached = loadCachedPositions()
    const hasCache = cached && elements.every(el => !el.data || !el.data.id || cached[el.data.id])
    const layoutOpts = hasCache
      ? { name: 'preset', positions: (n) => cached[n.id()] || { x: 0, y: 0 }, fit: true, padding: 40 }
      : LAYOUT

    const cy = cytoscape({
      container: boxRef.current,
      elements,
      style: STYLES,
      wheelSensitivity: 0.2,
      layout: layoutOpts
    })
    cyRef.current = cy

    // Save positions after layout
    cy.one('layoutstop', () => { saveCachedPositions(cy) })

    cy.on('tap', 'node', e => onSelectRef.current(e.target.data()))
    cy.on('tap', e => { if (e.target === cy) onSelectRef.current(null) })
    cy.on('mouseover', 'node', e => {
      const n = e.target
      cy.batch(() => {
        cy.elements().addClass('dim-hover')
        n.closedNeighborhood().removeClass('dim-hover')
        n.addClass('hovered')
      })
      if (onHoverRef.current) onHoverRef.current(n.data(), n.renderedPosition())
    })
    cy.on('mouseout', 'node', () => {
      cy.batch(() => {
        cy.elements().removeClass('dim-hover')
        cy.nodes().removeClass('hovered')
      })
      if (onHoverRef.current) onHoverRef.current(null, null)
    })

    // Double-click to collapse/expand compound nodes
    cy.on('dbltap', 'node', e => {
      const n = e.target
      const d = n.data()
      if (d.kind === 'person') return
      const desc = n.descendants()
      if (!desc.length) return
      const currentlyHidden = desc.every(x => x.style('display') === 'none')
      cy.batch(() => {
        desc.forEach(x => x.style('display', currentlyHidden ? 'element' : 'none'))
        cy.edges().forEach(ed => {
          const srcHidden = ed.source().style('display') === 'none'
          const tgtHidden = ed.target().style('display') === 'none'
          ed.style('display', (srcHidden || tgtHidden) ? 'none' : 'element')
        })
      })
    })

    if (actionsRef) {
      actionsRef.current = {
        relayout: () => { try { localStorage.removeItem(CACHE_KEY) } catch {} cy.layout({ ...LAYOUT, randomize: true }).run() },
        fit: () => cy.fit(undefined, 40)
      }
    }

    // LOD
    const applyLOD = () => {
      const z = cy.zoom()
      cy.batch(() => {
        if (z < 0.3) {
          cy.nodes().style('label', '')
          cy.edges().style('display', 'none')
        } else if (z < 0.7) {
          cy.nodes().style('label', 'data(label)')
          cy.edges().style('display', 'none')
        } else {
          cy.nodes().style('label', 'data(label)')
          cy.edges().style('display', 'element')
        }
      })
    }
    const applyCull = () => {
      const ext = cy.extent()
      const margin = 100 / cy.zoom()
      cy.batch(() => {
        cy.nodes().forEach(n => {
          const p = n.position()
          const visible = p.x >= ext.x1 - margin && p.x <= ext.x2 + margin &&
                          p.y >= ext.y1 - margin && p.y <= ext.y2 + margin
          n.style('display', visible ? 'element' : 'none')
        })
      })
    }
    cy.on('zoom', applyLOD)
    cy.on('pan', applyCull)
    cy.on('zoom', applyCull)
    applyLOD()
    applyCull()

    // Selection handling with imperative yellow highlight
    const prevSelRef = { current: null }
    const handleSelect = (selected) => {
      if (prevSelRef.current) {
        const prev = cy.$id(prevSelRef.current)
        if (prev.nonempty()) {
          prev.removeStyle('background-color')
          prev.removeStyle('border-color')
          prev.removeStyle('border-width')
          prev.removeStyle('background-opacity')
          prev.removeStyle('color')
        }
        prevSelRef.current = null
      }
      cy.elements().removeClass('sel sel-dim')
      if (selected?.id) {
        let node = cy.$id(selected.id)
        if (node.empty()) {
          node = cy.nodes().filter(n => n.id() === selected.id)
        }
        if (node.nonempty()) {
          const isCat = node.data('kind') === 'category' || node.data('kind') === 'subcategory' || node.data('kind') === 'subsubcategory'
          cy.elements().not(node).not(node.closedNeighborhood()).addClass('sel-dim')
          node.addClass('sel')
          node.removeClass('sel-dim')
          if (isCat) {
            node.style('background-color', '#ffd166')
            node.style('border-color', '#ffd166')
            node.style('border-width', 4)
            node.style('background-opacity', 1)
            node.style('color', '#1a2330')
          } else {
            node.style('border-color', '#ffd166')
            node.style('border-width', 4)
          }
          cy.resize()
          prevSelRef.current = selected.id
        }
      }
    }

    // Apply initial selection
    if (selectedRef.current?.id) {
      handleSelect(selectedRef.current)
    }

    // Watch for selection changes
    // (handled by parent via onSelect, but we also need to react to selected prop changes)
    // We'll use a polling approach via the selected prop passed in

    const ro = new ResizeObserver(() => cy.resize())
    ro.observe(boxRef.current)

    return () => {
      ro.disconnect()
      cy.off('zoom', applyLOD)
      cy.off('pan', applyCull)
      cy.off('zoom', applyCull)
      cy.destroy()
      cyRef.current = null
      if (actionsRef) actionsRef.current = null
    }
  }, [elements, theme]) // eslint-disable-line react-hooks/exhaustive-deps

  // React to selected prop changes
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    // Re-run selection highlight
    cy.elements().removeClass('sel sel-dim')
    if (prevSelRef && prevSelRef.current) {
      const prev = cy.$id(prevSelRef.current)
      if (prev.nonempty()) {
        prev.removeStyle('background-color')
        prev.removeStyle('border-color')
        prev.removeStyle('border-width')
        prev.removeStyle('background-opacity')
        prev.removeStyle('color')
      }
    }
    prevSelRef.current = null
    if (selected?.id) {
      let node = cy.$id(selected.id)
      if (node.empty()) node = cy.nodes().filter(n => n.id() === selected.id)
      if (node.nonempty()) {
        const isCat = node.data('kind') === 'category' || node.data('kind') === 'subcategory' || node.data('kind') === 'subsubcategory'
        cy.elements().not(node).not(node.closedNeighborhood()).addClass('sel-dim')
        node.addClass('sel')
        node.removeClass('sel-dim')
        if (isCat) {
          node.style('background-color', '#ffd166')
          node.style('border-color', '#ffd166')
          node.style('border-width', 4)
          node.style('background-opacity', 1)
          node.style('color', '#1a2330')
        } else {
          node.style('border-color', '#ffd166')
          node.style('border-width', 4)
        }
        cy.resize()
        prevSelRef.current = selected.id
      }
    }
  }, [selected])

  // Apply search
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const query = String(search || '').trim().toLowerCase()
    cy.batch(() => {
      cy.elements().removeClass('q-hit q-dim')
      if (!query) return
      const hits = cy.nodes().filter(n => {
        const d = n.data()
        const hay = (d.kind === 'person'
          ? (d.label || '') + ' ' + (d.contact?.org || '') + ' ' + (d.contact?.title || '') + ' ' + (d.contact?.nickname || '') + ' ' + (d.contact?.categories || []).join(' ')
          : (d.name || d.label || '') + ' ' + (d.path || '')).toLowerCase()
        return hay.includes(query)
      })
      hits.addClass('q-hit')
      cy.elements().not(hits.closedNeighborhood()).addClass('q-dim')
    })
  }, [search])

  // Apply visibility filters
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const hidden = new Set(filters?.hiddenCategories || [])
    const collapse = filters?.collapseCategories
    cy.batch(() => {
      cy.nodes().forEach(n => {
        const d = n.data()
        let show = true
        if (d.kind === 'category' || d.kind === 'subcategory' || d.kind === 'subsubcategory') {
          show = !hidden.has(d.id)
        } else {
          show = !(d.tags || []).some(id => hidden.has(id))
          if (show && collapse && (d.tags || []).length) show = false
        }
        n.style('display', show ? 'element' : 'none')
      })
      cy.edges().forEach(e => {
        const visible = e.source().style('display') !== 'none' && e.target().style('display') !== 'none'
        e.style('display', visible ? 'element' : 'none')
      })
    })
  }, [filters])

  // Focus
  useEffect(() => {
    const cy = cyRef.current
    if (!cy || !focus?.id) return
    const el = cy.$id(focus.id)
    if (el.nonempty()) {
      el.removeClass('dim-hover')
      if (cy.zoom() < 0.7) cy.zoom(0.9)
      cy.center(el)
    }
  }, [focus])

  // Hover for tooltip
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.on('mouseover', 'node', e => {
      const n = e.target
      cy.batch(() => {
        cy.elements().addClass('dim-hover')
        n.closedNeighborhood().removeClass('dim-hover')
        n.addClass('hovered')
      })
      if (onHoverRef.current) onHoverRef.current(n.data(), n.renderedPosition())
    })
    cy.on('mouseout', 'node', () => {
      cy.batch(() => {
        cy.elements().removeClass('dim-hover')
        cy.nodes().removeClass('hovered')
      })
      if (onHoverRef.current) onHoverRef.current(null, null)
    })
    return () => {
      cy.off('mouseover', 'node')
      cy.off('mouseout', 'node')
    }
  }, [])

  // Tap handlers
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.on('tap', 'node', e => onSelectRef.current(e.target.data()))
    cy.on('tap', e => { if (e.target === cy) onSelectRef.current(null) })
    return () => {
      cy.off('tap', 'node')
      cy.off('tap')
    }
  }, [])

  // Double-click collapse
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.on('dbltap', 'node', e => {
      const n = e.target
      const d = n.data()
      if (d.kind === 'person') return
      const desc = n.descendants()
      if (!desc.length) return
      const currentlyHidden = desc.every(x => x.style('display') === 'none')
      cy.batch(() => {
        desc.forEach(x => x.style('display', currentlyHidden ? 'element' : 'none'))
        cy.edges().forEach(ed => {
          const srcHidden = ed.source().style('display') === 'none'
          const tgtHidden = ed.target().style('display') === 'none'
          ed.style('display', (srcHidden || tgtHidden) ? 'none' : 'element')
        })
      })
    })
    return () => { cy.off('dbltap', 'node') }
  }, [])

  return <div className="graph-box" ref={boxRef} />
}
