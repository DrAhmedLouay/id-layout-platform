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
    showCutMarks: true,
    showLabels: false,
  }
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

export function computeLayout(items, settings) {
  const base = getCardSizeMm(settings)
  const margin = Number(settings.marginMm) || 0
  const gap = Number(settings.gapMm) || 0
  const usableW = A4.widthMm - margin * 2
  const usableH = A4.heightMm - margin * 2
  const sides = getSides(settings)

  let cardW = base.w
  let cardH = base.h
  const totalW = sides === 2 ? (base.w * 2 + gap) : base.w
  const scale = Math.min(1, usableW / totalW, usableH / base.h)
  if (scale < 1) {
    cardW = +(base.w * scale).toFixed(2)
    cardH = +(base.h * scale).toFixed(2)
  }
  const blockW = sides === 2 ? (cardW * 2 + gap) : cardW
  const blockH = cardH

  const cols = Math.max(1, Math.floor((usableW + gap) / (blockW + gap)))
  const rows = Math.max(1, Math.floor((usableH + gap) / (blockH + gap)))
  const perPage = cols * rows

  const pages = []
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage))
  }
  if (pages.length === 0) pages.push([])

  return { pages, cols, rows, perPage, cardW, cardH, margin, gap, pairW: blockW, pairH: blockH, sides }
}
