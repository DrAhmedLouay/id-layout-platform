export const A4 = { widthMm: 210, heightMm: 297 }

export const PRESETS = {
  national_id: { label: 'البطاقة الوطنية الموحدة (العراق)', widthMm: 85.6, heightMm: 54, icon: `${import.meta.env.BASE_URL}iraq-id-card.png` },
  id_card: { label: 'هوية (بطاقة)', widthMm: 85.6, heightMm: 54 },
  passport: { label: 'جواز سفر', widthMm: 125, heightMm: 88 },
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
  const p = PRESETS[settings.preset] || PRESETS.id_card
  return { w: p.widthMm, h: p.heightMm }
}

export function computeLayout(items, settings) {
  const { w: cardW, h: cardH } = getCardSizeMm(settings)
  const margin = Number(settings.marginMm) || 0
  const gap = Number(settings.gapMm) || 0
  const pairW = cardW * 2 + gap
  const pairH = cardH

  const usableW = A4.widthMm - margin * 2
  const usableH = A4.heightMm - margin * 2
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
