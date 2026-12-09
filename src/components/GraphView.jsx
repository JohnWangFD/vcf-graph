import { useEffect, useRef, useState } from 'react'

function nodeSize(kind) {
  if (kind === 'category') return 44
  if (kind === 'subcategory') return 34
  if (kind === 'subsubcategory') return 26
  return 20
}
function isCategoryKind(kind) {
  return kind === 'category' || kind === 'subcategory' || kind === 'subsubcategory'
}
function hexToRgba(hex, a = 1) {
  if (!hex) return [0.6,0.6,0.6,a]
  if (hex.startsWith('#')) {
    const h = hex.slice(1)
    const full = h.length === 3 ? h.split('').map(c=>c+c).join('') : h
    const n = parseInt(full, 16)
    return [((n>>16)&255)/255, ((n>>8)&255)/255, (n&255)/255, a]
  }
  // hsl() basic parse
  const m = hex.match(/hsla?\((\d+),\s*([\d.]+)%?,\s*([\d.]+)%?/)
  if (m) {
    const h = (+m[1])/360, s=(+m[2])/100, l=(+m[3])/100
    const q = l < 0.5 ? l*(1+s) : l+s-l*s
    const p = 2*l-q
    const f = t => { t=(t+1)%1; if(t<1/6) return p+(q-p)*6*t; if(t<1/2) return q; if(t<2/3) return p+(q-p)*(2/3-t)*6; return p }
    return [f(h+1/3), f(h), f(h-1/3), a]
  }
  return [0.6,0.6,0.6,a]
}

// Readable text colour for a fill: pick whichever ink has the better WCAG
// contrast, so both dark and pale category colours stay legible.
function srgbLuminance(hex) {
  const [r,g,b] = hexToRgba(hex, 1).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4))
  return 0.2126*r + 0.7152*g + 0.0722*b
}
function textOn(hex) {
  const fill = srgbLuminance(hex)
  const white = 1.05 / (fill + 0.05)
  const dark = (fill + 0.05) / (srgbLuminance('#0b1d17') + 0.05)
  return white >= dark ? '#ffffff' : '#0b1d17'
}

// Shrink the font (within reason) so a long name needs less truncation.
function fitFont(ctx, text, maxW, maxFs, minFs = 8) {
  let fs = maxFs
  ctx.font = `${fs}px Inter, Segoe UI, sans-serif`
  while (fs > minFs && ctx.measureText(String(text || '')).width > maxW) {
    fs = Math.max(minFs, fs - 0.5)
    ctx.font = `${fs}px Inter, Segoe UI, sans-serif`
  }
  return fs
}

// Truncate with an ellipsis so the text fits inside maxW at the current font.
function fitText(ctx, text, maxW) {
  const s = String(text || '')
  if (!s) return ''
  if (ctx.measureText(s).width <= maxW) return s
  let lo = 0, hi = s.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? s.slice(0, lo) + '…' : ''
}

function buildSpatialIndex(graph, cellSize = 120) {
  const cells = new Map()
  if (!graph) return { cells, cellSize }
  const iterate = (fn) => {
    if (graph.forEachNode) return graph.forEachNode(fn)
    if (graph.nodes && graph.nodes.forEach) return graph.nodes.forEach((attr, id) => fn(id, attr))
  }
  iterate((id, attr) => {
    if (!attr || attr.hidden) return
    const cx = Math.floor(attr.x / cellSize)
    const cy = Math.floor(attr.y / cellSize)
    const key = cx + ',' + cy
    let arr = cells.get(key)
    if (!arr) { arr = []; cells.set(key, arr) }
    arr.push(id)
  })
  return { cells, cellSize }
}
function querySpatialIndex(index, bbox) {
  if (!index) return []
  const { cells, cellSize } = index
  const minX = Math.floor(bbox.x0 / cellSize), maxX = Math.floor(bbox.x1 / cellSize)
  const minY = Math.floor(bbox.y0 / cellSize), maxY = Math.floor(bbox.y1 / cellSize)
  const out = []
  for (let x = minX; x <= maxX; x++) for (let y = minY; y <= maxY; y++) {
    const arr = cells.get(x + ',' + y)
    if (arr) for (const id of arr) out.push(id)
  }
  return out
}

function resolveCollisions(g, iterations = 3) {
  if (!g || !g.nodes) return
  const ids = Array.from(g.nodes.keys())
  for (let it = 0; it < iterations; it++) {
    const idx = buildSpatialIndex(g, 80)
    for (const id of ids) {
      const a = g.nodes.get(id); if (!a) continue
      // The renderer draws nodes at size * 2.2, so the visual radius is size * 1.1.
      const rA = (a.size || 20) * 1.1
      const span = rA + 80
      const bbox = { x0: a.x - span, x1: a.x + span, y0: a.y - span, y1: a.y + span }
      const near = querySpatialIndex(idx, bbox)
      for (const other of near) {
        if (other === id) continue
        const b = g.nodes.get(other); if (!b) continue
        const rB = (b.size || 20) * 1.1
        let dx = a.x - b.x, dy = a.y - b.y
        let dist = Math.hypot(dx, dy)
        const minDist = rA + rB + 6
        if (dist < minDist) {
          if (dist < 0.001) { dx = (Math.random()-0.5); dy = (Math.random()-0.5); dist = Math.hypot(dx,dy) || 1 }
          const push = (minDist - dist) / dist * 0.5
          a.x += dx * push; a.y += dy * push
          b.x -= dx * push; b.y -= dy * push
        }
      }
    }
  }
}

function createProgram(gl, vs, fs) {
  const compile = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s))
    return s
  }
  const p = gl.createProgram()
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs))
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs))
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p))
  return p
}

export default function GraphView({
  elements, nodes, edges, positions, filters, search, selected,
  onSelect, focus, actionsRef, onHover
}) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const [areaZoomMode, setAreaZoomMode] = useState(false)
  const areaZoomModeRef = useRef(false)
  useEffect(() => { areaZoomModeRef.current = areaZoomMode }, [areaZoomMode])
  const overlayRef = useRef(null)
  const glRef = useRef(null)
  const progRef = useRef(null)
  const edgeProgRef = useRef(null)
  const graphRef = useRef(null)
  const cameraRef = useRef({ x: 0, y: 0, ratio: 1 })
  const stateRef = useRef({ hovered: null, selected: null, selectedNeighbors: new Set(), hoveredNeighbors: new Set() })
  const spatialRef = useRef(null)
  const imageCacheRef = useRef(new Map())
  const fittedRef = useRef(false)
  const rafRef = useRef(0)
  const dragRef = useRef(null)
  const scheduleRef = useRef(null)

  const onSelectRef = useRef(onSelect); onSelectRef.current = onSelect
  const onHoverRef = useRef(onHover); onHoverRef.current = onHover
  const selectedRef = useRef(selected); selectedRef.current = selected
  const searchRef = useRef(search); searchRef.current = search
  const filtersRef = useRef(filters); filtersRef.current = filters

  // build graph data
  const source = useRef({ nodes: [], edges: [] })
  if (nodes && edges) source.current = { nodes, edges }
  else if (elements) {
    const ns=[], es=[]
    for (const el of elements) { const d=el.data; if(!d) continue; if(d.source&&d.target) es.push(d); else ns.push(d) }
    source.current = { nodes: ns, edges: es }
  }

  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current, overlay = overlayRef.current
    if (!wrap || !canvas) return
    const srcNodes = source.current.nodes, srcEdges = source.current.edges
    if (!srcNodes.length) return

    const gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false })
    if (!gl) { console.error('WebGL not available'); return }
    glRef.current = gl

    // Build internal graph
    const g = { nodes: new Map(), edges: [] }
    const pos = positions || {}
    for (const n of srcNodes) {
      // Backend layout keys persons by uid, the graph prefixes them with `p:`.
      const p = pos[n.id] || (n.contactId ? pos[n.contactId] : undefined)
      g.nodes.set(n.id, {
        ...n,
        x: p ? p.x : (Math.random()-0.5)*1000,
        y: p ? p.y : (Math.random()-0.5)*1000,
        size: nodeSize(n.kind),
      })
    }
    for (const e of srcEdges) {
      if (g.nodes.has(e.source) && g.nodes.has(e.target)) g.edges.push(e)
    }
    graphRef.current = g
    resolveCollisions(g, 4)
    spatialRef.current = buildSpatialIndex(g)

    // programs
    const vs = `
      attribute vec2 a_pos;
      attribute float a_size;
      attribute vec4 a_color;
      attribute float a_shape; // 0 circle, 1 square
      uniform vec2 u_res;
      uniform vec2 u_cam;
      uniform float u_ratio;
      varying vec4 v_color;
      varying float v_shape;
      void main() {
        vec2 p = (a_pos - u_cam) / u_ratio;
        vec2 clip = vec2(p.x / u_res.x, -p.y / u_res.y);
        gl_Position = vec4(clip, 0.0, 1.0);
        gl_PointSize = max(2.0, a_size / u_ratio);
        v_color = a_color;
        v_shape = a_shape;
      }`
    const fs = `
      precision mediump float;
      varying vec4 v_color;
      varying float v_shape;
      void main() {
        vec2 c = gl_PointCoord * 2.0 - 1.0;
        if (v_shape > 0.5) {
          // square
          if (abs(c.x) > 1.0 || abs(c.y) > 1.0) discard;
        } else {
          if (dot(c,c) > 1.0) discard;
        }
        gl_FragColor = v_color;
      }`
    const evs = `
      attribute vec2 a_pos;
      attribute vec4 a_color;
      uniform vec2 u_res;
      uniform vec2 u_cam;
      uniform float u_ratio;
      varying vec4 v_color;
      void main() {
        vec2 p = (a_pos - u_cam) / u_ratio;
        vec2 clip = vec2(p.x / u_res.x, -p.y / u_res.y);
        gl_Position = vec4(clip, 0.0, 1.0);
        v_color = a_color;
      }`
    const efs = `
      precision mediump float;
      varying vec4 v_color;
      void main() { gl_FragColor = v_color; }`
    const prog = createProgram(gl, vs, fs)
    const edgeProg = createProgram(gl, evs, efs)
    progRef.current = prog; edgeProgRef.current = edgeProg

    const a = {
      pos: gl.getAttribLocation(prog,'a_pos'),
      size: gl.getAttribLocation(prog,'a_size'),
      color: gl.getAttribLocation(prog,'a_color'),
      shape: gl.getAttribLocation(prog,'a_shape'),
      res: gl.getUniformLocation(prog,'u_res'),
      cam: gl.getUniformLocation(prog,'u_cam'),
      ratio: gl.getUniformLocation(prog,'u_ratio'),
    }
    const ea = {
      pos: gl.getAttribLocation(edgeProg,'a_pos'),
      color: gl.getAttribLocation(edgeProg,'a_color'),
      res: gl.getUniformLocation(edgeProg,'u_res'),
      cam: gl.getUniformLocation(edgeProg,'u_cam'),
      ratio: gl.getUniformLocation(edgeProg,'u_ratio'),
    }

    const nodeBuf = gl.createBuffer()
    const edgeBuf = gl.createBuffer()

    const state = stateRef.current
    const cam = cameraRef.current

    let lastW = 0, lastH = 0
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = wrap.clientWidth, h = wrap.clientHeight
      const cw = Math.floor(w*dpr), ch = Math.floor(h*dpr)
      if (cw === lastW && ch === lastH) return
      lastW = cw; lastH = ch
      canvas.width = cw; canvas.height = ch
      canvas.style.width = w+'px'; canvas.style.height = h+'px'
      if (overlay) { overlay.width = cw; overlay.height = ch; overlay.style.width=w+'px'; overlay.style.height=h+'px' }
      gl.viewport(0,0,cw,ch)
    }

    function getVisibleBbox() {
      const w = canvas.width/2, h = canvas.height/2
      const r = cam.ratio
      return { x0: cam.x - w*r - 100, x1: cam.x + w*r + 100, y0: cam.y - h*r - 100, y1: cam.y + h*r + 100 }
    }

    function nodeVisible(id, attr) {
      const f = filtersRef.current || {}
      const hiddenCats = new Set(f.hiddenCategories || [])
      const collapse = !!f.collapseCategories
      if (isCategoryKind(attr.kind)) {
        let cur = id
        while (cur && g.nodes.has(cur)) { if (hiddenCats.has(cur)) return false; cur = g.nodes.get(cur).parent }
        if (f.onlyOwnedCompanies) {
          const members = attr.members || []
          const hasOwned = members.some(mid => g.nodes.get('p:' + mid)?.hasOwnedCompanies)
          if (!hasOwned) return false
        }
        return true
      }
      const tags = attr.tags || []
      const isTagHidden = t => { let cur=t; while(cur && g.nodes.has(cur)){ if(hiddenCats.has(cur)) return true; cur=g.nodes.get(cur).parent } return false }
      const requireAll = !!f.requireAllCategoriesVisible
      const tagHidden = tags.length > 0 && (requireAll ? tags.some(isTagHidden) : tags.every(isTagHidden))
      if (tagHidden) return false
      const onlyUncategorized = tags.length === 1 && tags[0] === 'cat:__uncategorized__'
      if (collapse && tags.length && !onlyUncategorized) return false
      if (f.onlyOwnedCompanies && !attr.hasOwnedCompanies) return false
      return true
    }

    function neighborsOf(id) {
      const s = new Set([id])
      for (const e of g.edges) { if (e.source===id) s.add(e.target); if (e.target===id) s.add(e.source) }
      return s
    }

    function computeState() {
      state.selectedNeighbors = state.selected ? neighborsOf(state.selected) : new Set()
      state.hoveredNeighbors = state.hovered ? neighborsOf(state.hovered) : new Set()
    }

    function draw() {
      rafRef.current = 0
      resize()
      gl.clearColor(0.96, 0.97, 0.98, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

      const q = String(searchRef.current || '').trim().toLowerCase()
      const qCompact = q.replace(/\s+/g, '')
      const focusId = state.hovered || state.selected
      const focusNeighbors = state.hovered ? state.hoveredNeighbors : state.selectedNeighbors
      const bbox = getVisibleBbox()
      const idx = spatialRef.current
      const candidates = idx ? querySpatialIndex(idx, bbox) : Array.from(g.nodes.keys())
      if (state.selected && !candidates.includes(state.selected)) candidates.push(state.selected)
      if (state.hovered && !candidates.includes(state.hovered)) candidates.push(state.hovered)

      // edges
      const edgeData = []
      for (const e of g.edges) {
        const aN = g.nodes.get(e.source), bN = g.nodes.get(e.target)
        if (!aN || !bN) continue
        if (!nodeVisible(e.source,aN) || !nodeVisible(e.target,bN)) continue
        if (cam.ratio > 1.8 && e.kind !== 'hierarchy' && !focusId) continue
        let alpha = 0.25
        let color = [0.5,0.6,0.7,alpha]
        if (focusId) {
          const inFocus = focusNeighbors.has(e.source) && focusNeighbors.has(e.target) && (e.source===focusId || e.target===focusId)
          if (!inFocus) continue
          color = state.hovered ? hexToRgba('#ffd166',0.9) : hexToRgba('#7fb3ff',0.9)
        }
        edgeData.push(aN.x,aN.y,...color, bN.x,bN.y,...color)
      }
      gl.useProgram(edgeProg)
      gl.uniform2f(ea.res, canvas.width/2, canvas.height/2)
      gl.uniform2f(ea.cam, cam.x, cam.y)
      gl.uniform1f(ea.ratio, cam.ratio)
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edgeData), gl.DYNAMIC_DRAW)
      const esize = 6*4
      gl.enableVertexAttribArray(ea.pos); gl.vertexAttribPointer(ea.pos,2,gl.FLOAT,false,esize,0)
      gl.enableVertexAttribArray(ea.color); gl.vertexAttribPointer(ea.color,4,gl.FLOAT,false,esize,2*4)
      gl.drawArrays(gl.LINES, 0, edgeData.length/6)

      // nodes
      const nodeData = []
      for (const id of candidates) {
        const attr = g.nodes.get(id); if (!attr) continue
        if (!nodeVisible(id, attr)) continue
        let color = hexToRgba(attr.color || '#888', 1)
        let size = attr.size || 8
        let labelVisible = true
        let matchSearch = false
        if (q) {
          const hay = (attr.kind==='person' ? `${attr.label||''} ${attr.org||''} ${attr.title||''} ${attr.nickname||''} ${(attr.categories||[]).join(' ')}` : `${attr.name||attr.label||''} ${id}`).toLowerCase()
          const hayCompact = hay.replace(/\s+/g, '')
          matchSearch = hay.includes(q) || (qCompact && hayCompact.includes(qCompact))
          if (!matchSearch && focusId && !focusNeighbors.has(id)) { color = hexToRgba('#d7dee7',0.8); labelVisible=false }
          if (!matchSearch && !focusId) { color = hexToRgba('#d7dee7',0.8); labelVisible=false }
        } else if (focusId && !focusNeighbors.has(id)) {
          color = hexToRgba('#d7dee7',0.8); labelVisible=false
        }
        if (cam.ratio > 6.0 && attr.kind==='person' && !matchSearch && !(focusId && focusNeighbors.has(id))) continue
        if (cam.ratio > 1.4) labelVisible = false
        if (matchSearch) { color = hexToRgba('#7dd87d',1) }
        if (id === state.hovered) { size *= 1.3; }
        // Selection is indicated by border color in the overlay; avoid yellow fill/size box.
        const shape = isCategoryKind(attr.kind) ? 0 : 1
        nodeData.push(attr.x, attr.y, size*2.2, ...color, shape)
      }
      gl.useProgram(prog)
      gl.uniform2f(a.res, canvas.width/2, canvas.height/2)
      gl.uniform2f(a.cam, cam.x, cam.y)
      gl.uniform1f(a.ratio, cam.ratio)
      gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(nodeData), gl.DYNAMIC_DRAW)
      const nsize = 8*4
      gl.enableVertexAttribArray(a.pos); gl.vertexAttribPointer(a.pos,2,gl.FLOAT,false,nsize,0)
      gl.enableVertexAttribArray(a.size); gl.vertexAttribPointer(a.size,1,gl.FLOAT,false,nsize,2*4)
      gl.enableVertexAttribArray(a.color); gl.vertexAttribPointer(a.color,4,gl.FLOAT,false,nsize,3*4)
      gl.enableVertexAttribArray(a.shape); gl.vertexAttribPointer(a.shape,1,gl.FLOAT,false,nsize,7*4)
      gl.drawArrays(gl.POINTS, 0, nodeData.length/8)

      drawPhotosOverlay(candidates, bbox)
    }

    function schedule() { if (!rafRef.current) rafRef.current = requestAnimationFrame(draw) }
    scheduleRef.current = schedule

    function drawPhotosOverlay(candidates, bbox) {
      if (!overlay) return
      const ctx = overlay.getContext('2d'); if (!ctx) return
      const w = overlay.width, h = overlay.height
      ctx.clearRect(0,0,w,h)
      const ratio = cam.ratio
      const sel = state.selected, hov = state.hovered
      let drawn = 0
      for (const id of candidates) {
        const attr = g.nodes.get(id); if (!attr || attr.kind!=='person') continue
        if (!nodeVisible(id, attr)) continue
        const photo = attr.photo || attr.contact?.photo; if (!photo) continue
        const sx = ((attr.x - cam.x) / ratio) + w/2
        const sy = ((attr.y - cam.y) / ratio) + h/2
        const r2 = Math.max(2, (attr.size * 1.1) / ratio)
        if (sx < -r2-10 || sy < -r2-10 || sx > w+r2+10 || sy > h+r2+10) continue
        if (drawn >= 3000) continue
        let img = imageCacheRef.current.get(photo)
        if (!img) { img=new Image(); img.crossOrigin='anonymous'; img.src=photo; imageCacheRef.current.set(photo,img); img.onload=schedule; continue }
        if (!img.complete||!img.naturalWidth) continue
        ctx.save(); ctx.beginPath(); ctx.rect(sx-r2, sy-r2, r2*2, r2*2); ctx.clip()
        const iw=img.naturalWidth, ih=img.naturalHeight, side=Math.min(iw,ih)
        ctx.drawImage(img,(iw-side)/2,(ih-side)/2,side,side,sx-r2,sy-r2,r2*2,r2*2)
        ctx.restore()
        drawn++
      }
      // Node borders: selected/related yellow, default subtle
      const focusId = sel || hov
      const neighbors = sel ? (stateRef.current.selectedNeighbors || new Set()) : (hov ? (stateRef.current.hoveredNeighbors || new Set()) : new Set())
      for (const id of candidates) {
        const attr = g.nodes.get(id); if (!attr) continue
        if (!nodeVisible(id, attr)) continue
        const sx = ((attr.x - cam.x) / ratio) + w/2
        const sy = ((attr.y - cam.y) / ratio) + h/2
        const r2 = Math.max(2, (attr.size * 1.1) / ratio)
        if (sx < -r2-10 || sy < -r2-10 || sx > w+r2+10 || sy > h+r2+10) continue
        const isSel = id === sel
        const isRel = focusId && neighbors.has(id)
        const lw = isSel ? Math.max(2, r2 * 0.12) : isRel ? Math.max(1.5, r2 * 0.08) : Math.max(1, r2 * 0.04)
        ctx.strokeStyle = (isSel || isRel) ? '#ffd166' : 'rgba(255,255,255,0.18)'
        ctx.lineWidth = lw
        const inset = lw / 2 + 1
        if (isCategoryKind(attr.kind)) { ctx.beginPath(); ctx.arc(sx, sy, Math.max(0, r2 - inset), 0, Math.PI * 2); ctx.stroke() }
        else ctx.strokeRect(sx - r2 + inset, sy - r2 + inset, Math.max(0, r2 * 2 - inset * 2), Math.max(0, r2 * 2 - inset * 2))
      }

      // Labels: categories inside the circle, persons below the node
      // reuse q/qCompact from above
      // Effective fill for a category, mirroring the node-pass overrides so the
      // ink colour always matches what is actually painted.
      const catFill = (id, attr) => {
        const dim = '#d7dee7'
        if (q) {
          const hay = `${attr.name || attr.label || ''} ${id}`.toLowerCase()
          const hayCompact = hay.replace(/\s+/g, '')
          if (!(hay.includes(q) || (qCompact && hayCompact.includes(qCompact)))) return dim
        } else if (focusId && !neighbors.has(id)) {
          return dim
        }
        if (id === state.selected) return '#ffd166'
        if (q) return '#7dd87d'
        return attr.color || '#888888'
      }
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      for (const id of candidates) {
        const attr = g.nodes.get(id); if (!attr) continue
        if (!nodeVisible(id, attr)) continue
        const isCat = isCategoryKind(attr.kind)
        let show = isCat || cam.ratio < 1.3
        const isFocus = focusId && (id===focusId || neighbors.has(id))
        if (id===sel || id===hov) show = true
        if (q) { const hay=(attr.kind==='person'?`${attr.label||''} ${attr.org||''} ${attr.title||''} ${attr.nickname||''} ${(attr.categories||[]).join(' ')}`:`${attr.name||attr.label||''}`).toLowerCase(); const hayCompact = hay.replace(/\s+/g, ''); if(hay.includes(q) || (qCompact && hayCompact.includes(qCompact))) show=true }
        if (!show) continue
        const sx = ((attr.x - cam.x) / ratio) + w/2
        const sy = ((attr.y - cam.y) / ratio) + h/2
        if (sx<-120||sy<-120||sx>w+120||sy>h+120) continue
        const r2 = Math.max(6, (attr.size * 1.1) / ratio)
        if (isCat) {
          // Below this the circle is only a few pixels wide and any glyphs
          // turn into noise; the category name reappears as soon as you zoom.
          if (r2 < 9) continue
          // Name on top, member count below, both centred inside the circle.
          const ink = textOn(catFill(id, attr))
          const maxW = Math.max(10, r2 * 1.7 - 4)
          const rawName = String(attr.name || attr.label || '')
          const fs = fitFont(ctx, rawName, maxW, Math.max(8, Math.min(14, r2 * 0.42)), 8)
          const countFs = Math.max(7, Math.min(10, fs * 0.8))
          // Direct member count, matching the sidebar and the click-through list.
          const members = attr.members ? attr.members.length : 0
          const count = members > 0 ? String(members) : ''
          const nameY = count ? sy - countFs * 0.6 : sy
          const countY = sy + fs * 0.62
          ctx.textBaseline = 'middle'
          ctx.strokeStyle = ink === '#ffffff' ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.6)'
          ctx.lineWidth = Math.max(1.4, fs * 0.18)
          const name = fitText(ctx, rawName, maxW)
          ctx.fillStyle = ink
          if (name) {
            ctx.strokeText(name, sx, nameY)
            ctx.fillText(name, sx, nameY)
          }
          if (count) {
            ctx.font = `${countFs}px Inter, Segoe UI, sans-serif`
            ctx.lineWidth = Math.max(1.2, countFs * 0.18)
            ctx.strokeText(count, sx, countY)
            ctx.fillText(count, sx, countY)
          }
          continue
        }
        ctx.textBaseline = 'top'
        const label = String(attr.label || attr.name || '')
        const maxChars = Math.max(4, Math.floor((r2*2.5) / 7))
        const text = label.length > maxChars ? label.slice(0, maxChars-1) + '…' : label
        const fontSize = Math.max(9, Math.min(12, r2*0.55))
        const ly = sy + r2 + 4
        ctx.font = `${fontSize}px Inter, Segoe UI, sans-serif`
        const tw = ctx.measureText(text).width
        const padX = 4, padY = 2
        ctx.fillStyle = 'rgba(0,0,0,0.45)'
        ctx.fillRect(sx - tw/2 - padX, ly - padY, tw + padX*2, fontSize + padY*2)
        ctx.fillStyle = (id===sel) ? '#ffd166' : '#ffffff'
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'
        ctx.lineWidth = 2
        ctx.strokeText(text, sx, ly)
        ctx.fillText(text, sx, ly)
      }

      // Area zoom rectangle (Shift+drag)
      const dr = dragRef.current
      if (dr && dr.zoom) {
        const x0 = Math.min(dr.x0, dr.x1)
        const x1 = Math.max(dr.x0, dr.x1)
        const y0 = Math.min(dr.y0, dr.y1)
        const y1 = Math.max(dr.y0, dr.y1)
        const rw = x1 - x0
        const rh = y1 - y0
        if (rw > 1 && rh > 1) {
          ctx.save()
          ctx.fillStyle = 'rgba(77, 163, 255, 0.12)'
          ctx.strokeStyle = 'rgba(77, 163, 255, 0.9)'
          ctx.lineWidth = 1.5
          ctx.setLineDash([6, 4])
          ctx.fillRect(x0, y0, rw, rh)
          ctx.strokeRect(x0 + 0.75, y0 + 0.75, Math.max(0, rw - 1.5), Math.max(0, rh - 1.5))
          ctx.restore()
        }
      }
    }

    function screenToGraph(x,y){ return { x: (x - canvas.width/2)*cam.ratio + cam.x, y: (y - canvas.height/2)*cam.ratio + cam.y } }
    function pickNode(sx,sy){
      const p = screenToGraph(sx,sy)
      let best=null, bestD=Infinity
      for (const [id,attr] of g.nodes) {
        if (!nodeVisible(id,attr)) continue
        const dx=p.x-attr.x, dy=p.y-attr.y, d=dx*dx+dy*dy
        const r = (attr.size || 10) * 1.2
        if (d < r*r && d < bestD) { best=id; bestD=d }
      }
      return best
    }

    function onWheel(e){
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const mx = (e.clientX-rect.left)*(canvas.width/rect.width)
      const my = (e.clientY-rect.top)*(canvas.height/rect.height)
      const before = screenToGraph(mx,my)
      const factor = e.deltaY < 0 ? 0.9 : 1.1
      cam.ratio = Math.max(0.05, Math.min(20, cam.ratio*factor))
      const after = screenToGraph(mx,my)
      cam.x += before.x-after.x; cam.y += before.y-after.y
      schedule()
    }
    function onMouseDown(e){
      const rect=canvas.getBoundingClientRect()
      const mx=(e.clientX-rect.left)*(canvas.width/rect.width)
      const my=(e.clientY-rect.top)*(canvas.height/rect.height)
      const node = pickNode(mx,my)
      if (node) { dragRef.current = { node, mx, my, moved:false }; }
      else if (e.shiftKey || areaZoomModeRef.current) { dragRef.current = { zoom:true, x0:mx, y0:my, x1:mx, y1:my }; schedule() }
      else { dragRef.current = { pan:true, mx, my, camX:cam.x, camY:cam.y } }
    }
    function isUiOverlayTarget(e) {
      const t = e.target
      return !!(t && t.closest && t.closest('.sidebar, .detail, .hover-card, .modal, .topbar'))
    }
    function isInCanvas(e, rect) {
      return e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
    }
    function onMouseMove(e){
      const rect=canvas.getBoundingClientRect()
      const mx=(e.clientX-rect.left)*(canvas.width/rect.width)
      const my=(e.clientY-rect.top)*(canvas.height/rect.height)
      const dr = dragRef.current
      if (dr) {
        if (dr.zoom) {
          dr.x1 = mx; dr.y1 = my; schedule(); return
        }
        if (dr.pan) {
          cam.x = dr.camX - (mx-dr.mx)*cam.ratio
          cam.y = dr.camY - (my-dr.my)*cam.ratio
          schedule(); return
        }
        if (dr.node) {
          const p = screenToGraph(mx,my)
          const n = g.nodes.get(dr.node); if (n) { n.x=p.x; n.y=p.y; dr.moved=true; spatialRef.current = buildSpatialIndex(g); schedule() }
          return
        }
      }
      if (isUiOverlayTarget(e) || !isInCanvas(e, rect)) {
        if (state.hovered) { state.hovered = null; computeState(); schedule(); onHoverRef.current?.(null, null) }
        return
      }
      const node = pickNode(mx,my)
      if (node !== state.hovered) {
        state.hovered = node; computeState(); schedule()
        if (node) {
          const attr = g.nodes.get(node)
          // cam.ratio is graph units per device pixel (canvas.width is in
          // device pixels), while the hover card is positioned in CSS pixels.
          // Convert device offsets/radius by the canvas scale, otherwise on
          // HiDPI displays the card is placed far from the hovered node.
          const scaleX = canvas.width / rect.width
          const scaleY = canvas.height / rect.height
          const vp = { x: ((attr.x-cam.x)/cam.ratio)/scaleX + rect.width/2, y: ((attr.y-cam.y)/cam.ratio)/scaleY + rect.height/2, radius: (attr.size || 20) * 1.3 * 1.2 / cam.ratio / scaleX }
          onHoverRef.current?.({ id:node, kind:attr.kind, label:attr.label, name:attr.name, members:attr.members, contact:attr.contact||{name:attr.name||attr.label,nickname:attr.nickname,org:attr.org,title:attr.title,categories:attr.categories||[],emails:[],phones:[]}, contactId:attr.contactId, photo:attr.photo, org:attr.org, title:attr.title, nickname:attr.nickname, categories:attr.categories||[] }, vp)
        } else onHoverRef.current?.(null,null)
      }
    }
    function onMouseUp(e){
      const dr = dragRef.current
      if (isUiOverlayTarget(e)) { dragRef.current = null; return }
      if (dr && dr.zoom) {
        const rect=canvas.getBoundingClientRect()
        const mx=(e.clientX-rect.left)*(canvas.width/rect.width)
        const my=(e.clientY-rect.top)*(canvas.height/rect.height)
        const x0=Math.min(dr.x0,dr.x1 ?? mx), x1=Math.max(dr.x0,dr.x1 ?? mx)
        const y0=Math.min(dr.y0,dr.y1 ?? my), y1=Math.max(dr.y0,dr.y1 ?? my)
        const w=Math.max(1,x1-x0), h=Math.max(1,y1-y0)
        if (w>10 && h>10) {
          const cx=(x0+x1)/2, cy=(y0+y1)/2
          const center=screenToGraph(cx,cy)
          cam.x=center.x; cam.y=center.y
          cam.ratio = Math.max(0.05, Math.min(20, Math.max(w/canvas.width, h/canvas.height)*cam.ratio))
        }
        dragRef.current = null
        schedule()
        return
      }
      if (dr && dr.node && !dr.moved) {
        const node = dr.node
        const attr = g.nodes.get(node)
        state.selected = node; computeState(); schedule()
        onSelectRef.current?.({ id:node, kind:attr.kind, label:attr.label, name:attr.name, members:attr.members, contact:attr.contact, contactId:attr.contactId, photo:attr.photo, tags:attr.tags, personId: attr.kind==='person' ? (attr.contactId||node.replace(/^p:/,'')) : undefined })
      } else if (dr && dr.pan && Math.abs(e.clientX-(dr.mx||0))<2) {
        // click stage
      }
      if (dr && dr.pan) {
        // check if it was a click
        const rect=canvas.getBoundingClientRect()
        const mx=(e.clientX-rect.left)*(canvas.width/rect.width)
        const my=(e.clientY-rect.top)*(canvas.height/rect.height)
        if (Math.hypot(mx-dr.mx,my-dr.my) < 5) { state.selected=null; computeState(); schedule(); onSelectRef.current?.(null) }
      }
      dragRef.current = null
    }
    function onLeave(){ if (state.hovered){ state.hovered=null; computeState(); schedule(); onHoverRef.current?.(null,null) } }

    canvas.addEventListener('wheel', onWheel, {passive:false})
    canvas.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    canvas.addEventListener('mouseleave', onLeave)

    const ro = new ResizeObserver(schedule); ro.observe(wrap)

    // initial camera fit
    resize()
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    let anyVisible = false
    for (const [id, n] of g.nodes) {
      if (!nodeVisible(id, n)) continue
      anyVisible = true
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y)
    }
    if (!anyVisible) {
      for (const [, n] of g.nodes) { minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y) }
    }
    if (isFinite(minX)) { cam.x = (minX + maxX) / 2; cam.y = (minY + maxY) / 2; const w = canvas.width || 800, h = canvas.height || 600; cam.ratio = Math.max((maxX - minX) / (w * 0.8), (maxY - minY) / (h * 0.8), 0.1) }

    if (actionsRef) actionsRef.current = {
      fit: () => {
        let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity
        let any = false
        for (const [id, n] of g.nodes) {
          if (!nodeVisible(id, n)) continue
          any = true
          a = Math.min(a, n.x); b = Math.max(b, n.x); c = Math.min(c, n.y); d = Math.max(d, n.y)
        }
        if (!any) {
          for (const [, n] of g.nodes) {
            a = Math.min(a, n.x); b = Math.max(b, n.x); c = Math.min(c, n.y); d = Math.max(d, n.y)
          }
        }
        if (isFinite(a)) {
          cam.x = (a + b) / 2; cam.y = (c + d) / 2
          const w = canvas.width || 800, h = canvas.height || 600
          cam.ratio = Math.max((b - a) / (w * 0.8), (d - c) / (h * 0.8), 0.1)
          schedule()
        }
      },
      zoomIn: () => { cam.ratio = Math.max(0.05, cam.ratio * 0.82); schedule() },
      zoomOut: () => { cam.ratio = Math.min(20, cam.ratio * 1.22); schedule() },
      relayout: () => schedule()
    }

    schedule()

    return () => {
      cancelAnimationFrame(rafRef.current)
      ro.disconnect()
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      canvas.removeEventListener('mouseleave', onLeave)
      if (actionsRef) actionsRef.current = null
      glRef.current = null
    }
  }, [elements, nodes, edges]) // eslint-disable-line

  // positions update
  useEffect(() => {
    const g = graphRef.current; if (!g || !positions) return
    let changed=0
    for (const [id, n] of g.nodes) {
      const p = positions[id] || (n.contactId ? positions[n.contactId] : undefined)
      if (n && p) { n.x=p.x; n.y=p.y; changed++ }
    }
    if (changed) {
      resolveCollisions(g, 4)
      spatialRef.current = buildSpatialIndex(g)
      // Layout arrives after the first render (chunked load), so refit once.
      if (!fittedRef.current) { fittedRef.current = true; actionsRef?.current?.fit() }
      scheduleRef.current?.()
    }
  }, [positions])

  // selection/search/filter/focus updates
  useEffect(() => { stateRef.current.selected = selected?.id || null; const g=graphRef.current; if(g){ const s=stateRef.current; s.selectedNeighbors = s.selected ? new Set([s.selected, ...g.edges.filter(e=>e.source===s.selected||e.target===s.selected).flatMap(e=>[e.source,e.target])]) : new Set() } scheduleRef.current?.() }, [selected])
  useEffect(() => { scheduleRef.current?.() }, [search, filters])
  useEffect(() => {
    const g=graphRef.current; if(!g||!focus?.id) return
    const n=g.nodes.get(focus.id); if(n){ cameraRef.current.x=n.x; cameraRef.current.y=n.y; cameraRef.current.ratio=Math.min(cameraRef.current.ratio,0.7); scheduleRef.current?.() }
  }, [focus])

  // redraw on prop changes handled by specific effects above

  return (
    <div className="graph-box" ref={wrapRef} style={{position:'absolute',inset:0}}>
      <canvas ref={canvasRef} style={{position:'absolute',inset:0,width:'100%',height:'100%'}} />
      <canvas ref={overlayRef} style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}} />
      <div style={{position:'absolute', left:16, bottom:72, display:'flex', flexDirection:'column', gap:8, zIndex:5}}>
        <button
          type="button"
          className="btn sm"
          style={{width:36,height:36,padding:0,fontSize:16,lineHeight:'36px', ...(areaZoomMode ? { background: 'var(--accent, #4da3ff)', color: '#fff', borderColor: 'var(--accent, #4da3ff)' } : {})}}
          title={areaZoomMode ? 'Area zoom (on) - drag to select area' : 'Area zoom - drag to select area'}
          onClick={(e) => { e.stopPropagation(); setAreaZoomMode(v => !v) }}
        >▢</button>
        <button
          type="button"
          className="btn sm"
          style={{width:36,height:36,padding:0,fontSize:18,lineHeight:'36px'}}
          title="Fit view"
          onClick={(e) => { e.stopPropagation(); actionsRef?.current?.fit?.() }}
        >⊡</button>
        <button
          type="button"
          className="btn sm"
          style={{width:36,height:36,padding:0,fontSize:20,lineHeight:'36px'}}
          title="Zoom in"
          onClick={(e) => { e.stopPropagation(); actionsRef?.current?.zoomIn?.() }}
        >+</button>
        <button
          type="button"
          className="btn sm"
          style={{width:36,height:36,padding:0,fontSize:20,lineHeight:'36px'}}
          title="Zoom out"
          onClick={(e) => { e.stopPropagation(); actionsRef?.current?.zoomOut?.() }}
        >−</button>
      </div>
    </div>
  )
}