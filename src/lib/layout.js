export const A4 = { widthMm: 210, heightMm: 297 }

export const PRESETS = {
  national_id: { label: 'البطاقة الوطنية الموحدة (العراق)', widthMm: 85.6, heightMm: 54, sides: 2, icon: `${import.meta.env.BASE_URL}iraq-id-card.png` },
  engineers_union_id: { label: 'هوية نقابة المهندسين العراقية', widthMm: 85.6, heightMm: 54, sides: 2, icon: `${import.meta.env.BASE_URL}iraq-engineers-id.png` },
  badge_id: { label: 'باج او هوية تعريفية', widthMm: 54, heightMm: 85.6, sides: 2, icon: `${import.meta.env.BASE_URL}iraq-badge.jpg` },
  residence_card: { label: 'بطاقة سكن', widthMm: 85.6, heightMm: 54, sides: 2, icon: `${import.meta.env.BASE_URL}iraq-residence.jpg` },
  passport: { label: 'جواز السفر العراقي', widthMm: 176, heightMm: 250, sides: 1, icon: `${import.meta.env.BASE_URL}iraq-passport.png` },
  custom: { label: 'مخصص', widthMm: 85.6, heightMm: 54, sides: 2 },
}

export function defaultSettings() {
  return {
    preset: 'national_id',
    cardWidthMm: 85.6,
    cardHeightMm: 54,
    marginMm: 10,
    gapMm: 5,
    showCutMarks: false,
    showLabels: false,
  }
}

export function presetDims(key) {
  const p = PRESETS[key] || PRESETS.national_id
  return { preset: key, widthMm: p.widthMm, heightMm: p.heightMm, sides: p.sides === 1 ? 1 : 2 }
}

export function mmToPx(mm, dpi = 96) {
  return (mm / 25.4) * dpi
}

export function getCardSizeMm(settings) {
  if (settings.preset === 'custom') {
    return { w: Number(settings.cardWidthMm) || 85.6, h: Number(settings.cardHeightMm) || 54 }
  }
  const p = PRESETS[settings.preset] || PRESETS.national_id
  return { w: p.widthMm, h: p.heightMm }
}

export function getSides(settings) {
  if (settings.preset === 'custom') return settings.sides === 1 ? 1 : 2
  const p = PRESETS[settings.preset]
  return p && p.sides === 1 ? 1 : 2
}

function normalizeItem(it) {
  const preset = it.preset && PRESETS[it.preset] ? it.preset : 'national_id'
  const p = PRESETS[preset] || PRESETS.national_id
  const sides = it.sides === 1 ? 1 : (p.sides === 1 ? 1 : 2)
  const w = Number(it.widthMm) || p.widthMm
  const h = Number(it.heightMm) || p.heightMm
  return { ...it, preset, sides, widthMm: w, heightMm: h }
}

export function computeLayout(items, settings) {
  const margin = Number(settings.marginMm) || 0
  const gap = Number(settings.gapMm) || 0
  const usableW = A4.widthMm - margin * 2
  const usableH = A4.heightMm - margin * 2
  const labelH = settings.showLabels ? 4 : 0

  const norm = (items || []).map(normalizeItem)
  // group into rows by height buckets; each row can mix widths
  const rows = []
  let cur = { h: 0, items: [], widthUsed: 0 }
  const flush = () => { if (cur.items.length) rows.push(cur); cur = { h: 0, items: [], widthUsed: 0 } }

  for (const it of norm) {
    const availH = Math.max(10, usableH - labelH)
    const scale = Math.min(1, usableW / ((it.sides === 2 ? it.widthMm * 2 + gap : it.widthMm)), availH / it.heightMm)
    const w = +(it.widthMm * scale).toFixed(2)
    const h = +(it.heightMm * scale).toFixed(2)
    const blockW = it.sides === 2 ? (w * 2 + gap) : w
    const blockH = +(h + labelH).toFixed(2)
    const placed = { ...it, _w: w, _h: h, _blockW: blockW, _blockH: blockH }

    const nextWidth = cur.items.length === 0 ? blockW : (cur.widthUsed + gap + blockW)
    const rowH = Math.max(cur.h, blockH)
    const fitsWidth = nextWidth <= usableW + 0.01
    // start new row if width doesn't fit (keep simple)
    if (cur.items.length > 0 && !fitsWidth) flush()
    // if single item taller than page, still place
    if (cur.items.length === 0) {
      cur.items.push(placed); cur.widthUsed = blockW; cur.h = blockH
    } else {
      cur.items.push(placed); cur.widthUsed = nextWidth; cur.h = Math.max(cur.h, blockH)
    }
  }
  flush()

  // paginate rows by height
  const pages = []
  let page = { rows: [], h: 0 }
  const flushPage = () => { pages.push(page); page = { rows: [], h: 0 } }
  for (const row of rows) {
    const nextH = page.rows.length === 0 ? row.h : (page.h + gap + row.h)
    if (page.rows.length > 0 && nextH > usableH + 0.01) flushPage()
    page.rows.push(row)
    page.h = page.rows.length === 1 ? row.h : (page.h + gap + row.h)
  }
  if (page.rows.length || pages.length === 0) flushPage()
  if (pages.length === 0) pages.push({ rows: [], h: 0 })

  // representative card size for display
  const first = norm[0] || { widthMm: 85.6, heightMm: 54, sides: 2 }
  const repScale = Math.min(1, usableW / ((first.sides === 2 ? first.widthMm * 2 + gap : first.widthMm)), Math.max(10, usableH - labelH) / first.heightMm)
  const cardW = +(first.widthMm * repScale).toFixed(2)
  const cardH = +(first.heightMm * repScale).toFixed(2)

  return { pages, margin, gap, cardW, cardH, sides: getSides(settings), labelH }
}
