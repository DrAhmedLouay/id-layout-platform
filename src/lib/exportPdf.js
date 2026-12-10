import { PDFDocument } from 'pdf-lib'
import { saveAs } from 'file-saver'
import { A4, computeLayout } from './layout'

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1]
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function reencodeAsJpeg(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, c.width, c.height)
      ctx.drawImage(img, 0, 0)
      resolve(c.toDataURL('image/jpeg', 0.95))
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

async function embedDataUrl(pdfDoc, dataUrl) {
  if (!dataUrl) return null
  const isPng = dataUrl.startsWith('data:image/png')
  if (isPng) {
    try { return await pdfDoc.embedPng(dataUrlToBytes(dataUrl)) } catch { /* fallthrough */ }
  }
  try {
    return await pdfDoc.embedJpg(dataUrlToBytes(dataUrl))
  } catch {
    const jpegUrl = await reencodeAsJpeg(dataUrl)
    return pdfDoc.embedJpg(dataUrlToBytes(jpegUrl))
  }
}

const mmToPt = (mm) => (mm / 25.4) * 72

async function drawTextAsPng(text, fontSizePx = 32, color = '#111827') {
  const pad = 8
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const font = `${fontSizePx}px "IBM Plex Sans Arabic", Arial, sans-serif`
  ctx.font = font
  const lines = String(text || '').split('\n')
  const widths = lines.map(l => ctx.measureText(l).width)
  const w = Math.ceil(Math.max(10, ...widths) + pad * 2)
  const lineH = Math.ceil(fontSizePx * 1.35)
  const h = Math.ceil(lineH * lines.length + pad * 2)
  canvas.width = w
  canvas.height = h
  const c = canvas.getContext('2d')
  c.font = font
  c.fillStyle = color
  c.textBaseline = 'top'
  c.direction = 'rtl'
  lines.forEach((l, i) => c.fillText(l, pad, pad + i * lineH))
  return { dataUrl: canvas.toDataURL('image/png'), widthPx: w, heightPx: h }
}

export async function exportPdf(items, settings, annotations = []) {
  const layout = computeLayout(items, settings)
  const { margin, gap } = layout
  const pdfDoc = await PDFDocument.create()
  const pageW = mmToPt(A4.widthMm)
  const pageH = mmToPt(A4.heightMm)

  const cache = new Map()
  const getEmbedded = async (dataUrl) => {
    if (!dataUrl) return null
    if (cache.has(dataUrl)) return cache.get(dataUrl)
    const p = embedDataUrl(pdfDoc, dataUrl)
    cache.set(dataUrl, p)
    return p
  }

  // pre-render text annotations as images
  const annRendered = []
  for (const ann of (annotations || [])) {
    if (!ann || !String(ann.text || '').trim()) continue
    const fontPx = Math.max(10, Math.round((Number(ann.fontMm) || 4) * 3.78))
    const r = await drawTextAsPng(ann.text, fontPx, ann.color || '#111827')
    const emb = await getEmbedded(r.dataUrl)
    // width in mm based on pixel size at 96dpi
    const wMm = (r.widthPx / 96) * 25.4
    const hMm = (r.heightPx / 96) * 25.4
    annRendered.push({ emb, xMm: Number(ann.xMm) || 0, yMm: Number(ann.yMm) || 0, wMm, hMm })
  }

  for (let p = 0; p < layout.pages.length; p++) {
    const pageRows = layout.pages[p].rows || []
    const page = pdfDoc.addPage([pageW, pageH])

    let yTop = pageH - mmToPt(margin)
    for (let ri = 0; ri < pageRows.length; ri++) {
      const row = pageRows[ri]
      let xCursor = mmToPt(margin)
      const rowH = row.h || 0
      for (let ci = 0; ci < row.items.length; ci++) {
        const item = row.items[ci]
        const dx = mmToPt(Number(item.dxMm) || 0)
        const dy = mmToPt(Number(item.dyMm) || 0)
        const cardW = item._w
        const cardH = item._h
        const y = yTop - mmToPt(cardH) + dy
        const xFront = xCursor + dx

        const frontImg = await getEmbedded(item.front?.processed)
        if (frontImg) {
          page.drawImage(frontImg, { x: xFront, y, width: mmToPt(cardW), height: mmToPt(cardH) })
        }

        if (item.sides === 2) {
          const xBack = xFront + mmToPt(cardW) + mmToPt(gap)
          const backImg = await getEmbedded(item.back?.processed)
          if (backImg) {
            page.drawImage(backImg, { x: xBack, y, width: mmToPt(cardW), height: mmToPt(cardH) })
          }
        }

        xCursor += mmToPt(item._blockW) + mmToPt(gap)
      }
      yTop = yTop - mmToPt(rowH) - mmToPt(gap)
    }

    // annotations (draw on top)
    for (const ann of annRendered) {
      const x = mmToPt(ann.xMm)
      const y = pageH - mmToPt(ann.yMm) - mmToPt(ann.hMm)
      page.drawImage(ann.emb, { x, y, width: mmToPt(ann.wMm), height: mmToPt(ann.hMm) })
    }
  }

  const bytes = await pdfDoc.save()
  saveAs(new Blob([bytes], { type: 'application/pdf' }), 'ids-layout.pdf')
}

function drawPlaceholder(page, x, y, wMm, hMm) {
  page.drawRectangle({
    x, y, width: mmToPt(wMm), height: mmToPt(hMm),
    borderColor: { type: 'RGB', red: 0.85, green: 0.87, blue: 0.9 },
    borderWidth: 0.5,
    color: { type: 'RGB', red: 0.97, green: 0.98, blue: 0.99 },
  })
}

function drawCutRect(page, x, y, wMm, hMm) {
  page.drawRectangle({
    x, y, width: mmToPt(wMm), height: mmToPt(hMm),
    borderColor: { type: 'RGB', red: 0.6, green: 0.65, blue: 0.72 },
    borderWidth: 0.5,
  })
}
