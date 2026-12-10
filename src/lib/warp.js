export function orderPoints(pts) {
  const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y))
  const tl = sortedBySum[0]
  const br = sortedBySum[3]
  const remaining = [sortedBySum[1], sortedBySum[2]]
  const sortedByDiff = remaining.sort((a, b) => (a.y - a.x) - (b.y - b.x))
  const tr = sortedByDiff[0]
  const bl = sortedByDiff[1]
  return [tl, tr, br, bl]
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y) }
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v) }

function solveHomography(src, dst) {
  const A = []
  const B = []
  for (let i = 0; i < 4; i++) {
    const xs = src[i].x, ys = src[i].y
    const xd = dst[i].x, yd = dst[i].y
    A.push([xs, ys, 1, 0, 0, 0, -xd * xs, -xd * ys]); B.push(xd)
    A.push([0, 0, 0, xs, ys, 1, -yd * xs, -yd * ys]); B.push(yd)
  }
  const n = 8
  const M = A.map((row, i) => row.concat([B[i]]))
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
  const h = M.map(row => row[n])
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]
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

export function warpPerspectiveFromImageData(srcImageData, quadPoints, targetRatio) {
  const sw = srcImageData.width
  const sh = srcImageData.height
  const src = srcImageData.data
  const [tl, tr, br, bl] = orderPoints(quadPoints)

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
      outH = Math.round(maxH); outW = Math.round(outH * targetRatio)
    }
  } else {
    outH = Math.round(maxH)
    outW = Math.round(outH * targetRatio)
    if (Math.abs(outW - maxW) > Math.abs(outH - maxH) * 0.6) {
      outW = Math.round(maxW); outH = Math.round(outW / targetRatio)
    }
  }
  outW = clamp(Math.round(outW), 300, 2600)
  outH = clamp(Math.round(outH), 180, 2600)
  if (targetIsLandscape) outH = Math.max(180, Math.round(outW / targetRatio))
  else outW = Math.max(180, Math.round(outH * targetRatio))

  // inset slightly
  const cx = (tl.x + tr.x + br.x + bl.x) / 4
  const cy = (tl.y + tr.y + br.y + bl.y) / 4
  const inset = 0.004
  const quad = [tl, tr, br, bl].map(p => ({ x: p.x + (cx - p.x) * inset, y: p.y + (cy - p.y) * inset }))

  const dst = [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }]
  const H = solveHomography(dst, quad) // dst -> src
  if (!H) return null
  const out = new Uint8ClampedArray(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const den = H[6] * x + H[7] * y + H[8]
      const sx = (H[0] * x + H[1] * y + H[2]) / den
      const sy = (H[3] * x + H[4] * y + H[5]) / den
      bilinear(src, sw, sh, sx, sy, out, (y * outW + x) * 4)
    }
  }
  return { data: out, width: outW, height: outH }
}
