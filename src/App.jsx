import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Upload, Download, Trash2, RotateCw, ScanLine, Plus, Printer,
  CreditCard, Settings2, ImagePlus, Loader2, CheckCircle2, AlertCircle
} from 'lucide-react'
import { detectAndWarp, readFileAsDataUrl, rotateDataUrl, loadImage } from './lib/image'
import { warpPerspectiveFromImageData } from './lib/warp'
import ManualQuadCropper from './components/ManualQuadCropper.jsx'
import { A4, PRESETS, computeLayout, defaultSettings, getCardSizeMm } from './lib/layout'
import { exportPdf } from './lib/exportPdf'

let uid = 0
const newId = () => `id_${Date.now()}_${uid++}`

function emptySide() {
  return { src: null, processed: null, name: null, detected: false, processing: false, error: null }
}

function newItem(name = 'وثيقة') {
  return {
    id: newId(),
    name,
    front: emptySide(),
    back: emptySide(),
    dxMm: 0,
    dyMm: 0,
  }
}

export default function App() {
  const [items, setItems] = useState([newItem('وثيقة 1')])
  const [settings, setSettings] = useState(defaultSettings())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [manual, setManual] = useState(null) // {itemId, side, src, quad}

  const layout = useMemo(() => computeLayout(items, settings), [items, settings])
  const cardSize = useMemo(() => getCardSizeMm(settings), [settings])
  const sides = layout.sides || 2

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
    updateSide(itemId, side, { src, processed: null, name: file.name, detected: false, processing: true, error: null, quad: null })
    try {
      const targetRatio = cardSize.w / cardSize.h
      const res = await detectAndWarp(src, { maxSide: 1800, targetRatio })
      updateSide(itemId, side, { processed: res.dataUrl, width: res.width, height: res.height, detected: res.detected, processing: false, quad: res.quad || null })
    } catch (e) {
      updateSide(itemId, side, { processed: src, processing: false, error: 'فشلت المعالجة التلقائية، تم استخدام الصورة الأصلية.' })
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
      created.push(newItem(`وثيقة ${baseCount + created.length + 1}`))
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
        updateSide(itemId, side, { processed: res.dataUrl, width: res.width, height: res.height, detected: res.detected, processing: false, name: file.name, src, quad: res.quad || null })
      } catch (e) {
        updateSide(itemId, side, { processing: false, error: 'فشل معالجة الصورة' })
      }
    }
    setBusy(false)
    showNotice('ok', `تم استيراد ${files.length} صورة`)
  }

  const addEmptyItem = () => setItems(prev => [...prev, newItem(`وثيقة ${prev.length + 1}`)])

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

  const rotateSide = async (id, side) => {
    const it = items.find(x => x.id === id)
    if (!it || !it[side]?.processed) return
    const r = await rotateDataUrl(it[side].processed, 90)
    updateSide(id, side, { processed: r.dataUrl, width: r.width, height: r.height })
  }

  const reprocessSide = async (id, side) => {
    const it = items.find(x => x.id === id)
    if (!it || !it[side]?.src) return
    updateSide(id, side, { processing: true, error: null })
    try {
      const targetRatio = cardSize.w / cardSize.h
      const res = await detectAndWarp(it[side].src, { maxSide: 1800, targetRatio })
      updateSide(id, side, { processed: res.dataUrl, width: res.width, height: res.height, detected: res.detected, processing: false, quad: res.quad || null })
    } catch (e) {
      updateSide(id, side, { processing: false, error: 'فشلت إعادة المعالجة' })
    }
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
      updateSide(itemId, side, {
        processed: outCanvas.toDataURL('image/jpeg', 0.96),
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

  const onExportPdf = async () => {
    setBusy(true)
    try {
      await exportPdf(items, settings)
      showNotice('ok', 'تم تصدير PDF')
    } catch (e) {
      console.error(e)
      showNotice('err', 'فشل تصدير PDF')
    } finally {
      setBusy(false)
    }
  }

  const onPrint = () => window.print()

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800">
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
        <div className="max-w-[1600px] mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <CreditCard size={22} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">منظم الهويات والجوازات</h1>
              <p className="text-xs text-slate-500">استخراج تلقائي للحدود وترتيب على A4 جاهز للطباعة</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="no-print text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700">استخراج تلقائي (محلي)</span>
            <button onClick={onPrint} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm">
              <Printer size={16} /> طباعة
            </button>
            <button onClick={onExportPdf} disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium disabled:opacity-50">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              تصدير PDF
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div className={`no-print fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg shadow text-sm text-white ${notice.type === 'err' ? 'bg-rose-600' : 'bg-emerald-600'}`}>
          {notice.text}
        </div>
      )}

      <div className="max-w-[1600px] mx-auto p-4 grid grid-cols-1 xl:grid-cols-[420px_1fr] gap-4">
        {/* Left panel: controls + items */}
        <div className="no-print space-y-4">
          <SettingsPanel settings={settings} setSettings={setSettings} applyPreset={applyPreset} />

          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold text-slate-800 flex items-center gap-2"><ImagePlus size={18} /> الوثائق</h2>
              <div className="flex items-center gap-2">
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
            <p className="text-xs text-slate-500 mb-3">{sides === 1 ? 'اختر صورة واحدة لكل وثيقة (وجه واحد). يمكنك اختيار عدة صور دفعة واحدة.' : 'اختر صورتين لكل وثيقة (أمامي ثم خلفي). يمكنك أيضاً اختيار عدة صور دفعة واحدة وسيتم توزيعها تلقائياً.'}</p>

            <div className="space-y-3 max-h-[60vh] overflow-auto pr-1">
              {items.map((item, idx) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  index={idx}
                  total={items.length}
                  sides={sides}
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
                />
              ))}
            </div>
          </div>
        </div>

        {/* Right: A4 preview */}
        <div className="space-y-4">
          <div className="no-print flex items-center justify-between">
            <div className="text-sm text-slate-600">
              معاينة A4 — {layout.pages.length} صفحة • {items.length} وثيقة • {sides === 1 ? 'وجه واحد لكل وثيقة' : 'كل صف = أمامي + خلفي'}
            </div>
            <div className="text-xs text-slate-500">
              المقاس: {cardSize.w} × {cardSize.h} مم
            </div>
          </div>

          <div className="space-y-6 overflow-auto pb-8">
            {layout.pages.map((pageItems, pIdx) => (
              <A4Page
                key={pIdx}
                pageIndex={pIdx}
                items={pageItems}
                layout={layout}
                settings={settings}
              />
            ))}
          </div>
        </div>
      </div>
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
          <input type="checkbox" checked={settings.showCutMarks} onChange={(e) => set('showCutMarks', e.target.checked)} />
          <span className="text-slate-700">إظهار حدود القص</span>
        </label>
        <label className="flex items-center gap-2 col-span-2">
          <input type="checkbox" checked={settings.showLabels} onChange={(e) => set('showLabels', e.target.checked)} />
          <span className="text-slate-700">إظهار أسماء الوثائق</span>
        </label>
      </div>
    </div>
  )
}

function ItemCard({ item, index, total, sides, onFile, onRemove, onMove, onMoveTo, onNudge, onResetPos, onRotate, onReprocess, onManualCrop, onRename }) {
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
      <div className={sides === 1 ? "grid grid-cols-1 gap-2" : "grid grid-cols-2 gap-2"}>
        <SideSlot label={sides === 1 ? "صورة الوثيقة" : "الوجه الأمامي"} side="front" item={item} onFile={onFile} onRotate={onRotate} onReprocess={onReprocess} onManualCrop={onManualCrop} />
        {sides === 2 && <SideSlot label="الوجه الخلفي" side="back" item={item} onFile={onFile} onRotate={onRotate} onReprocess={onReprocess} onManualCrop={onManualCrop} />}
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

function SideSlot({ label, side, item, onFile, onRotate, onReprocess, onManualCrop }) {
  const data = item[side]
  const inputRef = useRef(null)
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
          {data.processed && (
            <>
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

function A4Page({ pageIndex, items, layout, settings }) {
  const { cardW, cardH, margin, gap, sides } = layout
  const mm = (v) => `${v}mm`

  return (
    <div className="flex justify-center">
      <div
        className="print-area bg-white shadow-lg relative"
        style={{
          width: mm(A4.widthMm),
          height: mm(A4.heightMm),
          padding: mm(margin),
          boxSizing: 'border-box',
          breakAfter: 'page',
        }}
      >
        <div className="absolute top-2 left-3 text-[9px] text-slate-300 no-print">A4 • صفحة {pageIndex + 1}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: mm(gap) }}>
          {items.map((item) => (
            <div key={item.id} style={{ display: 'flex', gap: mm(gap), alignItems: 'flex-start', transform: `translate(${mm(item.dxMm || 0)}, ${mm(-(item.dyMm || 0))})` }}>
              <CardSlot img={item.front?.processed} w={cardW} h={cardH} label={settings.showLabels ? (sides === 1 ? item.name : `${item.name} - أمامي`) : null} showCut={settings.showCutMarks} />
              {sides === 2 && <CardSlot img={item.back?.processed} w={cardW} h={cardH} label={settings.showLabels ? `${item.name} - خلفي` : null} showCut={settings.showCutMarks} />}
            </div>
          ))}
          {items.length === 0 && (
            <div className="h-full w-full flex items-center justify-center text-slate-300 text-sm" style={{ minHeight: mm(100) }}>
              لا توجد وثائق بعد — قم باستيراد الصور
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function CardSlot({ img, w, h, label, showCut }) {
  return (
    <div style={{ width: `${w}mm` }}>
      <div
        style={{
          width: `${w}mm`,
          height: `${h}mm`,
          border: showCut ? '0.3mm dashed #94a3b8' : '0.3mm solid #e2e8f0',
          borderRadius: '2mm',
          overflow: 'hidden',
          background: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
        }}
      >
        {img ? (
          <img src={img} alt="" style={{ width: '100%', height: '100%', objectFit: 'fill' }} />
        ) : (
          <span style={{ fontSize: '9px', color: '#cbd5e1' }}>فارغ</span>
        )}
      </div>
      {label && <div style={{ fontSize: '8px', color: '#64748b', marginTop: '1mm', textAlign: 'center' }}>{label}</div>}
    </div>
  )
}
