let worker = null
let seq = 0
const pending = new Map()

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./detect.worker.js', import.meta.url), { type: 'module' })
  worker.onmessage = (e) => {
    const { id, ok, error, buffer, width, height, detected, quad } = e.data
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    if (!ok) p.reject(new Error(error || 'فشل الاستخراج'))
    else p.resolve({ buffer, width, height, detected, quad })
  }
  worker.onerror = (err) => {
    // reject all pending
    const msg = err?.message || 'فشل عامل المعالجة'
    for (const [id, p] of pending) { p.reject(new Error(msg)); pending.delete(id) }
    worker.terminate()
    worker = null
  }
  return worker
}

export function detectInWorker(srcImageData, targetRatio, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const w = getWorker()
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      // terminate stuck worker
      if (worker) { worker.terminate(); worker = null }
      reject(new Error('انتهت مهلة الاستخراج'))
    }, timeoutMs)
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    const buffer = srcImageData.data.buffer
    w.postMessage({ id, src: buffer, width: srcImageData.width, height: srcImageData.height, targetRatio }, [buffer])
  })
}

export function terminateDetectWorker() {
  if (worker) { worker.terminate(); worker = null }
  for (const [, p] of pending) p.reject(new Error('cancelled'))
  pending.clear()
}
