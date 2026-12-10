export const A4 = { widthMm: 210, heightMm: 297 }

export const PRESETS = {
  national_id: { label: 'البطاقة الوطنية الموحدة (العراق)', widthMm: 85.6, heightMm: 54, icon: `${import.meta.env.BASE_URL}iraq-id-card.png` },
  residence_card: { label: 'بطاقة سكن', widthMm: 85.6, heightMm: 54, icon: `${import.meta.env.BASE_URL}iraq-residence.jpg` },
  passport: { label: 'جواز السفر العراقي', widthMm: 176, heightMm: 250, icon: `${import.meta.env.BASE_URL}iraq-passport.png` },
  custom: { label: 'مخصص', widthMm: 85.6, heightMm: 54 },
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

export function computeLayout(items, settings) {
  const base = getCardSizeMm(settings)
  const margin = Number(settings.marginMm) || 0
  const gap = Number(settings.gapMm) || 0
  const usableW = A4.widthMm - margin * 2
  const usableH = A4.heightMm - margin * 2

  // auto-fit: scale down so a front+back pair fits on A4
  let cardW = base.w
  let cardH = base.h
  const scale = Math.min(1, (usableW - gap) / (base.w * 2), usableH / base.h)
  if (scale < 1) {
    cardW = +((base.w * scale)).toFixed(2)
    cardH = +((base.h * scale)).toFixed(2)
  }
  const pairW = cardW * 2 + gap
  const pairH = cardH

  const cols = Math.max(1, Math.floor((usableW + gap) / (pairW + gap)))
  const rows = Math.max(1, Math.floor((usableH + gap) / (pairH + gap)))
  const perPage = cols * rows

  const pages = []
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage))
  }
  if (pages.length === 0) pages.push([])

  return { pages, cols, rows, perPage, cardW, cardH, margin, gap, pairW, pairH }
}
