import { Document, Packer, Paragraph, ImageRun, TextRun, AlignmentType, Header, Footer, Table, TableRow, TableCell, WidthType, BorderStyle, PageBreak, HorizontalPositionRelativeFrom, VerticalPositionRelativeFrom } from 'docx'
import { saveAs } from 'file-saver'
import { A4, computeLayout } from './layout'

const mmToTwip = (mm) => Math.round((mm / 25.4) * 1440)
const mmToEmu = (mm) => Math.round((mm / 25.4) * 914400)

function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(',')[1]
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function reencodeAsPng(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      resolve(c.toDataURL('image/png'))
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

async function toPngBytes(dataUrl) {
  if (!dataUrl) return null
  const src = dataUrl.startsWith('data:image/png') ? dataUrl : await reencodeAsPng(dataUrl)
  return dataUrlToUint8Array(src)
}

async function drawTextPng(text, fontSizePx = 32, color = '#111827') {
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
  return { data: dataUrlToUint8Array(canvas.toDataURL('image/png')), widthPx: w, heightPx: h }
}

function noBorders() {
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
  return { top: none, bottom: none, left: none, right: none, insideH: none, insideV: none }
}

export async function exportDocx(items, settings, annotations = []) {
  const layout = computeLayout(items, settings)
  const { margin, gap } = layout
  const usableW = A4.widthMm - margin * 2

  const annRendered = []
  for (const ann of (annotations || [])) {
    if (!ann || !String(ann.text || '').trim()) continue
    const fontPx = Math.max(10, Math.round((Number(ann.fontMm) || 4) * 3.78))
    const r = await drawTextPng(ann.text, fontPx, ann.color || '#111827')
    const wMm = (r.widthPx / 96) * 25.4
    const hMm = (r.heightPx / 96) * 25.4
    annRendered.push({ ...r, xMm: Number(ann.xMm) || 0, yMm: Number(ann.yMm) || 0, wMm, hMm })
  }

  const children = []

  for (let p = 0; p < layout.pages.length; p++) {
    const pageRows = layout.pages[p].rows || []

    // Render text annotations as absolutely positioned images in a paragraph
    if (annRendered.length > 0) {
      const runs = annRendered.map((a, idx) => new ImageRun({
        type: 'png',
        data: a.data,
        transformation: { width: Math.round(a.widthPx), height: Math.round(a.heightPx) },
        floating: {
          horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: mmToEmu(a.xMm) },
          verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: mmToEmu(a.yMm) },
          behindDocument: false,
          allowOverlap: true,
          zIndex: 10 + idx,
        },
      }))
      children.push(new Paragraph({ children: runs, spacing: { before: 0, after: 0, line: 1 } }))
    }

    for (let ri = 0; ri < pageRows.length; ri++) {
      const row = pageRows[ri]
      const rowCells = []
      let usedW = 0
      for (let ci = 0; ci < row.items.length; ci++) {
        const item = row.items[ci]
        const imgs = []
        const frontBytes = await toPngBytes(item.front?.processed)
        if (frontBytes) {
          imgs.push(new ImageRun({ type: 'png', data: frontBytes, transformation: { width: Math.round((item._w / 25.4) * 96), height: Math.round((item._h / 25.4) * 96) } }))
        }
        if (item.sides === 2) {
          if (imgs.length) imgs.push(new TextRun({ text: ' ' }))
          const backBytes = await toPngBytes(item.back?.processed)
          if (backBytes) {
            imgs.push(new ImageRun({ type: 'png', data: backBytes, transformation: { width: Math.round((item._w / 25.4) * 96), height: Math.round((item._h / 25.4) * 96) } }))
          }
        }
        if (imgs.length === 0) imgs.push(new TextRun({ text: '' }))

        const cellChildren = [new Paragraph({ children: imgs, spacing: { before: 0, after: 0, line: 1 } })]
        if (settings.showLabels) {
          cellChildren.push(new Paragraph({
            children: [new TextRun({ text: item.sides === 1 ? (item.name || '') : `${item.name || ''}`, size: 16, font: 'Arial' })],
            spacing: { before: 40, after: 0 },
            alignment: AlignmentType.CENTER,
          }))
        }
        rowCells.push(new TableCell({
          children: cellChildren,
          width: { size: mmToTwip(item._blockW), type: WidthType.DXA },
          margins: { top: 0, bottom: 0, left: 0, right: mmToTwip(ci < row.items.length - 1 ? gap : 0) },
          borders: noBorders(),
        }))
        usedW += item._blockW + (ci < row.items.length - 1 ? gap : 0)
      }

      // filler cell to keep row left-aligned within usable width
      const rem = Math.max(0, usableW - usedW)
      if (rem > 1) {
        rowCells.push(new TableCell({ children: [new Paragraph('')], width: { size: mmToTwip(rem), type: WidthType.DXA }, borders: noBorders() }))
      }

      children.push(new Table({
        rows: [new TableRow({ children: rowCells })],
        width: { size: mmToTwip(usableW), type: WidthType.DXA },
        borders: noBorders(),
        alignment: AlignmentType.LEFT,
      }))

      if (ri < pageRows.length - 1) {
        children.push(new Paragraph({ children: [new TextRun({ text: '' })], spacing: { before: 0, after: 0, line: Math.max(1, Math.round(gap * 20)) } }))
      }
    }

    if (p < layout.pages.length - 1) {
      children.push(new Paragraph({ children: [new PageBreak()] }))
    }
  }

  if (children.length === 0) children.push(new Paragraph(''))

  const doc = new Document({
    sections: [{
      properties: {
        page: {
          size: { width: mmToTwip(A4.widthMm), height: mmToTwip(A4.heightMm) },
          margin: { top: mmToTwip(margin), bottom: mmToTwip(margin), left: mmToTwip(margin), right: mmToTwip(margin) },
        },
      },
      children,
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: 'المنصة من تصميم وتطوير الدكتور المهندس احمد لؤي احمد', size: 16, font: 'Arial', color: '666666' })],
          })],
        }),
      },
    }],
  })

  const blob = await Packer.toBlob(doc)
  saveAs(blob, 'ids-layout.docx')
}
