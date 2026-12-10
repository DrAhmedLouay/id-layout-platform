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

export async function exportPdf(items, settings) {
  const layout = computeLayout(items, settings)
  const { cardW, cardH, margin, gap, sides } = layout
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

  for (let p = 0; p < layout.pages.length; p++) {
    const pageItems = layout.pages[p]
    const page = pdfDoc.addPage([pageW, pageH])

    let yTop = pageH - mmToPt(margin)
    for (let i = 0; i < pageItems.length; i++) {
      const item = pageItems[i]
      const dx = mmToPt(Number(item.dxMm) || 0)
      const dy = mmToPt(Number(item.dyMm) || 0)
      const y = yTop - mmToPt(cardH) + dy
      const xFront = mmToPt(margin) + dx
      const frontImg = await getEmbedded(item.front?.processed)

      if (frontImg) {
        page.drawImage(frontImg, { x: xFront, y, width: mmToPt(cardW), height: mmToPt(cardH) })
      } else {
        drawPlaceholder(page, xFront, y, cardW, cardH)
      }
      if (settings.showCutMarks) drawCutRect(page, xFront, y, cardW, cardH)

      if (sides === 2) {
        const xBack = mmToPt(margin) + mmToPt(cardW) + mmToPt(gap) + dx
        const backImg = await getEmbedded(item.back?.processed)
        if (backImg) {
          page.drawImage(backImg, { x: xBack, y, width: mmToPt(cardW), height: mmToPt(cardH) })
        } else {
          drawPlaceholder(page, xBack, y, cardW, cardH)
        }
        if (settings.showCutMarks) drawCutRect(page, xBack, y, cardW, cardH)
      }

      yTop = yTop - mmToPt(cardH) - mmToPt(gap)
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
