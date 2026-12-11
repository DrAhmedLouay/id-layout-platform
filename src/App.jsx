import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Upload, Download, Trash2, RotateCw, ScanLine, Plus, Printer,
  CreditCard, Settings2, ImagePlus, Loader2, CheckCircle2, AlertCircle, Save, FolderOpen
} from 'lucide-react'
import { detectAndWarp, readFileAsDataUrl, rotateDataUrl, loadImage, applyAdjustments, DEFAULT_ADJUSTMENTS } from './lib/image'
import { warpPerspectiveFromImageData } from './lib/warp'
import ManualQuadCropper from './components/ManualQuadCropper.jsx'
import { A4, PRESETS, computeLayout, defaultSettings, getCardSizeMm, presetDims } from './lib/layout'
import { exportPdf } from './lib/exportPdf'

let uid = 0
const newId = () => `id_${Date.now()}_${uid++}`

function emptySide() {
  return { src: null, processed: null, processedBase: null, adjustments: { ...DEFAULT_ADJUSTMENTS }, name: null, detected: false, processing: false, error: null }
}

function newItem(name = 'وثيقة', preset = 'national_id') {
  const d = presetDims(preset)
  return {
    id: newId(),
    name,
    front: emptySide(),
    back: emptySide(),
    dxMm: 0,
    dyMm: 0,
    preset: d.preset,
    widthMm: d.widthMm,
    heightMm: d.heightMm,
    sides: d.sides,
  }
}

export default function App() {
  const [settings, setSettings] = useState(defaultSettings())
  const [items, setItems] = useState([newItem('وثيقة 1', 'national_id')])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [manual, setManual] = useState(null) // {itemId, side, src, quad}
  const [annotations, setAnnotations] = useState([])
  const [annDraft, setAnnDraft] = useState({ text: '', xMm: 10, yMm: 10, fontMm: 4, color: '#111827' })
  const [dragAnn, setDragAnn] = useState(null) // {id, offsetX, offsetY, pageIndex}

  const layout = useMemo(() => computeLayout(items, settings), [items, settings])
  const cardSize = useMemo(() => getCardSizeMm(settings), [settings])
  const sides = (PRESETS[settings.preset]?.sides === 1) ? 1 : 2

  const showNotice = (type, text) => {
    setNotice({ type, text })
    setTimeout(() => setNotice(null), 3500)
  }

  const updateItem = (id, patch) => {
    setItems(prev => prev.map(it => it.id === id ? { ...it, ...patch } : it))
  }

  const updateSide = (id, side, patch) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it
      return { ...it, [side]: { ...it[side], ...patch } }
    }))
  }

  const handleFile = async (itemId, side, file) => {
    if (!file) return
    const src = await readFileAsDataUrl(file)
    updateSide(itemId, side, { src, processed: null, processedBase: null, adjustments: { ...DEFAULT_ADJUSTMENTS }, name: file.name, detected: false, processing: true, error: null, quad: null })
    try {
      const targetRatio = cardSize.w / cardSize.h
      const res = await detectAndWarp(src, { maxSide: 1800, targetRatio })
      const base = res.dataUrl
      updateSide(itemId, side, { processed: base, processedBase: base, width: res.width, height: res.height, detected: res.detected, processing: false, quad: res.quad || null })
    } catch (e) {
      updateSide(itemId, side, { processed: src, processedBase: src, processing: false, error: 'فشلت المعالجة التلقائية، تم استخدام الصورة الأصلية.' })
    }
  }

  const onBulkFiles = async (fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length) return
    setBusy(true)
    const isPlaceholderOnly = items.length === 1 && !items[0].front.src && !items[0].back.src
    const baseCount = isPlaceholderOnly ? 0 : items.length
    const created = []
    const step = sides === 1 ? 1 : 2
    for (let i = 0; i < files.length; i += step) {
      created.push(newItem(`وثيقة ${baseCount + created.length + 1}`, settings.preset))
    }
    setItems(prev => {
      const base = (prev.length === 1 && !prev[0].front.src && !prev[0].back.src) ? [] : prev
      return [...base, ...created]
    })

    const targetRatio = cardSize.w / cardSize.h
    for (let i = 0; i < files.length; i++) {
      const pairIdx = Math.floor(i / step)
      const side = sides === 1 ? 'front' : (i % 2 === 0 ? 'front' : 'back')
      const itemId = created[pairIdx].id
      const file = files[i]
      try {
        const src = await readFileAsDataUrl(file)
        updateSide(itemId, side, { src, name: file.name, processing: true, error: null })
        const res = await detectAndWarp(src, { maxSide: 1800, targetRatio })
        const base = res.dataUrl
        updateSide(itemId, side, { processed: base, processedBase: base, width: res.width, height: res.height, detected: res.detected, processing: false, name: file.name, src, quad: res.quad || null, adjustments: { ...DEFAULT_ADJUSTMENTS } })
      } catch (e) {
        updateSide(itemId, side, { processing: false, error: 'فشل معالجة الصورة' })
      }
    }
    setBusy(false)
    showNotice('ok', `تم استيراد ${files.length} صورة`)
  }

  const addEmptyItem = () => setItems(prev => [...prev, newItem(`وثيقة ${prev.length + 1}`, settings.preset)])

  const removeItem = (id) => {
    setItems(prev => {
      const next = prev.filter(it => it.id !== id)
      return next.length ? next : [newItem('وثيقة 1')]
    })
  }

  const moveItem = (id, dir) => {
    setItems(prev => {
      const idx = prev.findIndex(it => it.id === id)
      if (idx < 0) return prev
      const j = idx + dir
      if (j < 0 || j >= prev.length) return prev
      const next = [...prev]
      const [m] = next.splice(idx, 1)
      next.splice(j, 0, m)
      return next
    })
  }

  const moveItemTo = (id, targetIndex) => {
    setItems(prev => {
      const idx = prev.findIndex(it => it.id === id)
      if (idx < 0) return prev
      const j = Math.max(0, Math.min(prev.length - 1, targetIndex))
      if (j === idx) return prev
      const next = [...prev]
      const [m] = next.splice(idx, 1)
      next.splice(j, 0, m)
      return next
    })
  }

  const nudgeItem = (id, dx, dy) => {
    updateItem(id, {
      dxMm: (items.find(x => x.id === id)?.dxMm || 0) + dx,
      dyMm: (items.find(x => x.id === id)?.dyMm || 0) + dy,
    })
  }

  const resetItemPos = (id) => updateItem(id, { dxMm: 0, dyMm: 0 })

  const changeItemPreset = (id, presetKey) => {
    const d = presetDims(presetKey)
    setItems(prev => prev.map(it => it.id === id ? { ...it, preset: d.preset, widthMm: d.widthMm, heightMm: d.heightMm, sides: d.sides } : it))
  }

  const rotateSide = async (id, side) => {
    const it = items.find(x => x.id === id)
    if (!it || !it[side]?.processedBase) return
    const r = await rotateDataUrl(it[side].processedBase, 90)
    const adj = it[side].adjustments || DEFAULT_ADJUSTMENTS
    const out = await applyAdjustments(r.dataUrl, adj)
    updateSide(id, side, { processedBase: r.dataUrl, processed: out.dataUrl, width: out.width, height: out.height })
  }

  const reprocessSide = async (id, side) => {
    const it = items.find(x => x.id === id)
    if (!it || !it[side]?.src) return
    updateSide(id, side, { processing: true, error: null })
    try {
      const targetRatio = cardSize.w / cardSize.h
      const res = await detectAndWarp(it[side].src, { maxSide: 1800, targetRatio })
      const base = res.dataUrl
      updateSide(id, side, { processed: base, processedBase: base, width: res.width, height: res.height, detected: res.detected, processing: false, quad: res.quad || null, adjustments: { ...DEFAULT_ADJUSTMENTS } })
    } catch (e) {
      updateSide(id, side, { processing: false, error: 'فشلت إعادة المعالجة' })
    }
  }

  const adjustTimers = useRef({})
  const itemsRef = useRef(items)
  const adjRef = useRef({})
  itemsRef.current = items

  const updateAdjustments = (id, side, patch) => {
    const key = `${id}:${side}`
    const current = itemsRef.current.find(x => x.id === id)
    const curSide = current?.[side] || {}
    const base = curSide.processedBase || curSide.processed || curSide.src
    const baseAdj = curSide.adjustments || adjRef.current[key] || DEFAULT_ADJUSTMENTS
    const nextAdj = { ...baseAdj, ...patch }
    adjRef.current[key] = nextAdj

    setItems(prev => prev.map(it => {
      if (it.id !== id) return it
      return { ...it, [side]: { ...(it[side] || {}), adjustments: nextAdj } }
    }))

    if (!base) return
    clearTimeout(adjustTimers.current[key])
    adjustTimers.current[key] = setTimeout(async () => {
      const snapAdj = adjRef.current[key]
      const snapIt = itemsRef.current.find(x => x.id === id)
      const snapBase = snapIt?.[side]?.processedBase || snapIt?.[side]?.processed || snapIt?.[side]?.src || base
      if (!snapAdj || !snapBase) return
      try {
        const out = await applyAdjustments(snapBase, snapAdj)
        // apply only if this is still the latest adjustment
        if (adjRef.current[key] !== snapAdj) return
        setItems(prev => prev.map(curIt => {
          if (curIt.id !== id) return curIt
          return { ...curIt, [side]: { ...curIt[side], processed: out.dataUrl, width: out.width, height: out.height } }
        }))
      } catch (_) {
        // ignore adjustment failure
      }
    }, 60)
  }

  const openManualCrop = (id, side) => {
    const it = items.find(x => x.id === id)
    if (!it || !it[side]?.src) return
    setManual({ itemId: id, side, src: it[side].src, quad: it[side].quad || null })
  }

  const applyManualCrop = async (points) => {
    if (!manual) return
    const { itemId, side, src } = manual
    setManual(null)
    updateSide(itemId, side, { processing: true, error: null })
    try {
      const img = await loadImage(src)
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const targetRatio = cardSize.w / cardSize.h
      const warped = warpPerspectiveFromImageData(imageData, points, targetRatio)
      if (!warped) throw new Error('warp failed')
      const outCanvas = document.createElement('canvas')
      outCanvas.width = warped.width
      outCanvas.height = warped.height
      const outCtx = outCanvas.getContext('2d')
      outCtx.putImageData(new ImageData(warped.data, warped.width, warped.height), 0, 0)
      const dataUrl = outCanvas.toDataURL('image/jpeg', 0.96)
      updateSide(itemId, side, {
        processed: dataUrl,
        processedBase: dataUrl,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        width: warped.width,
        height: warped.height,
        detected: true,
        processing: false,
        quad: points,
      })
      showNotice('ok', 'تم قص البطاقة يدوياً')
    } catch (e) {
      updateSide(itemId, side, { processing: false, error: 'فشل القص اليدوي' })
    }
  }

  const applyPreset = (preset) => {
    const p = PRESETS[preset]
    if (!p) return
    setSettings(s => ({ ...s, preset, cardWidthMm: p.widthMm, cardHeightMm: p.heightMm }))
  }

  const downloadBlob = (blob, name) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const onExportProject = () => {
    try {
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
        annotations,
        items: items.map(it => ({
          ...it,
          front: { ...(it.front || {}), processing: false, error: null },
          back: { ...(it.back || {}), processing: false, error: null },
        })),
      }
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' })
      downloadBlob(blob, `id-layout-project-${new Date().toISOString().slice(0, 10)}.json`)
      showNotice('ok', 'تم حفظ ملف المشروع')
    } catch (e) {
      console.error(e)
      showNotice('err', 'فشل حفظ المشروع')
    }
  }

  const onImportProject = async (file) => {
    if (!file) return
    try {
      const text = await file.text()
      const data = JSON.parse(text)
      if (!data || typeof data !== 'object' || !Array.isArray(data.items)) throw new Error('invalid project')

      const safeSettings = { ...defaultSettings(), ...(data.settings || {}) }
      const safeAnnotations = Array.isArray(data.annotations)
        ? data.annotations
            .map((a) => ({
              id: a?.id || newId(),
              text: String(a?.text || ''),
              xMm: Number.isFinite(Number(a?.xMm)) ? Number(a.xMm) : 0,
              yMm: Number.isFinite(Number(a?.yMm)) ? Number(a.yMm) : 0,
              fontMm: Number.isFinite(Number(a?.fontMm)) ? Number(a.fontMm) : 4,
              color: typeof a?.color === 'string' && a.color ? a.color : '#111827',
            }))
            .filter((a) => a.text.trim())
        : []

      const normSide = (s) => ({
        ...emptySide(),
        ...(s && typeof s === 'object' ? s : {}),
        processing: false,
        error: null,
        adjustments: { ...DEFAULT_ADJUSTMENTS, ...((s && s.adjustments) || {}) },
      })

      const safeItems = data.items.map((it, idx) => {
        const fallbackPreset = safeSettings.preset || 'national_id'
        const presetKey = (it && it.preset && PRESETS[it.preset]) ? it.preset : fallbackPreset
        const d = presetDims(presetKey)
        const widthMm = Number.isFinite(Number(it?.widthMm)) ? Number(it.widthMm) : d.widthMm
        const heightMm = Number.isFinite(Number(it?.heightMm)) ? Number(it.heightMm) : d.heightMm
        const sides = it?.sides === 1 ? 1 : (it?.sides === 2 ? 2 : d.sides)
        return {
          ...newItem(it?.name || `وثيقة ${idx + 1}`, presetKey),
          ...(it && typeof it === 'object' ? it : {}),
          id: it?.id || newId(),
          name: it?.name || `وثيقة ${idx + 1}`,
          preset: presetKey,
          widthMm,
          heightMm,
          sides,
          dxMm: Number.isFinite(Number(it?.dxMm)) ? Number(it.dxMm) : 0,
          dyMm: Number.isFinite(Number(it?.dyMm)) ? Number(it.dyMm) : 0,
          front: normSide(it?.front),
          back: normSide(it?.back),
        }
      })

      // clear pending adjustment timers
      Object.values(adjustTimers.current || {}).forEach((t) => clearTimeout(t))
      adjustTimers.current = {}

      setSettings(safeSettings)
      setAnnotations(safeAnnotations)
      setItems(safeItems.length ? safeItems : [newItem('وثيقة 1', safeSettings.preset || 'national_id')])
      showNotice('ok', 'تم فتح المشروع للتعديل')
    } catch (e) {
      console.error(e)
      showNotice('err', 'فشل فتح ملف المشروع')
    }
  }

  const onExportPdf = async () => {
    setBusy(true)
    try {
      await exportPdf(items, settings, annotations)
      showNotice('ok', 'تم تصدير PDF')
    } catch (e) {
      console.error(e)
      showNotice('err', 'فشل تصدير PDF')
    } finally {
      setBusy(false)
    }
  }

  const onExportDocx = async () => {
    setBusy(true)
    try {
      const { exportDocx } = await import('./lib/exportDocx')
      await exportDocx(items, settings, annotations)
      showNotice('ok', 'تم تصدير Word')
    } catch (e) {
      console.error(e)
      showNotice('err', 'فشل تصدير Word')
    } finally {
      setBusy(false)
    }
  }

  const onPrint = () => window.print()

  const addAnnotation = () => {
    const text = annDraft.text.trim()
    if (!text) return
    setAnnotations(prev => [...prev, { id: newId(), ...annDraft, text }])
    setAnnDraft(d => ({ ...d, text: '' }))
  }
  const updateAnnotation = (id, patch) => setAnnotations(prev => prev.map(a => a.id === id ? { ...a, ...patch } : a))
  const removeAnnotation = (id) => setAnnotations(prev => prev.filter(a => a.id !== id))

  const onAnnPointerDown = (e, ann, pageIndex) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startY = e.clientY
    const originX = Number(ann.xMm) || 0
    const originY = Number(ann.yMm) || 0
    const target = e.currentTarget
    const pageEl = target.closest('.print-area')
    const rect = pageEl ? pageEl.getBoundingClientRect() : null
    const mmPerPxX = rect ? (A4.widthMm / rect.width) : 0.264583
    const mmPerPxY = rect ? (A4.heightMm / rect.height) : 0.264583

    const onMove = (ev) => {
      const dx = (ev.clientX - startX) * mmPerPxX
      const dy = (ev.clientY - startY) * mmPerPxY
      updateAnnotation(ann.id, { xMm: +(originX + dx).toFixed(2), yMm: +(originY + dy).toFixed(2) })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800 print-root">
      {manual && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="max-w-5xl w-full">
            <ManualQuadCropper
              imageSrc={manual.src}
              initialQuad={manual.quad}
              onConfirm={applyManualCrop}
              onCancel={() => setManual(null)}
            />
          </div>
        </div>
      )}
      {/* Header */}
      <header className="no-print bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <CreditCard size={22} />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">منظم الهويات والجوازات</h1>
              <p className="text-xs text-slate-500">استخراج تلقائي للحدود وترتيب على A4 جاهز للطباعة</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="no-print text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700">استخراج تلقائي (محلي)</span>
            <button onClick={onExportProject} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm">
              <Save size={16} /> حفظ مشروع
            </button>
            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm cursor-pointer">
              <FolderOpen size={16} /> فتح مشروع
              <input type="file" accept=".json,application/json" className="hidden" onChange={(e) => { onImportProject(e.target.files?.[0]); e.target.value = '' }} />
            </label>
            <button onClick={onPrint} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm">
              <Printer size={16} /> طباعة
            </button>
            <button onClick={onExportPdf} disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium disabled:opacity-50">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              تصدير PDF
            </button>
            <button onClick={onExportDocx} disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              تصدير Word
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div className={`no-print fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg shadow text-sm text-white ${notice.type === 'err' ? 'bg-rose-600' : 'bg-emerald-600'}`}>
          {notice.text}
        </div>
      )}

      <div className="print-main max-w-[1600px] mx-auto p-3 sm:p-4 grid grid-cols-1 xl:grid-cols-[440px_minmax(0,1fr)] gap-4 items-start">
        {/* Left panel: controls + items */}
        <div className="no-print space-y-4 xl:sticky xl:top-[76px] xl:max-h-[calc(100vh-92px)] xl:overflow-y-auto xl:pr-1">
          <SettingsPanel settings={settings} setSettings={setSettings} applyPreset={applyPreset} />

          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
              <h2 className="font-semibold text-slate-800 flex items-center gap-2"><ImagePlus size={18} /> الوثائق</h2>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900 text-white text-sm cursor-pointer hover:bg-slate-800">
                  <Upload size={15} />
                  استيراد صور
                  <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { onBulkFiles(e.target.files); e.target.value = '' }} />
                </label>
                <button onClick={addEmptyItem} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 text-sm hover:bg-slate-50">
                  <Plus size={15} /> بطاقة فارغة
                </button>
              </div>
            </div>

            <div className="mb-4 p-3 rounded-lg border border-slate-200 bg-slate-50">
              <div className="text-sm font-medium text-slate-700 mb-2">نص على الصفحة</div>
              <div className="flex flex-col gap-2">
                <textarea value={annDraft.text} onChange={(e) => setAnnDraft(d => ({ ...d, text: e.target.value }))} placeholder="اكتب النص هنا..." className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm min-h-[64px]" />
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-1">X (مم)
                    <input type="number" value={annDraft.xMm} onChange={(e)=>setAnnDraft(d=>({...d,xMm:e.target.value}))} className="w-20 border border-slate-300 rounded px-2 py-1" />
                  </label>
                  <label className="flex items-center gap-1">Y (مم)
                    <input type="number" value={annDraft.yMm} onChange={(e)=>setAnnDraft(d=>({...d,yMm:e.target.value}))} className="w-20 border border-slate-300 rounded px-2 py-1" />
                  </label>
                  <label className="flex items-center gap-1">حجم
                    <input type="number" step="0.5" value={annDraft.fontMm} onChange={(e)=>setAnnDraft(d=>({...d,fontMm:e.target.value}))} className="w-20 border border-slate-300 rounded px-2 py-1" />
                  </label>
                  <input type="color" value={annDraft.color} onChange={(e)=>setAnnDraft(d=>({...d,color:e.target.value}))} className="w-9 h-8 border border-slate-300 rounded" />
                  <button onClick={addAnnotation} className="px-3 py-1.5 rounded bg-emerald-600 text-white">إضافة نص</button>
                </div>
                {annotations.length > 0 && (
                  <div className="space-y-1 mt-1">
                    {annotations.map((a, i) => (
                      <div key={a.id} className="flex items-center gap-2 text-xs bg-white border border-slate-200 rounded px-2 py-1">
                        <span className="flex-1 truncate">{i+1}. {a.text}</span>
                        <button onClick={() => removeAnnotation(a.id)} className="text-rose-600">حذف</button>
                      </div>
                    ))}
                    <p className="text-[11px] text-slate-500">يمكنك سحب النص فوق صفحة A4 لتغيير موضعه.</p>
                  </div>
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-3">{sides === 1 ? 'اختر صورة واحدة لكل وثيقة (وجه واحد). يمكنك اختيار عدة صور دفعة واحدة.' : 'اختر صورتين لكل وثيقة (أمامي ثم خلفي). يمكنك أيضاً اختيار عدة صور دفعة واحدة وسيتم توزيعها تلقائياً.'}</p>
            <p className="text-[11px] text-slate-500 mb-3">يمكنك تغيير “نوع الوثيقة” من الإعدادات قبل الإضافة لإدراج نماذج مختلفة في نفس الصفحة.</p>

            <div className="space-y-3 max-h-[45vh] xl:max-h-[38vh] overflow-y-auto pr-1">
              {items.map((item, idx) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  index={idx}
                  total={items.length}
                  sides={item.sides || 2}
                  onFile={handleFile}
                  onRemove={removeItem}
                  onMove={moveItem}
                  onMoveTo={moveItemTo}
                  onNudge={nudgeItem}
                  onResetPos={resetItemPos}
                  onRotate={rotateSide}
                  onReprocess={reprocessSide}
                  onManualCrop={openManualCrop}
                  onRename={(id, name) => updateItem(id, { name })}
                  onChangePreset={changeItemPreset}
                  onAdjust={updateAdjustments}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Right: A4 preview */}
        <div className="print-right space-y-4">
          <div className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <div className="text-sm text-slate-600">
              معاينة A4 — {layout.pages.length} صفحة • {items.length} وثيقة • {sides === 1 ? 'وجه واحد لكل وثيقة' : 'كل صف = أمامي + خلفي'}
            </div>
            <div className="text-xs text-slate-500">
              المقاس: {cardSize.w} × {cardSize.h} مم
            </div>
          </div>

          <div className="print-pages space-y-6 overflow-x-auto pb-8 -mx-1 px-1">
            {layout.pages.map((page, pIdx) => (
              <A4Page
                key={pIdx}
                pageIndex={pIdx}
                page={page}
                layout={layout}
                settings={settings}
                annotations={annotations}
                onAnnPointerDown={onAnnPointerDown}
              />
            ))}
          </div>
        </div>
      </div>

      <footer className="no-print border-t border-slate-200 bg-white py-4 mt-6">
        <div className="max-w-[1600px] mx-auto px-4 text-center text-sm text-slate-600">
          المنصة من تصميم وتطوير الدكتور المهندس احمد لؤي احمد
        </div>
      </footer>
    </div>
  )
}

function SettingsPanel({ settings, setSettings, applyPreset }) {
  const set = (k, v) => setSettings(s => ({ ...s, [k]: v }))
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <h2 className="font-semibold text-slate-800 flex items-center gap-2 mb-3"><Settings2 size={18} /> الإعدادات</h2>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div className="col-span-2">
          <span className="block text-slate-600 mb-2">نوع الوثيقة</span>
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(PRESETS).filter(([k]) => k !== 'custom').map(([k, v]) => {
              const active = settings.preset === k
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => applyPreset(k)}
                  className={`flex items-center gap-2 p-2 rounded-lg border text-right transition ${active ? 'border-emerald-500 bg-emerald-50 ring-1 ring-emerald-500' : 'border-slate-200 hover:border-slate-300 bg-white'}`}
                >
                  {v.icon ? (
                    <img src={v.icon} alt="" className={`object-cover rounded border border-slate-200 bg-slate-100 shrink-0 ${v.heightMm > v.widthMm ? 'w-8 h-11' : 'w-14 h-9'}`} />
                  ) : (
                    <div className="w-14 h-9 rounded border border-slate-200 bg-slate-100 flex items-center justify-center text-[10px] text-slate-500 shrink-0">{k === 'passport' ? 'جواز' : 'ID'}</div>
                  )}
                  <span className="text-xs text-slate-700 leading-4">{v.label}</span>
                </button>
              )
            })}
          </div>
          <button type="button" onClick={() => applyPreset('custom')} className={`mt-2 text-xs px-2 py-1 rounded border ${settings.preset === 'custom' ? 'border-emerald-500 text-emerald-700 bg-emerald-50' : 'border-slate-200 text-slate-600'}`}>مخصص</button>
        </div>
        <label>
          <span className="block text-slate-600 mb-1">العرض (مم)</span>
          <input type="number" step="0.1" value={settings.cardWidthMm} onChange={(e) => set('cardWidthMm', e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2" />
        </label>
        <label>
          <span className="block text-slate-600 mb-1">الارتفاع (مم)</span>
          <input type="number" step="0.1" value={settings.cardHeightMm} onChange={(e) => set('cardHeightMm', e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2" />
        </label>
        <label>
          <span className="block text-slate-600 mb-1">هامش الصفحة (مم)</span>
          <input type="number" step="1" value={settings.marginMm} onChange={(e) => set('marginMm', e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2" />
        </label>
        <label>
          <span className="block text-slate-600 mb-1">المسافة بين البطاقات (مم)</span>
          <input type="number" step="1" value={settings.gapMm} onChange={(e) => set('gapMm', e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2" />
        </label>
        <label className="flex items-center gap-2 col-span-2 mt-1">
          <input type="checkbox" checked={settings.showLabels} onChange={(e) => set('showLabels', e.target.checked)} />
          <span className="text-slate-700">إظهار أسماء الوثائق</span>
        </label>
      </div>
    </div>
  )
}

function ItemCard({ item, index, total, sides, onFile, onRemove, onMove, onMoveTo, onNudge, onResetPos, onRotate, onReprocess, onManualCrop, onRename, onChangePreset, onAdjust }) {
  return (
    <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
      <div className="flex items-center justify-between gap-2 mb-2">
        <input
          value={item.name}
          onChange={(e) => onRename(item.id, e.target.value)}
          className="font-medium text-sm bg-transparent border-b border-transparent hover:border-slate-300 focus:border-emerald-500 outline-none px-1 w-40"
        />
        <div className="flex items-center gap-1">
          <button onClick={() => onMove(item.id, -1)} disabled={index === 0} className="px-2 py-1 text-xs rounded border border-slate-200 disabled:opacity-30 hover:bg-white">↑</button>
          <button onClick={() => onMove(item.id, 1)} disabled={index === total - 1} className="px-2 py-1 text-xs rounded border border-slate-200 disabled:opacity-30 hover:bg-white">↓</button>
          <button onClick={() => onRemove(item.id)} className="p-1.5 text-rose-600 hover:bg-rose-50 rounded" title="حذف">
            <Trash2 size={15} />
          </button>
        </div>
      </div>
      <div className="mb-2">
        <label className="text-[11px] text-slate-500 block mb-1">نوع هذه الوثيقة</label>
        <select
          value={item.preset || 'national_id'}
          onChange={(e) => onChangePreset(item.id, e.target.value)}
          className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white"
        >
          {Object.entries(PRESETS).filter(([k]) => k !== 'custom').map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>
      </div>
      <div className={sides === 1 ? "grid grid-cols-1 gap-2" : "grid grid-cols-2 gap-2"}>
        <SideSlot label={sides === 1 ? "صورة الوثيقة" : "الوجه الأمامي"} side="front" item={item} onFile={onFile} onRotate={onRotate} onReprocess={onReprocess} onManualCrop={onManualCrop} onAdjust={onAdjust} />
        {sides === 2 && <SideSlot label="الوجه الخلفي" side="back" item={item} onFile={onFile} onRotate={onRotate} onReprocess={onReprocess} onManualCrop={onManualCrop} onAdjust={onAdjust} />}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
        <span>الموضع:</span>
        <select value={index} onChange={(e) => onMoveTo(item.id, Number(e.target.value))} className="border border-slate-200 rounded px-1.5 py-1 bg-white">
          {Array.from({ length: total }, (_, i) => <option key={i} value={i}>موقع {i + 1}</option>)}
        </select>
        <button onClick={() => onNudge(item.id, 0, 2)} className="px-1.5 py-1 border border-slate-200 rounded bg-white">أعلى</button>
        <button onClick={() => onNudge(item.id, 0, -2)} className="px-1.5 py-1 border border-slate-200 rounded bg-white">أسفل</button>
        <button onClick={() => onNudge(item.id, -2, 0)} className="px-1.5 py-1 border border-slate-200 rounded bg-white">يمين</button>
        <button onClick={() => onNudge(item.id, 2, 0)} className="px-1.5 py-1 border border-slate-200 rounded bg-white">يسار</button>
        <button onClick={() => onResetPos(item.id)} className="px-1.5 py-1 border border-slate-200 rounded bg-white text-slate-500">إرجاع</button>
      </div>
    </div>
  )
}

function SideSlot({ label, side, item, onFile, onRotate, onReprocess, onManualCrop, onAdjust }) {
  const data = item[side]
  const inputRef = useRef(null)
  const [showAdj, setShowAdj] = useState(false)
  const adj = data.adjustments || DEFAULT_ADJUSTMENTS
  return (
    <div className="bg-white rounded-lg border border-slate-200 p-2">
      <div className="flex items-center justify-between mb-1">
        <span className="text-[11px] text-slate-500">{label}</span>
        <div className="flex items-center gap-1">
          {data.src && (
            <button onClick={() => onManualCrop(item.id, side)} className="px-1.5 py-0.5 text-[10px] rounded border border-cyan-200 text-cyan-700 hover:bg-cyan-50" title="تعديل يدوي للزوايا">
              تعديل يدوي
            </button>
          )}
          {(data.processed || data.processedBase) && (
            <>
              <button onClick={() => setShowAdj(v => !v)} className="px-1.5 py-0.5 text-[10px] rounded border border-slate-200 text-slate-600 hover:bg-slate-50" title="تحسين الصورة">تحسين</button>
              <button onClick={() => onRotate(item.id, side)} className="p-1 text-slate-500 hover:text-slate-800" title="تدوير">
                <RotateCw size={13} />
              </button>
              <button onClick={() => onReprocess(item.id, side)} className="p-1 text-slate-500 hover:text-slate-800" title="إعادة اكتشاف الحدود">
                <ScanLine size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      <div
        className="aspect-[86/54] rounded border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center overflow-hidden cursor-pointer relative group"
        onClick={() => inputRef.current?.click()}
      >
        {data.processed ? (
          <img src={data.processed} alt={label} className="w-full h-full object-contain bg-slate-100" />
        ) : (
          <div className="text-center text-slate-400 text-[11px] px-2">
            <Upload size={18} className="mx-auto mb-1 opacity-60" />
            اضغط لاختيار صورة
          </div>
        )}
        {data.processing && (
          <div className="absolute inset-0 bg-white/70 flex items-center justify-center">
            <Loader2 size={20} className="animate-spin text-emerald-600" />
          </div>
        )}
      </div>

      <div className="mt-1 min-h-[16px]">
        {data.processing && <span className="text-[10px] text-amber-600">جارٍ الاستخراج...</span>}
        {!data.processing && data.detected && (
          <span className="text-[10px] text-emerald-700 inline-flex items-center gap-1"><CheckCircle2 size={11} /> تم اكتشاف الحدود</span>
        )}
        {!data.processing && data.processed && !data.detected && !data.error && (
          <span className="text-[10px] text-slate-500">استخدام الصورة كما هي</span>
        )}
        {data.error && <span className="text-[10px] text-rose-600 inline-flex items-center gap-1"><AlertCircle size={11} /> {data.error}</span>}
      </div>

      {showAdj && (data.processedBase || data.processed) && (
        <div className="mt-2 p-2 rounded border border-slate-200 bg-slate-50 space-y-1.5 text-[10px] text-slate-600">
          <label className="flex items-center gap-2">سطوع
            <input type="range" min="60" max="160" value={adj.brightness} onChange={(e)=>onAdjust(item.id, side, { brightness: Number(e.target.value) })} className="flex-1" />
            <span className="w-7 text-left">{adj.brightness}</span>
          </label>
          <label className="flex items-center gap-2">تباين
            <input type="range" min="60" max="180" value={adj.contrast} onChange={(e)=>onAdjust(item.id, side, { contrast: Number(e.target.value) })} className="flex-1" />
            <span className="w-7 text-left">{adj.contrast}</span>
          </label>
          <label className="flex items-center gap-2">تشبع
            <input type="range" min="0" max="180" value={adj.saturate} onChange={(e)=>onAdjust(item.id, side, { saturate: Number(e.target.value) })} className="flex-1" />
            <span className="w-7 text-left">{adj.saturate}</span>
          </label>
          <label className="flex items-center gap-2">حدة
            <input type="range" min="0" max="100" value={adj.sharpness} onChange={(e)=>onAdjust(item.id, side, { sharpness: Number(e.target.value) })} className="flex-1" />
            <span className="w-7 text-left">{adj.sharpness}</span>
          </label>
          <button onClick={() => onAdjust(item.id, side, { ...DEFAULT_ADJUSTMENTS })} className="px-2 py-1 border border-slate-200 rounded bg-white">إرجاع الافتراضي</button>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => { onFile(item.id, side, e.target.files?.[0]); e.target.value = '' }}
      />
    </div>
  )
}

function A4Page({ pageIndex, page, layout, settings, annotations, onAnnPointerDown }) {
  const { margin, gap } = layout
  const mm = (v) => `${v}mm`
  const rows = page?.rows || []

  return (
    <div className="print-page-wrap flex justify-center min-w-max sm:min-w-0">
      <div
        className="print-area bg-white shadow-lg relative"
        style={{
          width: mm(A4.widthMm),
          minWidth: mm(A4.widthMm),
          height: mm(A4.heightMm),
          padding: mm(margin),
          boxSizing: 'border-box',
          overflow: 'hidden',
        }}
      >
        <div className="absolute top-2 left-3 text-[9px] text-slate-300 no-print">A4 • صفحة {pageIndex + 1}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: mm(gap), position: 'relative', minHeight: mm(A4.heightMm - margin*2), width: '100%' }}>
          {rows.map((row, ri) => (
            <div key={ri} style={{ display: 'flex', gap: mm(gap), alignItems: 'flex-start', minHeight: mm(row.h) }}>
              {row.items.map((item) => (
                <div key={item.id} style={{ display: 'flex', gap: mm(gap), alignItems: 'flex-start', transform: `translate(${mm(item.dxMm || 0)}, ${mm(-(item.dyMm || 0))})` }}>
                  <CardSlot img={item.front?.processed} w={item._w} h={item._h} label={settings.showLabels ? (item.sides === 1 ? item.name : `${item.name} - أمامي`) : null} showCut={settings.showCutMarks} />
                  {item.sides === 2 && <CardSlot img={item.back?.processed} w={item._w} h={item._h} label={settings.showLabels ? `${item.name} - خلفي` : null} showCut={settings.showCutMarks} />}
                </div>
              ))}
            </div>
          ))}
          {rows.length === 0 && (
            <div className="h-full w-full flex items-center justify-center text-slate-300 text-sm" style={{ minHeight: mm(100) }}>
              لا توجد وثائق بعد — قم باستيراد الصور
            </div>
          )}
        </div>

        {/* annotations overlay */}
        <div className="absolute inset-0" style={{ pointerEvents: 'none' }}>
          {(annotations || []).map((a) => (
            <div
              key={a.id}
              onPointerDown={(e) => onAnnPointerDown(e, a, pageIndex)}
              style={{
                position: 'absolute',
                left: mm(a.xMm || 0),
                top: mm(a.yMm || 0),
                fontSize: mm(a.fontMm || 4),
                color: a.color || '#111827',
                whiteSpace: 'pre-wrap',
                cursor: 'move',
                pointerEvents: 'auto',
                lineHeight: 1.35,
                fontFamily: '"IBM Plex Sans Arabic", Arial, sans-serif',
                userSelect: 'none',
              }}
            >
              {a.text}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function CardSlot({ img, w, h, label, showCut }) {
  const showFrame = showCut || !img
  return (
    <div style={{ width: `${w}mm` }}>
      <div
        style={{
          width: `${w}mm`,
          height: `${h}mm`,
          border: showFrame ? (showCut ? '0.3mm dashed #94a3b8' : '0.3mm solid #e2e8f0') : 'none',
          borderRadius: showFrame ? '2mm' : '0',
          overflow: 'hidden',
          background: img ? 'transparent' : '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
        }}
      >
        {img ? (
          <img src={img} alt="" style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }} />
        ) : (
          <span style={{ fontSize: '9px', color: '#cbd5e1' }}>فارغ</span>
        )}
      </div>
      {label && <div style={{ fontSize: '8px', color: '#64748b', marginTop: '1mm', textAlign: 'center' }}>{label}</div>}
    </div>
  )
}
