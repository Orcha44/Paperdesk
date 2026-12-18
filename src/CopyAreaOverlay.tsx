import { useRef, useState, type PointerEvent } from 'react';
import type { Bounds, EditorState, PdfEditor } from './editor';

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Drag = {
  pointerId: number; x: number; y: number;
  action: string; original: Bounds | null;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function dragBounds(drag: Drag, x: number, y: number, page: { width: number; height: number }): Bounds {
  const { action, original } = drag;
  if (action === 'draw' || !original) {
    const endX = clamp(x, 0, page.width);
    const endY = clamp(y, 0, page.height);
    return {
      left: Math.min(drag.x, endX), top: Math.min(drag.y, endY),
      width: Math.abs(drag.x - endX), height: Math.abs(drag.y - endY),
    };
  }
  const dx = x - drag.x;
  const dy = y - drag.y;
  let { left, top } = original;
  const { width, height } = original;
  if (action === 'move') {
    return { ...original, left: clamp(left + dx, 0, page.width - width), top: clamp(top + dy, 0, page.height - height) };
  }
  let right = left + width;
  let bottom = top + height;
  if (action.includes('w')) left = clamp(left + dx, 0, right - 1);
  if (action.includes('n')) top = clamp(top + dy, 0, bottom - 1);
  if (action.includes('e')) right = clamp(right + dx, left + 1, page.width);
  if (action.includes('s')) bottom = clamp(bottom + dy, top + 1, page.height);
  return { left, top, width: right - left, height: bottom - top };
}

// Keep the marquee outside Fabric so it never becomes a layer, history entry or part of the copy.
export function CopyAreaOverlay({ editor, state }: { editor: PdfEditor; state: EditorState }) {
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Bounds | null>(null);
  const { zoom, copyShape: shape, copyBounds } = state;
  const bounds = preview ?? copyBounds;
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (state.busy || event.button !== 0 || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const action = (event.target as Element).closest('[data-action]')?.getAttribute('data-action') ?? 'draw';
    drag.current = { ...point(event), pointerId: event.pointerId, action, original: copyBounds };
    if (action === 'draw') editor.setCopyBounds(null);
  };
  const update = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    const { x, y } = point(event);
    const area = dragBounds(drag.current, x, y, editor.activePage);
    if (event.type === 'pointermove') {
      setPreview(area);
      return;
    }
    drag.current = null;
    setPreview(null);
    editor.setCopyBounds(area.width >= 1 && area.height >= 1 ? area : null);
  };
  const cancel = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    editor.setCopyBounds(drag.current.original);
    drag.current = null;
    setPreview(null);
  };

  return <div className="copy-overlay" onPointerDown={start} onPointerMove={update} onPointerUp={update}
    onPointerCancel={cancel} onLostPointerCapture={cancel} aria-hidden="true">
    {bounds && <div className="copy-bounds" data-action="move" style={{
      left: bounds.left * zoom, top: bounds.top * zoom, width: bounds.width * zoom, height: bounds.height * zoom,
      outline: shape.id !== 'rectangle' ? '1px solid rgba(57,91,74,.25)' : undefined,
    }}>
      <svg viewBox={`0 0 ${shape.width} ${shape.height}`} preserveAspectRatio="none">
        <path d={shape.path} vectorEffect="non-scaling-stroke" fill="rgba(57,91,74,.08)" stroke="white" strokeWidth="2" />
        <path d={shape.path} vectorEffect="non-scaling-stroke" fill="none" stroke="#253d32" strokeWidth="1.5" strokeDasharray="5 4" />
      </svg>
      {copyBounds && handles.map((handle) => <span key={handle} className="copy-handle" data-action={handle} style={{
        left: handle.includes('w') ? '0%' : handle.includes('e') ? '100%' : '50%',
        top: handle.includes('n') ? '0%' : handle.includes('s') ? '100%' : '50%',
        cursor: `${handle}-resize`,
      }} />)}
    </div>}
  </div>;
}
