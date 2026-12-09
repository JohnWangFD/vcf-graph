// Choose the side (E/S/W/N) of the hovered node with the most free space
// and place the hover card there, centered on that side, clear of the node.
// Gap is measured from the node's visual edge (center + radius).

export function placeHoverCard ({
  x,
  y,
  radius = 0,
  width,
  height,
  paneWidth,
  paneHeight,
  gap = 25,
  pad = 8
}) {
  const eastSpace = paneWidth - pad - (x + radius)
  const westSpace = (x - radius) - pad
  const southSpace = paneHeight - pad - (y + radius)
  const northSpace = (y - radius) - pad

  const candidates = [
    {
      x: x + radius + gap,
      y: y - height / 2,
      space: eastSpace,
      fits: eastSpace >= width + gap &&
        (y - height / 2) >= pad &&
        (y - height / 2) + height <= paneHeight - pad
    },
    {
      x: x - width / 2,
      y: y + radius + gap,
      space: southSpace,
      fits: southSpace >= height + gap &&
        (x - width / 2) >= pad &&
        (x - width / 2) + width <= paneWidth - pad
    },
    {
      x: x - radius - gap - width,
      y: y - height / 2,
      space: westSpace,
      fits: westSpace >= width + gap &&
        (y - height / 2) >= pad &&
        (y - height / 2) + height <= paneHeight - pad
    },
    {
      x: x - width / 2,
      y: y - radius - gap - height,
      space: northSpace,
      fits: northSpace >= height + gap &&
        (x - width / 2) >= pad &&
        (x - width / 2) + width <= paneWidth - pad
    }
  ]

  const fitting = candidates.filter(c => c.fits)
  const pool = fitting.length ? fitting : candidates

  const clamp = (value, size, paneSize) => {
    const max = paneSize - pad - size
    if (max < pad) return pad
    return Math.max(pad, Math.min(value, max))
  }

  // Rank by free space (stable: east, south, west, north on ties), then take
  // the first candidate whose clamped rectangle clears the hovered node.
  // Clamping a side that does not fully fit can pull it back over the node,
  // so a lower-ranked side that stays clear wins over a covering one.
  const ranked = pool
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (b.c.space - a.c.space) || (a.i - b.i))
    .map(({ c }) => c)

  const box = {
    x1: x - radius - gap,
    x2: x + radius + gap,
    y1: y - radius - gap,
    y2: y + radius + gap
  }
  const clampedRect = c => ({
    x: clamp(c.x, width, paneWidth),
    y: clamp(c.y, height, paneHeight)
  })
  const coversNode = r =>
    r.x < box.x2 && r.x + width > box.x1 &&
    r.y < box.y2 && r.y + height > box.y1

  for (const c of ranked) {
    const r = clampedRect(c)
    if (!coversNode(r)) return r
  }
  return clampedRect(ranked[0])
}
