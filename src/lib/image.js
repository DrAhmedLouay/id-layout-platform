import { detectInWorker } from './detect'

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('تعذر قراءة الملف'))
    reader.readAsDataURL(file)
  })
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('تعذر تحميل الصورة'))
    img.src = src
  })
}

export async function detectAndWarp(src, options = {}) {
  const { maxSide = 2000, targetRatio = 85.6 / 54 } = options
  const img = await loadImage(src)
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
  const w = Math.round(img.width * scale)
  const h = Math.round(img.height * scale)

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  const imageData = ctx.getImageData(0, 0, w, h)

  try {
    const res = await detectInWorker(imageData, targetRatio)
    const outCanvas = document.createElement('canvas')
    outCanvas.width = res.width
    outCanvas.height = res.height
    const outCtx = outCanvas.getContext('2d')
    const outImg = new ImageData(new Uint8ClampedArray(res.buffer), res.width, res.height)
    outCtx.putImageData(outImg, 0, 0)
    // worker quad is in working resized space (w,h) -> map to original image coords
    let quadOrig = null
    if (res.quad && Array.isArray(res.quad)) {
      quadOrig = res.quad.map(p => ({ x: p.x / scale, y: p.y / scale }))
    }
    return {
      dataUrl: outCanvas.toDataURL('image/jpeg', 0.96),
      width: res.width,
      height: res.height,
      detected: res.detected,
      quad: quadOrig,
      workWidth: img.width,
      workHeight: img.height,
    }
  } catch (e) {
    // fallback: original resized
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.96), width: w, height: h, detected: false, error: e?.message }
  }
}

export function rotateDataUrl(dataUrl, degrees) {
  return loadImage(dataUrl).then((img) => {
    const rad = (degrees * Math.PI) / 180
    const swap = Math.abs(degrees % 180) === 90
    const canvas = document.createElement('canvas')
    canvas.width = swap ? img.height : img.width
    canvas.height = swap ? img.width : img.height
    const ctx = canvas.getContext('2d')
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate(rad)
    ctx.drawImage(img, -img.width / 2, -img.height / 2)
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.95),
      width: canvas.width,
      height: canvas.height,
    }
  })
}

export const DEFAULT_ADJUSTMENTS = { brightness: 100, contrast: 100, saturate: 100, sharpness: 0 }

export async function applyAdjustments(dataUrl, adj = {}) {
  const a = { ...DEFAULT_ADJUSTMENTS, ...adj }
  const img = await loadImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const ctx = canvas.getContext('2d')
  ctx.filter = `brightness(${a.brightness}%) contrast(${a.contrast}%) saturate(${a.saturate}%)`
  ctx.drawImage(img, 0, 0)
  ctx.filter = 'none'

  const sharp = Math.max(0, Math.min(100, Number(a.sharpness) || 0))
  if (sharp > 0) {
    const amount = sharp / 100 // 0..1
    const src = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const out = ctx.createImageData(canvas.width, canvas.height)
    const s = src.data, d = out.data
    const w = canvas.width, h = canvas.height
    // unsharp mask via simple sharpen kernel blended by amount
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        for (let c = 0; c < 3; c++) {
          const center = s[i + c] * 5
          const up = s[((y > 0 ? y - 1 : y) * w + x) * 4 + c]
          const down = s[((y < h - 1 ? y + 1 : y) * w + x) * 4 + c]
          const left = s[(y * w + (x > 0 ? x - 1 : x)) * 4 + c]
          const right = s[(y * w + (x < w - 1 ? x + 1 : x)) * 4 + c]
          const sharpened = center - up - down - left - right
          d[i + c] = Math.max(0, Math.min(255, s[i + c] * (1 - amount) + sharpened * amount))
        }
        d[i + 3] = s[i + 3]
      }
    }
    ctx.putImageData(out, 0, 0)
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.95),
    width: canvas.width,
    height: canvas.height,
  }
}
