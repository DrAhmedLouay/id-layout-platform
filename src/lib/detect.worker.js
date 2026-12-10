/* Web worker: detect document quad and perspective-warp. Pure JS, no deps. */

self.onmessage = (e) => {
  const { id, src, width, height, targetRatio } = e.data
  try {
    const result = detectAndWarp(src, width, height, targetRatio || 85.6 / 54)
    self.postMessage({ id, ok: true, ...result })
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) })
  }
}

function detectAndWarp(srcBuf, w, h, targetRatio) {
  const src = new Uint8ClampedArray(srcBuf)
  const maxDet = 1000
  const scale = Math.min(1, maxDet / Math.max(w, h))
  const dw = Math.round(w * scale)
  const dh = Math.round(h * scale)
  const small = resizeRGBA(src, w, h, dw, dh)
  const gray = toGray(small, dw, dh)
  const blur = boxBlur(gray, dw, dh, 1)

  const candidates = []
  // Strategy 1: edge magnitude mask
  const m1 = edgeMask(blur, dw, dh)
  const q1 = findQuad(m1, dw, dh, targetRatio)
  if (q1) candidates.push(q1)

  // Strategy 2: Otsu threshold (both polarities)
  const otsu = otsuThreshold(blur)
  const binA = thresholdMask(blur, dw, dh, otsu, false)
  const binB = thresholdMask(blur, dw, dh, otsu, true)
  const q2 = findQuad(closeMask(binA, dw, dh, 3), dw, dh, targetRatio)
  if (q2) candidates.push(q2)
  const q3 = findQuad(closeMask(binB, dw, dh, 3), dw, dh, targetRatio)
  if (q3) candidates.push(q3)

  // Strategy 3: adaptive-ish (mean based) thresholds
  for (const delta of [-15, 0, 15]) {
    const t = clamp(otsu + delta, 20, 235)
    const b1 = closeMask(thresholdMask(blur, dw, dh, t, false), dw, dh, 2)
    const b2 = closeMask(thresholdMask(blur, dw, dh, t, true), dw, dh, 2)
    const qa = findQuad(b1, dw, dh, targetRatio)
    if (qa) candidates.push(qa)
    const qb = findQuad(b2, dw, dh, targetRatio)
    if (qb) candidates.push(qb)
  }

  // Strategy 4: Canny-like strong edges
  const canny = cannyMask(blur, dw, dh)
  const q4 = findQuad(closeMask(canny, dw, dh, 3), dw, dh, targetRatio)
  if (q4) candidates.push(q4)

  // pick best candidate
  let best = null
  for (const c of candidates) {
    if (!best || c.score > best.score) best = c
  }

  if (!best) {
    return { buffer: src.buffer, width: w, height: h, detected: false }
  }

  // scale quad back to original coords
  let quad = best.quad.map(p => ({ x: p.x / scale, y: p.y / scale }))
  quad = orderPoints(quad)
  quad = alignQuadToTarget(quad, targetRatio)

  const dims = computeOutputSize(quad, targetRatio)
  let outW = dims.w
  let outH = dims.h

  // inset slightly to remove border/background bleed
  const insetFrac = 0.006
  const srcQuad = insetQuad(quad, w, h, insetFrac)

  const out = warpPerspective(src, w, h, srcQuad, outW, outH)
  const enhanced = enhance(out, outW, outH)
  return { buffer: enhanced.buffer, width: outW, height: outH, detected: true }
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y) }

function resizeRGBA(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4)
  const xRatio = sw / dw
  const yRatio = sh / dh
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor(y * yRatio))
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor(x * xRatio))
      const si = (sy * sw + sx) * 4
      const di = (y * dw + x) * 4
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = 255
    }
  }
  return out
}

function toGray(rgba, w, h) {
  const g = new Uint8Array(w * h)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8
  }
  return g
}

function boxBlur(gray, w, h, r) {
  const tmp = new Uint16Array(w * h)
  const out = new Uint8Array(w * h)
  const size = r * 2 + 1
  for (let y = 0; y < h; y++) {
    let sum = 0
    for (let x = -r; x <= r; x++) sum += gray[y * w + clamp(x, 0, w - 1)]
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum
      const x1 = clamp(x - r, 0, w - 1)
      const x2 = clamp(x + r + 1, 0, w - 1)
      sum += gray[y * w + x2] - gray[y * w + x1]
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(sum / (size * size))
      const y1 = clamp(y - r, 0, h - 1)
      const y2 = clamp(y + r + 1, 0, h - 1)
      sum += tmp[y2 * w + x] - tmp[y1 * w + x]
    }
  }
  return out
}

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v) }

function edgeMask(gray, w, h) {
  const mag = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] + gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1]
      const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1]
      mag[i] = Math.min(255, (Math.abs(gx) + Math.abs(gy)) >> 2)
    }
  }
  let sum = 0; for (let i = 0; i < mag.length; i++) sum += mag[i]
  const mean = sum / mag.length
  let variance = 0; for (let i = 0; i < mag.length; i++) { const d = mag[i] - mean; variance += d * d }
  const std = Math.sqrt(variance / mag.length)
  const thresh = Math.max(10, Math.min(70, mean + std * 0.9))
  const bin = new Uint8Array(w * h)
  for (let i = 0; i < mag.length; i++) bin[i] = mag[i] > thresh ? 1 : 0
  return closeMask(bin, w, h, 2)
}

function otsuThreshold(gray) {
  const hist = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0, wB = 0, wF = 0, varMax = 0, threshold = 127
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (wB === 0) continue
    wF = total - wB
    if (wF === 0) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > varMax) { varMax = between; threshold = t }
  }
  return threshold
}

function thresholdMask(gray, w, h, t, invert) {
  const out = new Uint8Array(w * h)
  for (let i = 0; i < gray.length; i++) {
    const v = gray[i] > t ? 1 : 0
    out[i] = invert ? (1 - v) : v
  }
  return out
}

function cannyMask(gray, w, h) {
  // simple sobel + non-max suppression-lite + hysteresis
  const mag = new Uint16Array(w * h)
  const dir = new Uint8Array(w * h) // 0:0deg,1:45,2:90,3:135
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] + gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1]
      const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1]
      mag[i] = Math.abs(gx) + Math.abs(gy)
      const ag = Math.abs(gx)
      const ay = Math.abs(gy)
      if (ay <= 0.4142 * ag) dir[i] = 0
      else if (ay >= 2.4142 * ag) dir[i] = 2
      else dir[i] = (gx * gy > 0) ? 1 : 3
    }
  }
  // NMS
  const nms = new Uint16Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const m = mag[i]
      let m1 = 0, m2 = 0
      const d = dir[i]
      if (d === 0) { m1 = mag[i - 1]; m2 = mag[i + 1] }
      else if (d === 1) { m1 = mag[i - w + 1]; m2 = mag[i + w - 1] }
      else if (d === 2) { m1 = mag[i - w]; m2 = mag[i + w] }
      else { m1 = mag[i - w - 1]; m2 = mag[i + w + 1] }
      nms[i] = (m >= m1 && m >= m2) ? m : 0
    }
  }
  // thresholds
  let sum = 0, cnt = 0
  for (let i = 0; i < nms.length; i++) { if (nms[i] > 0) { sum += nms[i]; cnt++ } }
  const mean = cnt ? sum / cnt : 0
  const hi = Math.max(40, mean * 1.5)
  const lo = hi * 0.4
  const out = new Uint8Array(w * h)
  const stack = []
  for (let i = 0; i < nms.length; i++) {
    if (nms[i] >= hi) { out[i] = 2; stack.push(i) }
    else if (nms[i] >= lo) { out[i] = 1 }
  }
  while (stack.length) {
    const i = stack.pop()
    const x = i % w, y = (i / w) | 0
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const ni = ny * w + nx
        if (out[ni] === 1) { out[ni] = 2; stack.push(ni) }
      }
    }
  }
  const bin = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) bin[i] = out[i] === 2 ? 1 : 0
  return bin
}

function closeMask(bin, w, h, r) {
  return erode(dilate(bin, w, h, r), w, h, r)
}

function dilate(bin, w, h, r) {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bin[y * w + x]) continue
      const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r)
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r)
      for (let ny = y0; ny <= y1; ny++) {
        let row = ny * w
        for (let nx = x0; nx <= x1; nx++) out[row + nx] = 1
      }
    }
  }
  return out
}

function erode(bin, w, h, r) {
  const out = new Uint8Array(w * h)
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      let ok = 1
      for (let dy = -r; dy <= r && ok; dy++) {
        const row = (y + dy) * w
        for (let dx = -r; dx <= r; dx++) {
          if (!bin[row + (x + dx)]) { ok = 0; break }
        }
      }
      out[y * w + x] = ok
    }
  }
  return out
}

function findQuad(mask, w, h, targetRatio) {
  const visited = new Uint8Array(w * h)
  let best = null
  const imgArea = w * h
  const dirs = [[1,0],[-1,0],[0,1],[0,-1]]
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x
      if (!mask[idx] || visited[idx]) continue
      const q = [idx]
      visited[idx] = 1
      let minX = x, maxX = x, minY = y, maxY = y, count = 0
      const boundary = []
      for (let head = 0; head < q.length; head++) {
        const cur = q[head]
        const cy = (cur / w) | 0
        const cx = cur % w
        count++
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy
        let isBorder = false
        for (let d = 0; d < 4; d++) {
          const nx = cx + dirs[d][0], ny = cy + dirs[d][1]
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) { isBorder = true; continue }
          const ni = ny * w + nx
          if (!mask[ni]) { isBorder = true; continue }
          if (!visited[ni]) { visited[ni] = 1; q.push(ni) }
        }
        if (isBorder) boundary.push({ x: cx, y: cy })
      }
      const areaBox = (maxX - minX) * (maxY - minY)
      if (count < imgArea * 0.03 || areaBox < imgArea * 0.05) continue
      const pts = subsample(boundary.length > 200 ? boundary : boundary, 2000)
      const hull = convexHull(pts)
      if (hull.length < 4) continue
      const quad = simplifyToQuad(hull)
      if (!quad) continue
      const ordered = orderPoints(quad)
      if (!isConvex(ordered)) continue
      const area = polygonArea(ordered)
      if (area < imgArea * 0.06 || area > imgArea * 0.98) continue
      const score = scoreQuad(ordered, area, imgArea, targetRatio)
      if (!best || score > best.score) best = { quad: ordered, score }
    }
  }
  return best
}

function scoreQuad(quad, area, imgArea, targetRatio) {
  const [tl, tr, br, bl] = quad
  const wTop = dist(tl, tr), wBot = dist(bl, br)
  const hL = dist(tl, bl), hR = dist(tr, br)
  const wAvg = (wTop + wBot) / 2
  const hAvg = (hL + hR) / 2
  const aspect = Math.max(wAvg, hAvg) / Math.max(1, Math.min(wAvg, hAvg))
  const tAspect = targetRatio >= 1 ? targetRatio : 1 / targetRatio
  const aspectScore = 1 - Math.min(1, Math.abs(aspect - tAspect) / tAspect)
  const rectArea = wAvg * hAvg
  const rectangularity = Math.min(1, area / Math.max(1, rectArea))
  const areaScore = Math.min(1, area / (imgArea * 0.6))
  // angle score: how close corners are to 90deg
  const ang = [angle(tl, tr, br), angle(tr, br, bl), angle(br, bl, tl), angle(bl, tl, tr)]
  const angScore = 1 - Math.min(1, ang.reduce((s,a)=>s+Math.abs(a-90),0) / 120)
  return aspectScore * 0.35 + rectangularity * 0.25 + areaScore * 0.2 + angScore * 0.2
}

function angle(a, b, c) {
  // angle at b
  const ab = { x: a.x - b.x, y: a.y - b.y }
  const cb = { x: c.x - b.x, y: c.y - b.y }
  const dot = ab.x * cb.x + ab.y * cb.y
  const mag = Math.hypot(ab.x, ab.y) * Math.hypot(cb.x, cb.y)
  if (!mag) return 0
  const cos = clamp(dot / mag, -1, 1)
  return Math.acos(cos) * 180 / Math.PI
}

function isConvex(pts) {
  let sign = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i+1)%pts.length], c = pts[(i+2)%pts.length]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (cross === 0) continue
    const s = cross > 0 ? 1 : -1
    if (!sign) sign = s
    else if (s !== sign) return false
  }
  return true
}

function subsample(pts, max) {
  if (pts.length <= max) return pts
  const step = Math.ceil(pts.length / max)
  const out = []
  for (let i = 0; i < pts.length; i += step) out.push(pts[i])
  return out
}

function convexHull(points) {
  if (points.length < 3) return points.slice()
  const pts = points.slice().sort((a, b) => a.x === b.x ? a.y - b.y : a.x - b.x)
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  upper.pop(); lower.pop()
  return lower.concat(upper)
}

function polygonArea(pts) {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y
  }
  return Math.abs(a) / 2
}

function perpendicularDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return dist(p, a)
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(lenSq)
}

function simplifyToQuad(hull) {
  let eps = 0.008 * perimeter(hull)
  let simplified = rdpClosed(hull, eps)
  let guard = 0
  while (simplified.length > 4 && guard < 80) {
    eps *= 1.35
    simplified = rdpClosed(hull, eps)
    guard++
  }
  if (simplified.length === 4) return simplified
  if (simplified.length < 4) return extremeQuad(hull)
  return pickBestQuad(simplified)
}

function perimeter(pts) {
  let p = 0
  for (let i = 0; i < pts.length; i++) p += dist(pts[i], pts[(i+1)%pts.length])
  return p
}

function rdpClosed(points, eps) {
  if (points.length <= 4) return points.slice()
  let maxD = 0, idx = 0
  for (let i = 1; i < points.length; i++) {
    const d = dist(points[0], points[i])
    if (d > maxD) { maxD = d; idx = i }
  }
  const a = rdpOpen(points.slice(0, idx + 1), eps)
  const b = rdpOpen(points.slice(idx).concat([points[0]]), eps)
  return a.slice(0, -1).concat(b.slice(0, -1))
}

function rdpOpen(points, eps) {
  if (points.length < 3) return points.slice()
  let maxD = 0, idx = 0
  const a = points[0], b = points[points.length - 1]
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], a, b)
    if (d > maxD) { maxD = d; idx = i }
  }
  if (maxD > eps) {
    const left = rdpOpen(points.slice(0, idx + 1), eps)
    const right = rdpOpen(points.slice(idx), eps)
    return left.slice(0, -1).concat(right)
  }
  return [a, b]
}

function extremeQuad(hull) {
  if (hull.length < 4) return null
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity
  let tl, br, tr, bl
  for (const p of hull) {
    const s = p.x + p.y
    const d = p.y - p.x
    if (s < minSum) { minSum = s; tl = p }
    if (s > maxSum) { maxSum = s; br = p }
    if (d < minDiff) { minDiff = d; tr = p }
    if (d > maxDiff) { maxDiff = d; bl = p }
  }
  const pts = [tl, tr, br, bl]
  const uniq = []
  for (const p of pts) {
    if (!uniq.some(q => q.x === p.x && q.y === p.y)) uniq.push(p)
  }
  return uniq.length === 4 ? uniq : null
}

function pickBestQuad(points) {
  let pts = points
  if (pts.length > 10) {
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
    pts = pts.slice().sort((a, b) => dist(b, { x: cx, y: cy }) - dist(a, { x: cx, y: cy })).slice(0, 10)
    pts = convexHull(pts)
  }
  if (pts.length === 4) return pts
  if (pts.length < 4) return extremeQuad(points)
  let best = null, bestArea = 0
  const n = pts.length
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++)
        for (let l = k + 1; l < n; l++) {
          const quad = orderPoints([pts[i], pts[j], pts[k], pts[l]])
          if (!isConvex(quad)) continue
          const a = polygonArea(quad)
          if (a > bestArea) { bestArea = a; best = quad }
        }
  return best || extremeQuad(points)
}

function orderPoints(pts) {
  const sum = pts.map(p => p.x + p.y)
  const diff = pts.map(p => p.y - p.x)
  const tl = pts[sum.indexOf(Math.min(...sum))]
  const br = pts[sum.indexOf(Math.max(...sum))]
  const tr = pts[diff.indexOf(Math.min(...diff))]
  const bl = pts[diff.indexOf(Math.max(...diff))]
  return [tl, tr, br, bl]
}

function alignQuadToTarget(ordered, targetRatio) {
  const [tl, tr, br, bl] = ordered
  const w = (dist(tl, tr) + dist(bl, br)) / 2
  const h = (dist(tl, bl) + dist(tr, br)) / 2
  const quadIsLandscape = w >= h
  const targetIsLandscape = targetRatio >= 1
  if (quadIsLandscape === targetIsLandscape) return [tl, tr, br, bl]
  return [tr, br, bl, tl]
}

function computeOutputSize(ordered, targetRatio) {
  const [tl, tr, br, bl] = ordered
  const widthA = dist(br, bl)
  const widthB = dist(tr, tl)
  const maxW = Math.max(widthA, widthB)
  const heightA = dist(tr, br)
  const heightB = dist(tl, bl)
  const maxH = Math.max(heightA, heightB)
  const targetIsLandscape = targetRatio >= 1

  let outW, outH
  if (targetIsLandscape) {
    outW = Math.round(maxW)
    outH = Math.round(outW / targetRatio)
    if (Math.abs(outH - maxH) > Math.abs(outW - maxW) * 0.6) {
      outH = Math.round(maxH)
      outW = Math.round(outH * targetRatio)
    }
  } else {
    outH = Math.round(maxH)
    outW = Math.round(outH * targetRatio)
    if (Math.abs(outW - maxW) > Math.abs(outH - maxH) * 0.6) {
      outW = Math.round(maxW)
      outH = Math.round(outW / targetRatio)
    }
  }
  outW = clamp(Math.round(outW), 360, 2600)
  outH = clamp(Math.round(outH), 220, 2600)
  if (targetIsLandscape) outH = Math.max(220, Math.round(outW / targetRatio))
  else outW = Math.max(220, Math.round(outH * targetRatio))
  return { w: outW, h: outH }
}

function insetQuad(quad, w, h, frac) {
  const cx = quad.reduce((s,p)=>s+p.x,0)/4
  const cy = quad.reduce((s,p)=>s+p.y,0)/4
  return quad.map(p => ({
    x: clamp(p.x + (cx - p.x) * frac, 0, w - 1),
    y: clamp(p.y + (cy - p.y) * frac, 0, h - 1),
  }))
}

function solveHomography(src, dst) {
  // src -> dst
  const A = []
  const B = []
  for (let i = 0; i < 4; i++) {
    const xs = src[i].x, ys = src[i].y
    const xd = dst[i].x, yd = dst[i].y
    A.push([xs, ys, 1, 0, 0, 0, -xd * xs, -xd * ys]); B.push(xd)
    A.push([0, 0, 0, xs, ys, 1, -yd * xs, -yd * ys]); B.push(yd)
  }
  const h = solve8(A, B)
  if (!h) return null
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]
}

function solve8(A, b) {
  const n = 8
  const M = A.map((row, i) => row.concat([b[i]]))
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r
    if (Math.abs(M[pivot][col]) < 1e-12) return null
    if (pivot !== col) { const t = M[col]; M[col] = M[pivot]; M[pivot] = t }
    const div = M[col][col]
    for (let k = col; k <= n; k++) M[col][k] /= div
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      if (Math.abs(f) < 1e-12) continue
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k]
    }
  }
  return M.map(row => row[n])
}

function warpPerspective(src, sw, sh, quad, outW, outH) {
  const dst = [{x:0,y:0},{x:outW,y:0},{x:outW,y:outH},{x:0,y:outH}]
  const H = solveHomography(dst, quad) // dst -> src
  if (!H) return cropRect(src, sw, sh, quad, outW, outH)
  const out = new Uint8ClampedArray(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const den = H[6]*x + H[7]*y + H[8]
      const sx = (H[0]*x + H[1]*y + H[2]) / den
      const sy = (H[3]*x + H[4]*y + H[5]) / den
      bilinear(src, sw, sh, sx, sy, out, (y * outW + x) * 4)
    }
  }
  return out
}

function bilinear(src, sw, sh, sx, sy, out, di) {
  const x0 = Math.floor(sx), y0 = Math.floor(sy)
  const x1 = x0 + 1, y1 = y0 + 1
  const fx = sx - x0, fy = sy - y0
  const x0c = clamp(x0, 0, sw - 1), x1c = clamp(x1, 0, sw - 1)
  const y0c = clamp(y0, 0, sh - 1), y1c = clamp(y1, 0, sh - 1)
  const i00 = (y0c * sw + x0c) * 4
  const i10 = (y0c * sw + x1c) * 4
  const i01 = (y1c * sw + x0c) * 4
  const i11 = (y1c * sw + x1c) * 4
  const w00 = (1 - fx) * (1 - fy)
  const w10 = fx * (1 - fy)
  const w01 = (1 - fx) * fy
  const w11 = fx * fy
  for (let c = 0; c < 4; c++) {
    out[di + c] = src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11
  }
  if (out[di + 3] === 0) out[di + 3] = 255
}

function cropRect(src, sw, sh, quad, outW, outH) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of quad) { if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y; if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y }
  minX = clamp(Math.floor(minX), 0, sw-1); minY = clamp(Math.floor(minY), 0, sh-1)
  maxX = clamp(Math.ceil(maxX), 0, sw-1); maxY = clamp(Math.ceil(maxY), 0, sh-1)
  const cw = Math.max(1, maxX - minX), ch = Math.max(1, maxY - minY)
  const out = new Uint8ClampedArray(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    const sy = minY + (y / outH) * ch
    for (let x = 0; x < outW; x++) {
      const sx = minX + (x / outW) * cw
      bilinear(src, sw, sh, sx, sy, out, (y * outW + x) * 4)
    }
  }
  return out
}

function enhance(rgba, w, h) {
  const n = w * h
  const histR = new Uint32Array(256), histG = new Uint32Array(256), histB = new Uint32Array(256)
  for (let i = 0, p = 0; i < n; i++, p += 4) { histR[rgba[p]]++; histG[rgba[p+1]]++; histB[rgba[p+2]]++ }
  const clip = Math.floor(n * 0.01)
  const loHi = (hist) => {
    let cum = 0, lo = 0, hi = 255
    for (let i = 0; i < 256; i++) { cum += hist[i]; if (cum > clip) { lo = i; break } }
    cum = 0
    for (let i = 255; i >= 0; i--) { cum += hist[i]; if (cum > clip) { hi = i; break } }
    if (hi <= lo) { lo = 0; hi = 255 }
    return [lo, hi]
  }
  const [rLo,rHi] = loHi(histR), [gLo,gHi] = loHi(histG), [bLo,bHi] = loHi(histB)
  const mapCh = (v, lo, hi) => {
    const t = (v - lo) * 255 / (hi - lo)
    const n = clamp(t, 0, 255) / 255
    const s = n + (n - 0.5) * 0.15
    return clamp(Math.round(clamp(s,0,1) * 255), 0, 255)
  }
  const out = new Uint8ClampedArray(rgba.length)
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[p] = mapCh(rgba[p], rLo, rHi)
    out[p+1] = mapCh(rgba[p+1], gLo, gHi)
    out[p+2] = mapCh(rgba[p+2], bLo, bHi)
    out[p+3] = 255
  }
  return out
}
