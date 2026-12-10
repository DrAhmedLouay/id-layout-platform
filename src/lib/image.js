let cvReadyPromise = null

export function loadOpenCv(timeoutMs = 12000) {
  if (window.cv && window.cv.Mat) return Promise.resolve(window.cv)
  if (cvReadyPromise) return cvReadyPromise
  cvReadyPromise = new Promise((resolve, reject) => {
    let settled = false
    const finish = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      err ? reject(err) : resolve(val)
    }
    const timer = setTimeout(() => finish(new Error('OpenCV load timeout')), timeoutMs)
    const hookReady = (cv) => {
      if (cv.Mat) return finish(null, cv)
      const prev = cv.onRuntimeInitialized
      cv.onRuntimeInitialized = () => {
        if (typeof prev === 'function') prev()
        finish(null, cv)
      }
    }
    const existing = document.querySelector('script[data-opencv]')
    if (existing) {
      if (window.cv) return hookReady(window.cv)
      existing.addEventListener('load', () => (window.cv ? hookReady(window.cv) : finish(new Error('OpenCV غير متاح'))))
      existing.addEventListener('error', () => finish(new Error('فشل تحميل OpenCV')))
      return
    }
    const script = document.createElement('script')
    script.src = 'https://docs.opencv.org/4.x/opencv.js'
    script.async = true
    script.dataset.opencv = 'true'
    script.onload = () => (window.cv ? hookReady(window.cv) : finish(new Error('OpenCV غير متاح')))
    script.onerror = () => finish(new Error('فشل تحميل OpenCV'))
    document.body.appendChild(script)
  }).catch((e) => {
    cvReadyPromise = null
    throw e
  })
  return cvReadyPromise
}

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

function orderPoints(pts) {
  // pts: [{x,y}, ...] length 4
  const sum = pts.map(p => p.x + p.y)
  const diff = pts.map(p => p.y - p.x)
  const tl = pts[sum.indexOf(Math.min(...sum))]
  const br = pts[sum.indexOf(Math.max(...sum))]
  const tr = pts[diff.indexOf(Math.min(...diff))]
  const bl = pts[diff.indexOf(Math.max(...diff))]
  return [tl, tr, br, bl]
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export async function detectAndWarp(src, options = {}) {
  const { maxSide = 1600, targetRatio = 85.6 / 54 } = options
  const img = await loadImage(src)
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
  const w = Math.round(img.width * scale)
  const h = Math.round(img.height * scale)

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)

  let cv
  try {
    cv = await loadOpenCv()
  } catch (e) {
    // fallback: return original resized
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.95), width: w, height: h, detected: false }
  }

  let srcMat = cv.imread(canvas)
  let gray = new cv.Mat()
  let blur = new cv.Mat()
  let edges = new cv.Mat()
  let contour = null
  let bestQuad = null

  try {
    cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY)
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0)
    cv.Canny(blur, edges, 50, 150)
    // dilate to close gaps
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3))
    cv.dilate(edges, edges, kernel)
    kernel.delete()

    const contours = new cv.MatVector()
    const hierarchy = new cv.Mat()
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)

    let bestArea = 0
    const imgArea = w * h
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i)
      const peri = cv.arcLength(cnt, true)
      const approx = new cv.Mat()
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true)
      const area = cv.contourArea(approx)
      if (approx.rows === 4 && area > bestArea && area > imgArea * 0.1) {
        bestArea = area
        if (contour) contour.delete()
        contour = approx
      } else {
        approx.delete()
      }
      cnt.delete()
    }
    contours.delete()
    hierarchy.delete()

    if (contour) {
      const pts = []
      for (let i = 0; i < 4; i++) {
        pts.push({ x: contour.data32S[i * 2], y: contour.data32S[i * 2 + 1] })
      }
      bestQuad = orderPoints(pts)
    }
  } catch (e) {
    // detection failed, fall through to fallback
  }

  let outCanvas = document.createElement('canvas')
  let detected = false

  try {
    if (bestQuad) {
      const [tl, tr, br, bl] = bestQuad
      const widthA = distance(br, bl)
      const widthB = distance(tr, tl)
      const maxW = Math.max(widthA, widthB)
      const heightA = distance(tr, br)
      const heightB = distance(tl, bl)
      const maxH = Math.max(heightA, heightB)

      // enforce ID card aspect ratio (landscape)
      let outW = Math.round(maxW)
      let outH = Math.round(maxH)
      if (outW < outH) {
        // portrait detection - swap
        const tmp = outW; outW = outH; outH = tmp
      }
      // snap to target ratio gently if close
      const ratio = outW / outH
      if (Math.abs(ratio - targetRatio) < 0.35) {
        outH = Math.round(outW / targetRatio)
      }
      outW = Math.max(200, outW)
      outH = Math.max(120, outH)

      const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
        tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y,
      ])
      const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
        0, 0, outW, 0, outW, outH, 0, outH,
      ])
      const M = cv.getPerspectiveTransform(srcPts, dstPts)
      const warped = new cv.Mat()
      cv.warpPerspective(srcMat, warped, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE)

      outCanvas.width = outW
      outCanvas.height = outH
      cv.imshow(outCanvas, warped)

      srcPts.delete(); dstPts.delete(); M.delete(); warped.delete()
      detected = true
    } else {
      // fallback: center-crop to card ratio if image is much larger, else use as-is
      outCanvas = canvas
      detected = false
    }
  } finally {
    srcMat.delete(); gray.delete(); blur.delete(); edges.delete()
    if (contour) contour.delete()
  }

  return {
    dataUrl: outCanvas.toDataURL('image/jpeg', 0.95),
    width: outCanvas.width,
    height: outCanvas.height,
    detected,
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
