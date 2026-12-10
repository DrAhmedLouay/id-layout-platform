/* Worker: detect ID card quad and perspective-warp.
   Tries OpenCV (robust) then falls back to pure-JS detector.
   Protocol in:  {id, src(ArrayBuffer RGBA), width, height, targetRatio}
   Protocol out: {id, ok, buffer, width, height, detected} */

let cvReady = null;

function loadCv() {
  if (self.cv && self.cv.Mat) return Promise.resolve(self.cv);
  if (cvReady) return cvReady;
  cvReady = (async () => {
    const base = 'https://docs.opencv.org/4.10.0/';
    if (!self.cv || !self.cv.Mat) {
      const resp = await fetch(base + 'opencv.js');
      if (!resp.ok) throw new Error('opencv.js fetch failed');
      const code = await resp.text();
      // help emscripten locate wasm when evaluated from blob/module context
      self.Module = {
        locateFile: (path) => (path.endsWith('.wasm') ? base + path : path),
      };
      (0, eval)(code); // indirect eval in global scope
    }
    const cv = self.cv;
    if (!cv) throw new Error('cv missing');
    if (cv.Mat) return cv;
    await new Promise((resolve, reject) => {
      const prev = cv.onRuntimeInitialized;
      cv.onRuntimeInitialized = () => { try { if (typeof prev === 'function') prev(); } catch (_) {} resolve(); };
      let n = 0;
      const t = setInterval(() => {
        if (self.cv && self.cv.Mat) { clearInterval(t); resolve(); }
        if (++n > 300) { clearInterval(t); reject(new Error('cv init timeout')); }
      }, 100);
    });
    return self.cv;
  })().catch((e) => { cvReady = null; throw e; });
  return cvReady;
}

self.onmessage = async (e) => {
  const { id, src, width, height, targetRatio } = e.data;
  const ratio = targetRatio || 85.6 / 54;
  try {
    const cv = await loadCv();
    const res = detectWithCv(cv, src, width, height, ratio);
    if (res && res.detected) {
      self.postMessage({ id, ok: true, ...res }, [res.buffer]);
      return;
    }
    // fallback to pure JS
    const js = detectAndWarpJS(src, width, height, ratio);
    self.postMessage({ id, ok: true, ...js }, [js.buffer]);
  } catch (err) {
    try {
      const js = detectAndWarpJS(src, width, height, ratio);
      self.postMessage({ id, ok: true, ...js }, [js.buffer]);
    } catch (err2) {
      self.postMessage({ id, ok: false, error: String((err2 && err2.message) || err2) });
    }
  }
};

/* ---------------- OpenCV path ---------------- */
function orderPoints(pts) {
  const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const tl = sortedBySum[0];
  const br = sortedBySum[3];
  const remaining = [sortedBySum[1], sortedBySum[2]];
  const sortedByDiff = remaining.sort((a, b) => (a.y - a.x) - (b.y - b.x));
  const tr = sortedByDiff[0];
  const bl = sortedByDiff[1];
  return [tl, tr, br, bl];
}
function getDistance(p1, p2) { return Math.hypot(p2.x - p1.x, p2.y - p1.y); }

function detectWithCv(cv, srcBuf, w, h, targetRatio) {
  const srcArr = new Uint8ClampedArray(srcBuf);
  let src = cv.matFromImageData({ data: srcArr, width: w, height: h });
  let gray = new cv.Mat();
  let blurred = new cv.Mat();
  let edges = new cv.Mat();
  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  let resized = new cv.Mat();
  try {
    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(src.cols, src.rows));
    cv.resize(src, resized, new cv.Size(0, 0), scale, scale, cv.INTER_AREA);

    cv.cvtColor(resized, gray, cv.COLOR_RGBA2GRAY);
    // contrast normalize
    try {
      const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
      clahe.apply(gray, gray);
      clahe.delete();
    } catch (_) {
      cv.equalizeHist(gray, gray);
    }
    cv.bilateralFilter(gray, blurred, 9, 75, 75);

    const meanVal = cv.mean(blurred)[0];
    const lowerThresh = Math.max(20, 0.5 * meanVal);
    const upperThresh = Math.min(220, 1.33 * meanVal);
    cv.Canny(blurred, edges, lowerThresh, upperThresh);

    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);
    cv.dilate(edges, edges, kernel);
    kernel.delete();

    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const imgArea = resized.cols * resized.rows;
    let bestQuad = null;
    let maxScore = 0;
    const targetAspect = targetRatio >= 1 ? targetRatio : 1 / targetRatio;
    const ratioTol = 0.35;

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < imgArea * 0.06 || area > imgArea * 0.98) { cnt.delete(); continue; }
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        const pts = [];
        for (let j = 0; j < 4; j++) {
          pts.push({ x: approx.data32S[j * 2] / scale, y: approx.data32S[j * 2 + 1] / scale });
        }
        const [tl, tr, br, bl] = orderPoints(pts);
        const widthTop = getDistance(tl, tr);
        const widthBottom = getDistance(bl, br);
        const heightLeft = getDistance(tl, bl);
        const heightRight = getDistance(tr, br);
        const avgW = (widthTop + widthBottom) / 2;
        const avgH = (heightLeft + heightRight) / 2;
        if (avgW < 40 || avgH < 40) { approx.delete(); cnt.delete(); continue; }
        const aspect = Math.max(avgW, avgH) / Math.min(avgW, avgH);
        const aspectDiff = Math.abs(aspect - targetAspect);
        if (aspectDiff <= ratioTol) {
          // rectangularity
          const rectArea = avgW * avgH;
          const rectangularity = Math.min(1, (area / (scale*scale)) / Math.max(1, rectArea));
          const score = (area / imgArea) * 0.55 + (1 - aspectDiff / targetAspect) * 0.25 + rectangularity * 0.2;
          if (score > maxScore) { maxScore = score; bestQuad = [tl, tr, br, bl]; }
        }
      }
      approx.delete();
      cnt.delete();
    }

    if (!bestQuad) {
      return { buffer: srcArr.buffer, width: w, height: h, detected: false };
    }

    // Warp to exact target aspect, axis-aligned
    const [tl, tr, br, bl] = bestQuad;
    const quadW = (getDistance(tl, tr) + getDistance(bl, br)) / 2;
    const quadH = (getDistance(tl, bl) + getDistance(tr, br)) / 2;
    const targetIsLandscape = targetRatio >= 1;
    const quadIsLandscape = quadW >= quadH;

    let srcPtsOrdered = [tl, tr, br, bl];
    // rotate corner mapping so orientation matches target
    if (quadIsLandscape !== targetIsLandscape) {
      srcPtsOrdered = [tr, br, bl, tl];
    }

    // compute output size (high res, exact aspect)
    let outW, outH;
    const base = Math.max(quadW, quadH);
    if (targetIsLandscape) { outW = Math.round(base); outH = Math.round(outW / targetRatio); }
    else { outH = Math.round(base); outW = Math.round(outH * targetRatio); }
    outW = Math.max(600, Math.min(2600, outW));
    outH = Math.max(380, Math.min(2600, outH));
    if (targetIsLandscape) outH = Math.max(380, Math.round(outW / targetRatio));
    else outW = Math.max(380, Math.round(outH * targetRatio));

    // small inset to trim shadow/border
    const inset = 0.008;
    const cx = (srcPtsOrdered[0].x + srcPtsOrdered[1].x + srcPtsOrdered[2].x + srcPtsOrdered[3].x) / 4;
    const cy = (srcPtsOrdered[0].y + srcPtsOrdered[1].y + srcPtsOrdered[2].y + srcPtsOrdered[3].y) / 4;
    const insetPts = srcPtsOrdered.map(p => ({
      x: Math.max(0, Math.min(w - 1, p.x + (cx - p.x) * inset)),
      y: Math.max(0, Math.min(h - 1, p.y + (cy - p.y) * inset)),
    }));

    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      insetPts[0].x, insetPts[0].y,
      insetPts[1].x, insetPts[1].y,
      insetPts[2].x, insetPts[2].y,
      insetPts[3].x, insetPts[3].y,
    ]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0,0, outW,0, outW,outH, 0,outH]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    let warped = new cv.Mat();
    cv.warpPerspective(src, warped, M, new cv.Size(outW, outH), cv.INTER_CUBIC, cv.BORDER_REPLICATE);

    // mild enhancement (normalize contrast)
    try {
      let rgb = new cv.Mat();
      cv.cvtColor(warped, rgb, cv.COLOR_RGBA2RGB);
      let channels = new cv.MatVector();
      cv.split(rgb, channels);
      for (let c = 0; c < channels.size(); c++) {
        const ch = channels.get(c);
        const dst = new cv.Mat();
        cv.normalize(ch, dst, 5, 250, cv.NORM_MINMAX);
        channels.set(c, dst);
        ch.delete();
      }
      const merged = new cv.Mat();
      cv.merge(channels, merged);
      cv.cvtColor(merged, warped, cv.COLOR_RGB2RGBA);
      merged.delete(); channels.delete(); rgb.delete();
    } catch (_) {}

    const out = new Uint8ClampedArray(warped.data);
    const result = { buffer: out.buffer, width: warped.cols, height: warped.rows, detected: true };
    srcTri.delete(); dstTri.delete(); M.delete(); warped.delete();
    return result;
  } finally {
    src.delete(); gray.delete(); blurred.delete(); edges.delete(); contours.delete(); hierarchy.delete(); resized.delete();
  }
}
function detectAndWarpJS(srcBuf, w, h, targetRatio) {
  // srcBuf is a Uint8ClampedArray (RGBA) transferred
  const src = new Uint8ClampedArray(srcBuf)
  // downscale for detection
  const maxDet = 700
  const scale = Math.min(1, maxDet / Math.max(w, h))
  const dw = Math.round(w * scale)
  const dh = Math.round(h * scale)
  const small = resizeRGBA(src, w, h, dw, dh)
  const gray = toGray(small, dw, dh)
  const mask = foregroundMask(gray, dw, dh)

  const quad = findQuad(mask, dw, dh)
  if (!quad) {
    // no detection: return original
    return { buffer: src.buffer, width: w, height: h, detected: false }
  }

  // scale quad back to original coords
  const sQuad = quad.map(p => ({ x: p.x / scale, y: p.y / scale }))
  let [tl, tr, br, bl] = orderPoints(sQuad)

  const widthA = dist(br, bl)
  const widthB = dist(tr, tl)
  const maxWRaw = Math.max(widthA, widthB)
  const heightA = dist(tr, br)
  const heightB = dist(tl, bl)
  const maxHRaw = Math.max(heightA, heightB)

  if (maxWRaw < 80 || maxHRaw < 50) {
    return { buffer: src.buffer, width: w, height: h, detected: false }
  }

  // Determine orientation and enforce exact target aspect ratio so output is parallel to placeholder.
  const quadIsLandscape = maxWRaw >= maxHRaw
  const targetIsLandscape = targetRatio >= 1
  // If orientations mismatch, rotate the quad mapping by 90deg (swap corners)
  if (quadIsLandscape !== targetIsLandscape) {
    // rotate corner assignment: tl,tr,br,bl -> tr,br,bl,tl
    [tl, tr, br, bl] = [tr, br, bl, tl]
  }

  // compute output size: use longer detected side as base, force exact ratio
  const baseW = Math.max(maxWRaw, maxHRaw)
  let outW, outH
  if (targetIsLandscape) {
    outW = Math.round(baseW)
    outH = Math.round(outW / targetRatio)
  } else {
    outH = Math.round(baseW)
    outW = Math.round(outH * targetRatio)
  }
  outW = clamp(outW, 200, 2200)
  outH = clamp(outH, 120, 2200)
  // re-snap exact ratio after clamp
  if (targetIsLandscape) outH = Math.max(120, Math.round(outW / targetRatio))
  else outW = Math.max(120, Math.round(outH * targetRatio))

  // small inset to remove background edge bleed
  const inset = Math.max(1, Math.round(Math.min(outW, outH) * 0.008))
  const srcQuad = insetQuad([tl, tr, br, bl], w, h, 0.004)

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
  // simple separable box blur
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

function foregroundMask(gray, w, h) {
  const blur = boxBlur(gray, w, h, 2)
  // Sobel magnitude
  const mag = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = -blur[i - w - 1] - 2 * blur[i - 1] - blur[i + w - 1] + blur[i - w + 1] + 2 * blur[i + 1] + blur[i + w + 1]
      const gy = -blur[i - w - 1] - 2 * blur[i - w] - blur[i - w + 1] + blur[i + w - 1] + 2 * blur[i + w] + blur[i + w + 1]
      const m = Math.min(255, (Math.abs(gx) + Math.abs(gy)) >> 2)
      mag[i] = m
    }
  }
  // threshold: Otsu-ish simple adaptive
  let sum = 0; for (let i = 0; i < mag.length; i++) sum += mag[i]
  const mean = sum / mag.length
  let variance = 0; for (let i = 0; i < mag.length; i++) { const d = mag[i] - mean; variance += d * d }
  const std = Math.sqrt(variance / mag.length)
  const thresh = Math.max(10, Math.min(60, mean + std * 0.8))

  const bin = new Uint8Array(w * h)
  for (let i = 0; i < mag.length; i++) bin[i] = mag[i] > thresh ? 1 : 0

  // dilate then erode (close) to fill gaps
  const dil = dilate(bin, w, h, 2)
  const closed = erode(dil, w, h, 2)
  return closed
}

function dilate(bin, w, h, r) {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bin[y * w + x]) continue
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy; if (ny < 0 || ny >= h) continue
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx; if (nx < 0 || nx >= w) continue
          out[ny * w + nx] = 1
        }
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
        for (let dx = -r; dx <= r; dx++) {
          if (!bin[(y + dy) * w + (x + dx)]) { ok = 0; break }
        }
      }
      out[y * w + x] = ok
    }
  }
  return out
}

function findQuad(mask, w, h) {
  // collect boundary points of foreground regions; pick largest component by bbox area
  const visited = new Uint8Array(w * h)
  let bestPts = null
  let bestArea = 0
  const imgArea = w * h

  const dirs = [[1,0],[-1,0],[0,1],[0,-1]]
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x
      if (!mask[idx] || visited[idx]) continue
      // BFS to collect component and its boundary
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
      const area = (maxX - minX) * (maxY - minY)
      if (count < imgArea * 0.03) continue // too small
      if (area > bestArea) {
        bestArea = area
        bestPts = boundary.length > 0 ? boundary : q.map(i => ({ x: i % w, y: (i / w) | 0 }))
      }
    }
  }

  if (!bestPts || bestArea < imgArea * 0.05) return null

  // subsample boundary points for speed
  const pts = subsample(bestPts, 1500)
  const hull = convexHull(pts)
  if (hull.length < 4) return null
  const quad = simplifyToQuad(hull)
  if (!quad) return null

  // sanity: quad area must be reasonable
  const qa = polygonArea(quad)
  if (qa < imgArea * 0.05 || qa > imgArea * 0.99) return null
  return quad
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
  // Ramer-Douglas-Peucker until we get <= 4 points, then pick best 4
  let eps = 2
  let simplified = rdpClosed(hull, eps)
  let guard = 0
  while (simplified.length > 4 && guard < 60) {
    eps *= 1.5
    simplified = rdpClosed(hull, eps)
    guard++
  }
  if (simplified.length === 4) return simplified
  if (simplified.length < 4) {
    // fallback: pick 4 extreme points
    return extremeQuad(hull)
  }
  // more than 4: pick 4 points that maximize area
  return pickBestQuad(simplified)
}

function rdpClosed(points, eps) {
  if (points.length <= 4) return points.slice()
  // find farthest pair to split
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
  // pick points with min sum, max sum, min diff, max diff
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
  // ensure unique
  const uniq = []
  for (const p of pts) {
    if (!uniq.some(q => q.x === p.x && q.y === p.y)) uniq.push(p)
  }
  return uniq.length === 4 ? uniq : null
}

function pickBestQuad(points) {
  // if small number of points, try combinations; else reduce
  let pts = points
  if (pts.length > 8) {
    // keep 8 most distant from centroid
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
    pts = pts.slice().sort((a, b) => dist(b, { x: cx, y: cy }) - dist(a, { x: cx, y: cy })).slice(0, 8)
    pts = convexHull(pts)
  }
  if (pts.length === 4) return pts
  if (pts.length < 4) return extremeQuad(points)
  let best = null, bestArea = 0
  const n = pts.length
  // brute force combinations C(n,4) (n <= 8 => 70)
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++)
        for (let l = k + 1; l < n; l++) {
          const quad = [pts[i], pts[j], pts[k], pts[l]]
          const a = polygonArea(quad)
          if (a > bestArea) { bestArea = a; best = quad }
        }
  return best ? orderPoints(best) : extremeQuad(points)
}

function solveHomography(src, dst) {
  // src, dst: arrays of 4 {x,y}, map src -> dst
  // solve Ah = b for 8 unknowns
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
  // Gaussian elimination with partial pivoting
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

function invert3(m) {
  // m is 9 elements row-major
  const [a,b,c,d,e,f,g,h,i] = m
  const A = e*i - f*h, B = -(d*i - f*g), C = d*h - e*g
  const D = -(b*i - c*h), E = a*i - c*g, F = -(a*h - b*g)
  const G = b*f - c*e, H = -(a*f - c*d), I = a*e - b*d
  const det = a*A + b*B + c*C
  if (Math.abs(det) < 1e-12) return null
  const invDet = 1 / det
  return [A*invDet, D*invDet, G*invDet, B*invDet, E*invDet, H*invDet, C*invDet, F*invDet, I*invDet]
}

function warpPerspective(src, sw, sh, quad, outW, outH) {
  // quad is [tl,tr,br,bl] in source coords
  const dst = [{x:0,y:0},{x:outW,y:0},{x:outW,y:outH},{x:0,y:outH}]
  const H = solveHomography(dst, quad) // maps dst -> src
  if (!H) {
    // fallback: just crop bounding rect
    return cropRect(src, sw, sh, quad, outW, outH)
  }
  const out = new Uint8ClampedArray(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const den = H[6]*x + H[7]*y + H[8]
      const sx = (H[0]*x + H[1]*y + H[2]) / den
      const sy = (H[3]*x + H[4]*y + H[5]) / den
      const di = (y * outW + x) * 4
      bilinear(src, sw, sh, sx, sy, out, di)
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

function insetQuad(quad, w, h, frac) {
  // Move each corner slightly toward centroid to trim edge/background.
  const cx = quad.reduce((s,p)=>s+p.x,0)/4
  const cy = quad.reduce((s,p)=>s+p.y,0)/4
  return quad.map(p => ({
    x: clamp(p.x + (cx - p.x) * frac, 0, w - 1),
    y: clamp(p.y + (cy - p.y) * frac, 0, h - 1),
  }))
}

function enhance(rgba, w, h) {
  // Mild contrast + white-balance stretch to make ID readable without heavy distortion.
  const n = w * h
  // sample histogram per channel
  const histR = new Uint32Array(256), histG = new Uint32Array(256), histB = new Uint32Array(256)
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    histR[rgba[p]]++; histG[rgba[p+1]]++; histB[rgba[p+2]]++
  }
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
    // slight contrast S-curve
    const n = clamp(t, 0, 255) / 255
    const s = n + (n - 0.5) * 0.18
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
