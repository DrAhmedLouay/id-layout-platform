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
