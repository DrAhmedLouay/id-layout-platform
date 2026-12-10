/* Classic worker: detect document quad and perspective-warp using OpenCV.js. */
let cvReady = null;

async function loadCv() {
  if (self.cv && self.cv.Mat) return self.cv;
  if (cvReady) return cvReady;
  cvReady = (async () => {
    if (!self.cv || !self.cv.Mat) {
      const resp = await fetch('https://docs.opencv.org/4.13.0/opencv.js');
      if (!resp.ok) throw new Error('فشل تحميل OpenCV');
      const code = await resp.text();
      // opencv.js expects a global scope; in module workers `self` is the global.
      (new Function(code)).call(self);
    }
    const cv = self.cv;
    if (!cv) throw new Error('OpenCV غير متاح');
    if (cv.Mat) return cv;
    await new Promise((resolve, reject) => {
      const prev = cv.onRuntimeInitialized;
      cv.onRuntimeInitialized = () => { if (typeof prev === 'function') prev(); resolve(); };
      let n = 0;
      const t = setInterval(() => {
        if (self.cv && self.cv.Mat) { clearInterval(t); resolve(); }
        if (++n > 300) { clearInterval(t); reject(new Error('OpenCV init timeout')); }
      }, 100);
    });
    return self.cv;
  })().catch((e) => { cvReady = null; throw e; });
  return cvReady;
}

self.onmessage = async (e) => {
  const { id, src, width, height, targetRatio } = e.data;
  try {
    const cv = await loadCv();
    const result = detectAndWarp(cv, src, width, height, targetRatio || 85.6 / 54);
    // transfer buffer back
    self.postMessage({ id, ok: true, ...result }, [result.buffer]);
  } catch (err) {
    // Fallback: simple JS detection if opencv fails
    try {
      const result = detectAndWarpFallback(src, width, height, targetRatio || 85.6 / 54);
      self.postMessage({ id, ok: true, ...result }, [result.buffer]);
    } catch (err2) {
      self.postMessage({ id, ok: false, error: String((err2 && err2.message) || (err && err.message) || err2 || err) });
    }
  }
};

function detectAndWarp(cv, srcBuf, w, h, targetRatio) {
  const srcArr = new Uint8ClampedArray(srcBuf);
  // work on a downscaled copy for detection
  const maxDet = 1400;
  const scale = Math.min(1, maxDet / Math.max(w, h));
  const dw = Math.round(w * scale);
  const dh = Math.round(h * scale);

  // build mats
  let srcMat = new cv.Mat(h, w, cv.CV_8UC4);
  srcMat.data.set(srcArr);
  let det = new cv.Mat();
  if (scale < 1) cv.resize(srcMat, det, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
  else det = srcMat.clone();

  let quad = null;
  try {
    quad = findBestQuad(cv, det, dw, dh);
  } catch (e) {
    quad = null;
  }

  let outW, outH, outMat;
  let detected = false;

  if (quad && quad.length === 4) {
    // scale quad to original
    const scaled = quad.map(p => ({ x: p.x / scale, y: p.y / scale }));
    const ordered = alignQuadToTarget(orderPoints(scaled), targetRatio);
    const dims = computeOutputSize(ordered, targetRatio);
    outW = dims.w; outH = dims.h;
    const inset = Math.max(2, Math.round(Math.min(outW, outH) * 0.012));
    const srcQuad = insetQuad(ordered, w, h, 0.006);

    const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
      srcQuad[0].x, srcQuad[0].y,
      srcQuad[1].x, srcQuad[1].y,
      srcQuad[2].x, srcQuad[2].y,
      srcQuad[3].x, srcQuad[3].y,
    ]);
    const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0, outW, 0, outW, outH, 0, outH,
    ]);
    const M = cv.getPerspectiveTransform(srcPts, dstPts);
    outMat = new cv.Mat();
    cv.warpPerspective(srcMat, outMat, M, new cv.Size(outW, outH), cv.INTER_CUBIC, cv.BORDER_REPLICATE, new cv.Scalar());
    srcPts.delete(); dstPts.delete(); M.delete();

    // light enhance
    enhanceMat(cv, outMat);
    // trim tiny border after warp
    outMat = cropBorder(cv, outMat, inset);
    outW = outMat.cols; outH = outMat.rows;
    detected = true;
  } else {
    // No quad found: return resized original (no crop)
    outMat = srcMat.clone();
    outW = outMat.cols; outH = outMat.rows;
    detected = false;
  }

  // ensure RGBA
  let rgba = new cv.Mat();
  if (outMat.channels() === 4) rgba = outMat;
  else if (outMat.channels() === 3) { cv.cvtColor(outMat, rgba, cv.COLOR_RGB2RGBA); outMat.delete(); }
  else { cv.cvtColor(outMat, rgba, cv.COLOR_GRAY2RGBA); outMat.delete(); }

  const outBuf = new Uint8ClampedArray(rgba.data.slice(0));
  const result = { buffer: outBuf.buffer, width: rgba.cols, height: rgba.rows, detected };
  rgba.delete();
  det.delete();
  srcMat.delete();
  return result;
}

function findBestQuad(cv, mat, w, h) {
  const imgArea = w * h;
  let gray = new cv.Mat();
  cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);

  // Strategy A: Canny edges
  let best = null;
  best = contourQuadStrategy(cv, gray, imgArea, 'canny');
  if (best) { gray.delete(); return best; }

  // Strategy B: adaptive threshold
  best = contourQuadStrategy(cv, gray, imgArea, 'adaptive');
  if (best) { gray.delete(); return best; }

  // Strategy C: Otsu threshold
  best = contourQuadStrategy(cv, gray, imgArea, 'otsu');
  if (best) { gray.delete(); return best; }

  // Strategy D: minAreaRect of largest bright/dark blob
  best = minAreaRectStrategy(cv, gray, imgArea);
  gray.delete();
  return best;
}

function contourQuadStrategy(cv, gray, imgArea, mode) {
  let blur = new cv.Mat();
  cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);

  let bin = new cv.Mat();
  if (mode === 'canny') {
    cv.Canny(blur, bin, 40, 120);
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k);
    cv.dilate(bin, bin, k);
    k.delete();
  } else if (mode === 'adaptive') {
    cv.adaptiveThreshold(blur, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 51, 5);
    // invert if mostly white
    const mean = cv.mean(bin)[0];
    if (mean > 127) cv.bitwise_not(bin, bin);
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k);
    k.delete();
    // edges of regions
    let edges = new cv.Mat();
    cv.Canny(bin, edges, 30, 100);
    bin.delete();
    bin = edges;
  } else { // otsu
    cv.threshold(blur, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    const mean = cv.mean(bin)[0];
    if (mean > 127) cv.bitwise_not(bin, bin);
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k);
    k.delete();
    let edges = new cv.Mat();
    cv.Canny(bin, edges, 30, 100);
    bin.delete();
    bin = edges;
  }
  blur.delete();

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(bin, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
  bin.delete(); hierarchy.delete();

  let best = null;
  let bestScore = -1;
  for (let i = 0; i < contours.size(); i++) {
    const cnt = contours.get(i);
    const area = cv.contourArea(cnt);
    if (area < imgArea * 0.08 || area > imgArea * 0.995) { cnt.delete(); continue; }
    const peri = cv.arcLength(cnt, true);
    const epsilons = [0.012, 0.018, 0.025, 0.035, 0.045].map(f => f * peri);
    for (let ei = 0; ei < epsilons.length; ei++) {
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, epsilons[ei], true);
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        const a = cv.contourArea(approx);
        if (a < imgArea * 0.08) { approx.delete(); continue; }
        // score: prefer larger area and aspect ratio close to ID card
        const pts = matToPoints(approx);
        const ordered = orderPoints(pts);
        const wTop = dist(ordered[0], ordered[1]);
        const wBot = dist(ordered[3], ordered[2]);
        const hL = dist(ordered[0], ordered[3]);
        const hR = dist(ordered[1], ordered[2]);
        const aw = (wTop + wBot) / 2;
        const ah = (hL + hR) / 2;
        const aspect = Math.max(aw, ah) / Math.max(1, Math.min(aw, ah));
        const aspectScore = 1 - Math.min(1, Math.abs(aspect - 1.585) / 1.585); // id card ~1.585
        const rectArea = aw * ah;
        const rectangularity = a / Math.max(1, rectArea);
        const score = (a / imgArea) * 0.55 + aspectScore * 0.25 + rectangularity * 0.2;
        if (score > bestScore) {
          bestScore = score;
          best = pts;
        }
      }
      approx.delete();
    }
    cnt.delete();
  }
  contours.delete();

  // accept only decent score
  if (best && bestScore > 0.12) return best;
  return null;
}

function minAreaRectStrategy(cv, gray, imgArea) {
  let blur = new cv.Mat();
  cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
  let bin = new cv.Mat();
  cv.threshold(blur, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  // pick polarity that gives a central-ish blob
  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(bin, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let bestRect = null; let bestArea = 0;
  for (let i = 0; i < contours.size(); i++) {
    const cnt = contours.get(i);
    const area = cv.contourArea(cnt);
    if (area > bestArea && area > imgArea * 0.08 && area < imgArea * 0.98) {
      bestArea = area;
      const rect = cv.minAreaRect(cnt);
      const pts = cv.RotatedRect.points(rect);
      bestRect = pts.map(p => ({ x: p.x, y: p.y }));
    }
    cnt.delete();
  }
  contours.delete(); hierarchy.delete(); bin.delete(); blur.delete();
  return bestRect;
}

function matToPoints(approx) {
  const pts = [];
  for (let i = 0; i < approx.rows; i++) {
    pts.push({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] });
  }
  return pts;
}

function orderPoints(pts) {
  const sum = pts.map(p => p.x + p.y);
  const diff = pts.map(p => p.y - p.x);
  const tl = pts[sum.indexOf(Math.min(...sum))];
  const br = pts[sum.indexOf(Math.max(...sum))];
  const tr = pts[diff.indexOf(Math.min(...diff))];
  const bl = pts[diff.indexOf(Math.max(...diff))];
  return [tl, tr, br, bl];
}

// Rotate corner mapping so the resulting rectangle orientation matches target aspect.
function alignQuadToTarget(ordered, targetRatio) {
  const [tl, tr, br, bl] = ordered;
  const w = (dist(tl, tr) + dist(bl, br)) / 2;
  const h = (dist(tl, bl) + dist(tr, br)) / 2;
  const quadIsLandscape = w >= h;
  const targetIsLandscape = targetRatio >= 1;
  if (quadIsLandscape === targetIsLandscape) return [tl, tr, br, bl];
  // rotate corners 90deg: top edge becomes side
  return [tr, br, bl, tl];
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function computeOutputSize(ordered, targetRatio) {
  const [tl, tr, br, bl] = ordered;
  const widthA = dist(br, bl);
  const widthB = dist(tr, tl);
  const maxW = Math.max(widthA, widthB);
  const heightA = dist(tr, br);
  const heightB = dist(tl, bl);
  const maxH = Math.max(heightA, heightB);
  const targetIsLandscape = targetRatio >= 1;

  // Use the detected size but force exact target ratio (matches placeholder exactly).
  let outW, outH;
  if (targetIsLandscape) {
    outW = Math.round(maxW);
    outH = Math.round(outW / targetRatio);
    // if detected height is much larger, prefer height as base
    if (Math.abs(outH - maxH) > Math.abs(outW - maxW) * 0.6) {
      outH = Math.round(maxH);
      outW = Math.round(outH * targetRatio);
    }
  } else {
    outH = Math.round(maxH);
    outW = Math.round(outH * targetRatio);
    if (Math.abs(outW - maxW) > Math.abs(outH - maxH) * 0.6) {
      outW = Math.round(maxW);
      outH = Math.round(outW / targetRatio);
    }
  }

  outW = clampInt(outW, 360, 2600);
  outH = clampInt(outH, 220, 2600);
  // enforce exact ratio
  if (targetIsLandscape) outH = Math.max(220, Math.round(outW / targetRatio));
  else outW = Math.max(220, Math.round(outH * targetRatio));
  return { w: outW, h: outH };
}

function clampInt(v, a, b) { return Math.max(a, Math.min(b, v|0)); }

function insetQuad(quad, w, h, frac) {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  return quad.map(p => ({
    x: Math.max(0, Math.min(w - 1, p.x + (cx - p.x) * frac)),
    y: Math.max(0, Math.min(h - 1, p.y + (cy - p.y) * frac)),
  }));
}

function cropBorder(cv, mat, px) {
  const p = Math.min(px, Math.floor(mat.cols * 0.03), Math.floor(mat.rows * 0.03));
  if (p < 1) return mat;
  const rect = new cv.Rect(p, p, mat.cols - p * 2, mat.rows - p * 2);
  const cropped = mat.roi(rect);
  const out = cropped.clone();
  cropped.delete();
  mat.delete();
  return out;
}

function enhanceMat(cv, mat) {
  // convert to LAB for lightness CLAHE-like stretch via normalize
  try {
    let lab = new cv.Mat();
    cv.cvtColor(mat, lab, cv.COLOR_RGBA2RGB);
    let rgb = lab;
    // simple contrast stretch per channel
    let channels = new cv.MatVector();
    cv.split(rgb, channels);
    for (let i = 0; i < channels.size(); i++) {
      const ch = channels.get(i);
      let dst = new cv.Mat();
      cv.normalize(ch, dst, 0, 255, cv.NORM_MINMAX);
      // mild gamma/contrast via addWeighted
      cv.addWeighted(dst, 1.15, dst, 0, -15, dst);
      channels.set(i, dst);
      ch.delete();
    }
    let merged = new cv.Mat();
    cv.merge(channels, merged);
    // convert back to RGBA
    cv.cvtColor(merged, mat, cv.COLOR_RGB2RGBA);
    merged.delete(); channels.delete(); rgb.delete();
  } catch (e) {
    // ignore enhancement errors
  }
}

// ---------- Fallback (pure JS) ----------
function detectAndWarpFallback(srcBuf, w, h, targetRatio) {
  // Minimal fallback: just return original
  const out = new Uint8ClampedArray(srcBuf);
  return { buffer: out.buffer, width: w, height: h, detected: false };
}
