// Turn a picked image into a 400x400 JPEG small enough to embed in a vCard.
// Everything happens locally in the browser; the original file is never sent.

const QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4]
const MAX_BYTES = 60000

function blobToBase64 (blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('Could not read image data'))
    reader.readAsDataURL(blob)
  })
}

function canvasToBlob (canvas, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
}

function loadViaImage (file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({ source: img, release: () => URL.revokeObjectURL(url) })
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('That file is not a readable image'))
    }
    img.src = url
  })
}

async function decodeImage (file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { source: bitmap, release: () => bitmap.close?.() }
    } catch {
      // fall through to <img>, which also honours EXIF rotation
    }
  }
  return loadViaImage(file)
}

export async function fileToSquareJpeg (file, { size = 400, maxBytes = MAX_BYTES } = {}) {
  if (!file || !/^image\//i.test(file.type || '')) {
    throw new Error('Please choose an image file')
  }
  const { source, release } = await decodeImage(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    // JPEG has no alpha channel: flatten transparency onto white.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, size, size)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    // Stretch to fill the square (no crop, no bars).
    ctx.drawImage(source, 0, 0, size, size)

    let best = null
    for (const quality of QUALITIES) {
      const blob = await canvasToBlob(canvas, quality)
      if (!blob) continue
      if (!best || blob.size < best.size) best = blob
      if (blob.size <= maxBytes) {
        best = blob
        break
      }
    }
    if (!best) throw new Error('Could not encode the image as JPEG')
    return { b64: await blobToBase64(best), type: 'jpeg', bytes: best.size }
  } finally {
    release()
  }
}
