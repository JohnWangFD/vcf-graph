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
  let best = pool[0]
  for (const c of pool) {
    if (c.space > best.space) best = c
  }

  const clamp = (value, size, paneSize) => {
    const max = paneSize - pad - size
    if (max < pad) return pad
    return Math.max(pad, Math.min(value, max))
  }

  return {
    x: clamp(best.x, width, paneWidth),
    y: clamp(best.y, height, paneHeight)
  }
}
