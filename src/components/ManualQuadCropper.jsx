import React, { useRef, useEffect, useState, useCallback } from 'react';

const HANDLE_RADIUS = 14;
const LABELS = ['أعلى يسار', 'أعلى يمين', 'أسفل يمين', 'أسفل يسار'];

export default function ManualQuadCropper({
  imageSrc,
  initialQuad,
  onConfirm,
  onCancel,
}) {
  const canvasRef = useRef(null);
  const imgRef = useRef(null);

  const [points, setPoints] = useState([]);
  const [draggingIdx, setDraggingIdx] = useState(null);
  const [scaleInfo, setScaleInfo] = useState({ scale: 1, offsetX: 0, offsetY: 0 });

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      if (initialQuad && initialQuad.length === 4) {
        setPoints(initialQuad.map(p => ({ x: p.x, y: p.y })));
      } else {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const padX = w * 0.15;
        const padY = h * 0.2;
        setPoints([
          { x: padX, y: padY },
          { x: w - padX, y: padY },
          { x: w - padX, y: h - padY },
          { x: padX, y: h - padY },
        ]);
      }
    };
    img.src = imageSrc;
  }, [imageSrc, initialQuad]);

  const toCanvasCoords = useCallback(
    (pt) => ({
      x: pt.x * scaleInfo.scale + scaleInfo.offsetX,
      y: pt.y * scaleInfo.scale + scaleInfo.offsetY,
    }),
    [scaleInfo]
  );

  const toImageCoords = useCallback(
    (cx, cy) => {
      const img = imgRef.current;
      if (!img) return { x: 0, y: 0 };
      const rawX = (cx - scaleInfo.offsetX) / scaleInfo.scale;
      const rawY = (cy - scaleInfo.offsetY) / scaleInfo.scale;
      return {
        x: Math.max(0, Math.min(img.naturalWidth, rawX)),
        y: Math.max(0, Math.min(img.naturalHeight, rawY)),
      };
    },
    [scaleInfo]
  );

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || points.length !== 4) return;

    const ctx = canvas.getContext('2d');
    const cw = canvas.width;
    const ch = canvas.height;

    ctx.clearRect(0, 0, cw, ch);

    const scale = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
    const drawW = img.naturalWidth * scale;
    const drawH = img.naturalHeight * scale;
    const offsetX = (cw - drawW) / 2;
    const offsetY = (ch - drawH) / 2;

    if (
      scaleInfo.scale !== scale ||
      scaleInfo.offsetX !== offsetX ||
      scaleInfo.offsetY !== offsetY
    ) {
      setScaleInfo({ scale, offsetX, offsetY });
    }

    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

    const cPts = points.map((p) => ({
      x: p.x * scale + offsetX,
      y: p.y * scale + offsetY,
    }));

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
    ctx.beginPath();
    ctx.rect(offsetX, offsetY, drawW, drawH);
    ctx.moveTo(cPts[0].x, cPts[0].y);
    ctx.lineTo(cPts[3].x, cPts[3].y);
    ctx.lineTo(cPts[2].x, cPts[2].y);
    ctx.lineTo(cPts[1].x, cPts[1].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = '#00E5FF';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    cPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    cPts.forEach((p, idx) => {
      const isDragging = draggingIdx === idx;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, isDragging ? HANDLE_RADIUS + 3 : HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = isDragging ? '#FF9100' : 'rgba(0, 229, 255, 0.85)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.restore();
    });

    if (draggingIdx !== null) {
      const activeImgPt = points[draggingIdx];
      const activeCanvasPt = cPts[draggingIdx];
      const loupeRadius = 52;
      const zoom = 2.2;
      const loupeX = activeCanvasPt.x < cw / 2 ? cw - loupeRadius - 16 : loupeRadius + 16;
      const loupeY = loupeRadius + 16;

      ctx.save();
      ctx.beginPath();
      ctx.arc(loupeX, loupeY, loupeRadius, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#111';
      ctx.fillRect(loupeX - loupeRadius, loupeY - loupeRadius, loupeRadius * 2, loupeRadius * 2);
      const srcSize = (loupeRadius * 2) / zoom;
      ctx.drawImage(
        img,
        activeImgPt.x - srcSize / 2,
        activeImgPt.y - srcSize / 2,
        srcSize,
        srcSize,
        loupeX - loupeRadius,
        loupeY - loupeRadius,
        loupeRadius * 2,
        loupeRadius * 2
      );
      ctx.strokeStyle = '#FF9100';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(loupeX - 12, loupeY);
      ctx.lineTo(loupeX + 12, loupeY);
      ctx.moveTo(loupeX, loupeY - 12);
      ctx.lineTo(loupeX, loupeY + 12);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(loupeX, loupeY, loupeRadius, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#FF9100';
      ctx.stroke();
      ctx.restore();
    }
  }, [points, draggingIdx, scaleInfo]);

  useEffect(() => { draw(); }, [draw]);

  const getPointerPos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = canvasRef.current.width / rect.width;
    const scaleY = canvasRef.current.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e) => {
    const pos = getPointerPos(e);
    const hitIdx = points.findIndex((pt) => {
      const cPt = toCanvasCoords(pt);
      return Math.hypot(cPt.x - pos.x, cPt.y - pos.y) <= HANDLE_RADIUS * 1.8;
    });
    if (hitIdx !== -1) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraggingIdx(hitIdx);
    }
  };

  const handlePointerMove = (e) => {
    if (draggingIdx === null) return;
    const pos = getPointerPos(e);
    const updatedImgPt = toImageCoords(pos.x, pos.y);
    setPoints((prev) => prev.map((pt, i) => (i === draggingIdx ? updatedImgPt : pt)));
  };

  const handlePointerUp = () => { setDraggingIdx(null); };

  return (
    <div className="flex flex-col items-center gap-4 p-4 bg-slate-900 rounded-xl text-white w-full">
      <p className="text-sm text-slate-300">
        اسحب الدوائر الأربع لتنطبق تماماً على زوايا بطاقة الهوية
      </p>

      <canvas
        ref={canvasRef}
        width={900}
        height={620}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full max-w-[900px] rounded-lg border border-slate-700 touch-none cursor-crosshair bg-black"
      />

      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => onConfirm(points)}
          className="px-5 py-2 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold rounded-lg"
        >
          تأكيد القص وتصحيح الميلان
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-lg"
          >
            إلغاء
          </button>
        )}
      </div>
    </div>
  );
}
