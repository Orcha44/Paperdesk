import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowUpRight, Bold, Check,
  ChevronLeft, ChevronRight, CircleHelp, Copy, Eraser, FileDown, FilePlus2, FileText, FolderOpen, Grip,
  ImagePlus, Italic, Layers2, LoaderCircle, LockKeyhole, Maximize, Minus, MousePointer2,
  Pencil, Plus, Redo2, RotateCw, Save, Shapes, ShieldCheck, SquareDashedMousePointer, Trash2, Type, Underline, Undo2, X,
} from 'lucide-react';
import { COLORS, COPY_SHAPES, FONTS, MAX_ZOOM, MIN_ZOOM, SHAPES, PdfEditor, clampZoom, type Bounds, type EditorState, type Selection, type TextSettings, type Tool } from './editor';
import { CopyAreaOverlay } from './CopyAreaOverlay';
import { COMPRESSION_OPTIONS, compressionSaving, formatFileSize } from './compression';

type EditorProps = { editor: PdfEditor; state: EditorState };

function IconButton({ title, children, onClick, active, disabled, className = '' }: {
  title: string; children: ReactNode; onClick?: () => void; active?: boolean; disabled?: boolean; className?: string;
}) {
  return <button type="button" title={title} aria-label={title} aria-pressed={active} onClick={onClick}
    disabled={disabled} className={`icon-button ${active ? 'is-active' : ''} ${className}`}>{children}</button>;
}

function NumericField({ label, value, suffix, min, max, onCommit }: {
  label: string; value: number; suffix?: string; min?: number; max?: number; onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    let next = Number(draft);
    if (!draft.trim() || !Number.isFinite(next)) { setDraft(String(value)); return; }
    next = Math.max(min ?? -100000, Math.min(max ?? 100000, next));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return <label className="numeric-field"><span>{label}</span><div>
    <input aria-label={label} type="number" min={min} max={max} value={draft}
      onChange={(event) => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') { commit(); event.currentTarget.blur(); } }} />
    {suffix && <span className="input-suffix">{suffix}</span>}
  </div></label>;
}

function ColorPicker({ value, onChange, label = 'Text color' }: { value: string; onChange: (value: string) => void; label?: string }) {
  return <div className="color-picker"><div className="field-heading"><span>{label}</span>
    <label className="custom-color" title="Choose a custom color"><span>{value.toUpperCase()}</span>
      <input type="color" aria-label={`Custom ${label.toLowerCase()}`} value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#253d32'}
        onChange={(event) => onChange(event.target.value)} />
    </label></div>
    <div className="swatches">{COLORS.map((color) => <button key={color} type="button" style={{ backgroundColor: color }}
      className={`swatch ${value.toLowerCase() === color ? 'selected' : ''} ${color === '#ffffff' ? 'white-swatch' : ''}`}
      aria-label={`${label} ${color}`} aria-pressed={value.toLowerCase() === color}
      onClick={() => onChange(color)}>{value.toLowerCase() === color && <Check size={12} color={color === '#ffffff' ? '#253d32' : '#ffffff'} />}</button>)}</div>
  </div>;
}

function TextControls({ editor, state }: EditorProps) {
  const text = state.selection?.kind === 'text' ? state.selection : state.textSettings;
  const update = (value: Partial<TextSettings>) => editor.updateText(value);
  return <>
    {state.selection?.kind === 'text' && <label className="text-content field-label">Content
      <textarea aria-label="Text content" dir={text.direction} value={state.selection.text} rows={3}
        onChange={(event) => editor.replaceText(event.target.value)} onBlur={() => editor.commitText()} />
    </label>}
    <label className="field-label">Font family
      <select aria-label="Font family" value={text.fontFamily} onChange={(event) => update({ fontFamily: event.target.value })}>
        {FONTS.map((font) => <option key={font} value={font} style={{ fontFamily: font }}>{font}{font === 'David' ? ' · דוד' : ''}</option>)}
      </select>
    </label>
    <div className="type-controls"><NumericField label="Font size" value={text.fontSize} min={6} max={400} onCommit={(fontSize) => update({ fontSize })} />
      <div className="segmented format-controls">
        <IconButton title="Bold" active={text.fontWeight === 'bold' || text.fontWeight === '700'} onClick={() => update({ fontWeight: text.fontWeight === 'bold' || text.fontWeight === '700' ? 'normal' : 'bold' })}><Bold size={16} /></IconButton>
        <IconButton title="Italic" active={text.fontStyle === 'italic'} onClick={() => update({ fontStyle: text.fontStyle === 'italic' ? 'normal' : 'italic' })}><Italic size={16} /></IconButton>
        <IconButton title="Underline" active={text.underline} onClick={() => update({ underline: !text.underline })}><Underline size={16} /></IconButton>
      </div>
    </div>
    <div className="field-label">Alignment<div className="segmented alignment-controls">
      <IconButton title="Align left" active={text.textAlign === 'left'} onClick={() => update({ textAlign: 'left' })}><AlignLeft size={16} /></IconButton>
      <IconButton title="Align center" active={text.textAlign === 'center'} onClick={() => update({ textAlign: 'center' })}><AlignCenter size={16} /></IconButton>
      <IconButton title="Align right" active={text.textAlign === 'right'} onClick={() => update({ textAlign: 'right' })}><AlignRight size={16} /></IconButton>
    </div></div>
    <div className="field-label">Text direction<div className="direction-control">
      <button className={text.direction === 'ltr' ? 'selected' : ''} onClick={() => update({ direction: 'ltr', textAlign: 'left' })} aria-pressed={text.direction === 'ltr'}>English <span>LTR</span></button>
      <button className={text.direction === 'rtl' ? 'selected' : ''} onClick={() => update({ direction: 'rtl', textAlign: 'right' })} aria-pressed={text.direction === 'rtl'}>עברית <span>RTL</span></button>
    </div></div>
    <ColorPicker value={text.fill} onChange={(fill) => update({ fill })} />
    <p className="font-note">Windows fonts, including Hebrew.<br />Double-click any added text to edit it.</p>
  </>;
}

function PositionFields({ bounds, page, onChange }: {
  bounds: Bounds; page?: { width: number; height: number }; onChange: (values: Partial<Bounds>) => void;
}) {
  return <>
    <NumericField label="X position" value={Math.round(bounds.left)} suffix="px" min={page ? 0 : undefined} max={page && page.width - bounds.width} onCommit={(left) => onChange({ left })} />
    <NumericField label="Y position" value={Math.round(bounds.top)} suffix="px" min={page ? 0 : undefined} max={page && page.height - bounds.height} onCommit={(top) => onChange({ top })} />
    <NumericField label="Width" value={Math.round(bounds.width)} min={1} max={page && page.width - bounds.left} suffix="px" onCommit={(width) => onChange({ width })} />
    <NumericField label="Height" value={Math.round(bounds.height)} min={1} max={page && page.height - bounds.top} suffix="px" onCommit={(height) => onChange({ height })} />
  </>;
}

function TransformControls({ editor, selection }: { editor: PdfEditor; selection: Selection }) {
  return <section className="inspector-section"><h3>Position & size</h3>
    <div className="field-grid">
      <PositionFields bounds={selection} onChange={(values) => editor.transform(values)} />
      <NumericField label="Rotation" value={selection.angle} min={-360} max={360} suffix="°" onCommit={(angle) => editor.transform({ angle })} />
      <NumericField label="Opacity" value={selection.opacity} min={0} max={100} suffix="%" onCommit={(opacity) => editor.transform({ opacity })} />
    </div>
    <div className="object-actions">
      <button onClick={() => void editor.duplicateSelection()}><Copy size={14} /> Duplicate</button>
      <IconButton title="Rotate 90 degrees" onClick={() => editor.transform({ angle: (selection.angle + 90) % 360 })}><RotateCw size={16} /></IconButton>
      <IconButton title="Delete selected item" className="danger" onClick={() => editor.deleteSelection()}><Trash2 size={16} /></IconButton>
    </div>
    <div className="order-actions"><button onClick={() => editor.changeOrder('front')}>Bring to front <ArrowUpRight size={13} /></button>
      <button onClick={() => editor.changeOrder('back')}>Send to back <ArrowDownToLine size={13} /></button></div>
  </section>;
}

function ShapeIcon({ shape }: { shape: typeof SHAPES[number] }) {
  return <svg viewBox={shape.viewBox} aria-hidden="true"><path d={shape.path} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function CopyAreaControls({ editor, state }: EditorProps) {
  const bounds = state.copyBounds;
  return <><section className="inspector-section shape-section copy-section"><h3>Selection shape</h3>
    <div className="shape-grid">{COPY_SHAPES.map((shape) => <button type="button" key={shape.id}
      aria-pressed={state.copyShape.id === shape.id} onClick={() => editor.setCopyShape(shape)}>
      <ShapeIcon shape={shape} /><span>{shape.label}</span>
    </button>)}</div>
    <p>{bounds ? 'Drag the center to move the selection or any handle to resize it.' : 'Drag on the page to select an area. You can adjust the shape before copying.'}</p>
    <button type="button" className="button primary" disabled={!bounds} onClick={() => editor.copySelection()}>
      <Copy size={15} /> Copy selection <kbd>Ctrl + C</kbd>
    </button>
    <p>Copy the selected area and your edits as one image. Press Esc to cancel.</p>
  </section>
    {bounds && <section className="inspector-section"><h3>Position & size</h3>
      <div className="field-grid">
        <PositionFields bounds={bounds} page={editor.activePage} onChange={(values) => editor.setCopyBounds({ ...bounds, ...values })} />
      </div>
    </section>}
  </>;
}

function ShapeControls({ editor, state }: EditorProps) {
  const settings = state.shapeSettings;
  const selected = SHAPES.find((shape) => shape.id === state.selection?.shapeKind);
  return <section className="inspector-section shape-section"><h3>Add a shape</h3>
    <div className="shape-grid">{SHAPES.map((shape) => <button type="button" key={shape.id} aria-label={`Add ${shape.label.toLowerCase()}`}
      onClick={() => editor.addShape(shape.id)} title={`Add ${shape.label.toLowerCase()}`}>
      <ShapeIcon shape={shape} />
      <span>{shape.label}</span>
    </button>)}</div>
    <ColorPicker value={settings.stroke} label="Shape color" onChange={(stroke) => editor.updateShape({ stroke })} />
    <NumericField label="Shape stroke width" value={settings.strokeWidth} suffix="px" min={1} max={30} onCommit={(strokeWidth) => editor.updateShape({ strokeWidth })} />
    {(!selected || selected.closed) && <>
      <label className="shape-fill-toggle"><input type="checkbox" checked={settings.fill !== 'transparent'}
        onChange={(event) => editor.updateShape({ fill: event.target.checked ? settings.stroke : 'transparent' })} /> Fill shape</label>
      {settings.fill !== 'transparent' && <ColorPicker value={settings.fill} label="Fill color" onChange={(fill) => editor.updateShape({ fill })} />}
    </>}
    <p className="font-note">Choose a shape to add it, then drag it into place. Corner handles scale it proportionally.</p>
  </section>;
}

function CompressionPanel({ editor, state }: EditorProps) {
  const estimates = state.compressionEstimates;
  return <aside className="compression-panel" aria-label="PDF compression">
    <div className="panel-heading"><h2>Compress</h2><IconButton title="Show pages" onClick={() => editor.setTool('select')}><X size={15} /></IconButton></div>
    <div className="compression-content">
      <p className="compression-intro">Choose the size and image quality for your exported PDF.</p>
      <div className="compression-source"><span>Before compression</span><strong data-testid="compression-original-size">{estimates ? formatFileSize(estimates.original) : '—'}</strong></div>
      <fieldset className="compression-options" disabled={!!state.busy} aria-label="Compression level">
        {COMPRESSION_OPTIONS.map((option) => {
          const size = estimates?.[option.id];
          const saving = estimates && size !== undefined ? compressionSaving(size, estimates.original) : 0;
          return <label key={option.id} className={`compression-option ${state.compression === option.id ? 'selected' : ''}`}>
            <span className="compression-option-heading"><input type="radio" name="compression" aria-label={`${option.label} compression`}
              value={option.id} checked={state.compression === option.id} onChange={() => editor.setCompression(option.id)} /><strong>{option.label}</strong></span>
            <span className="compression-description">{option.description}</span>
            <span className="compression-estimate" data-testid={`compression-estimate-${option.id}`}>
              {size !== undefined ? <><strong>~ {formatFileSize(size)}</strong><span>{option.id === 'original' ? 'No change' : `~ ${saving}% smaller`}</span></>
                : <span>{state.compressionEstimateError ? 'Size unavailable' : 'Estimating size…'}</span>}
            </span>
          </label>;
        })}
      </fieldset>
      {state.compressionEstimating && <span className="compression-status" role="status"><LoaderCircle size={12} className="spin" /> Estimating this document…</span>}
      <p className="compression-note">Approximate sizes. Image-heavy PDFs usually shrink more; text-heavy PDFs may stay the same.</p>
      <p className="compression-note">Applied when you <strong>Export PDF</strong>. Existing PDF text stays searchable.</p>
    </div>
  </aside>;
}

function Inspector({ editor, state }: EditorProps) {
  const selection = state.selection;
  const showShapes = state.tool === 'shapes' || selection?.kind === 'shape';
  const showText = selection?.kind === 'text' || (!selection && state.tool === 'text');
  const showPencil = state.tool === 'pencil' || selection?.kind === 'drawing';
  const showDelete = state.tool === 'delete' || selection?.kind === 'delete';
  const heading = state.tool === 'copy' ? 'Copy area' : showDelete ? 'Delete settings' : showShapes ? 'Shapes' : showPencil ? 'Pencil settings' : showText ? 'Text settings' : selection?.kind === 'image' ? 'Image settings' : selection ? 'Selection' : 'Make it your own';
  return <aside className="inspector"><div className="panel-heading"><h2>{heading}</h2><span className="small-dot" /></div>
    <fieldset disabled={!!state.busy} className="inspector-fields">
      {state.tool === 'copy' ? <CopyAreaControls editor={editor} state={state} />
        : showDelete ? <section className="inspector-section delete-section">
        <ColorPicker value={state.deleteColor} label="Delete color" onChange={(color) => editor.setDeleteColor(color)} />
        <p className="font-note">Drag across an area to cover it with a solid rectangle. Choose white or a color that matches your page. The rectangle saves without an outline.</p>
        <p className="font-note">Use Select to move or resize a delete area. Original content is covered and remains in the PDF.</p>
      </section>
        : showShapes ? <ShapeControls editor={editor} state={state} />
        : showText ? <section className="inspector-section"><TextControls editor={editor} state={state} /></section>
        : showPencil ? <section className="inspector-section"><ColorPicker value={state.pencilColor} label="Stroke color" onChange={(color) => editor.setPencil(color, state.pencilWidth)} />
          <div className="brush-width"><div className="field-heading"><span>Stroke width</span><span>{state.pencilWidth} px</span></div>
            <input aria-label="Stroke width" type="range" min="1" max="30" value={state.pencilWidth} onChange={(event) => editor.setPencil(state.pencilColor, Number(event.target.value))} />
            <div className="brush-preview"><svg viewBox="0 0 200 42"><path d="M10 30 C40 0 55 44 90 20 S140 5 190 21" stroke={state.pencilColor} strokeWidth={state.pencilWidth} fill="none" strokeLinecap="round" /></svg></div>
          </div><p className="font-note">Draw directly on the page. Switch to Select to move, resize, or rotate any stroke.</p></section>
          : !selection ? <section className="welcome-panel"><div className="welcome-art"><div className="mini-paper"><span /><span /><span /><Pencil size={25} /></div><span className="sparkle-one">✦</span><span className="sparkle-two">✧</span></div>
            <h3>A little change.<br />A finished document.</h3><p>Add a note, drop in an image,<br />or put your ideas on the page.</p>
            <button className="outline-button" onClick={() => { editor.setTool('text'); editor.addText(); }}><Plus size={15} /> Add your first text</button>
            <div className="welcome-divider" /><div className="step"><span>1</span><p>Choose a tool on the left.</p></div>
            <div className="step"><span>2</span><p>Click the page to create.</p></div><div className="step"><span>3</span><p>Select an item to make it fit.</p></div>
          </section> : <section className="inspector-section"><p className="font-note">Drag a corner handle to scale proportionally. Use the handle above your item to rotate it.</p></section>}
      {selection && <TransformControls editor={editor} selection={selection} />}
      {state.layers.length > 0 && <section className="inspector-section layer-section"><h3><Layers2 size={14} /> On this page <span>{state.layers.length}</span></h3>
        <div className="layer-list">{state.layers.map((layer) => <button key={layer.index} className={layer.selected ? 'selected' : ''} onClick={() => editor.selectLayer(layer.index)}>
          {layer.kind === 'text' ? <Type size={14} /> : layer.kind === 'image' ? <ImagePlus size={14} /> : layer.kind === 'delete' ? <Eraser size={14} /> : layer.kind === 'shape' ? <Shapes size={14} /> : <Pencil size={14} />}
          <span dir="auto">{layer.label}</span><Grip size={12} /></button>)}</div>
      </section>}
    </fieldset>
    <div className="privacy-note"><ShieldCheck size={16} /><p>Just you and your files.<br /><span>Everything stays on this device.</span></p></div>
  </aside>;
}

function Shortcuts({ close }: { close: () => void }) {
  return <div className="modal-backdrop" onMouseDown={close}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" onMouseDown={(event) => event.stopPropagation()}>
    <div className="modal-heading"><div><span className="eyebrow">A SMALL HELPING HAND</span><h2 id="shortcuts-title">Less clicking, more creating.</h2></div><IconButton title="Close shortcuts" onClick={close}><X size={18} /></IconButton></div>
    <div className="shortcut-list">{[['Undo', 'Ctrl + Z'], ['Redo', 'Ctrl + Y / Ctrl + Shift + Z'], ['Copy / cut / paste selection', 'Ctrl + C / X / V'], ['Copy area as a new image', 'C, drag, Ctrl + C'], ['Zoom in / out', 'Ctrl + mouse wheel'], ['Duplicate selection', 'Ctrl + D'], ['Select all added items', 'Ctrl + A'], ['Save editable project', 'Ctrl + S'], ['Delete selection', 'Delete'], ['Nudge item / bigger step', '↑ ↓ ← → / Shift'], ['Select / add text / pencil / delete area', 'V / T / P / E'], ['Finish editing / deselect', 'Esc']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div>
    <p className="modal-note">On a Mac, use ⌘ in place of Ctrl. Hold Shift and click to select several items. Corner handles scale proportionally without a modifier; the top handle rotates. Each paste is offset slightly from the original.</p>
    <p className="modal-note">Edit text, images, shapes, and drawings you add. Existing PDF content stays in the background. Save a project to keep your additions editable; PDF export flattens additions for consistent appearance.</p>
  </section></div>;
}

function Workspace({ editor, state, canvasElement }: EditorProps & { canvasElement: ReactNode }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const workArea = useRef<HTMLDivElement>(null);
  const zoomAnchor = useRef<{ pageX: number; pageY: number; clientX: number; clientY: number } | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const [newDialog, setNewDialog] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const page = state.pages.find((item) => item.id === state.activePageId)!;
  const pageIndex = state.pages.indexOf(page);
  const changeZoom = useCallback((value: number, pointer?: { clientX: number; clientY: number }) => {
    if (editor.state.busy || !Number.isFinite(value)) return;
    const next = clampZoom(value);
    const previous = editor.state.zoom;
    if (next === previous) return;
    const area = workArea.current?.querySelector<HTMLElement>('.canvas-scroll');
    const paper = area?.querySelector<HTMLElement>('.paper-container');
    if (area && paper && !zoomAnchor.current) {
      const bounds = area.getBoundingClientRect();
      const pageBounds = paper.getBoundingClientRect();
      const clientX = pointer?.clientX ?? bounds.left + area.clientWidth / 2;
      const clientY = pointer?.clientY ?? bounds.top + area.clientHeight / 2;
      zoomAnchor.current = { pageX: (clientX - pageBounds.left) / previous, pageY: (clientY - pageBounds.top) / previous, clientX, clientY };
    }
    editor.setZoom(next);
    if (editor.state.zoom === previous) zoomAnchor.current = null;
  }, [editor]);
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const area = workArea.current?.querySelector<HTMLElement>('.canvas-scroll');
    const paper = area?.querySelector<HTMLElement>('.paper-container');
    if (!anchor || !area || !paper) return;
    zoomAnchor.current = null;
    const bounds = paper.getBoundingClientRect();
    area.scrollLeft += bounds.left + anchor.pageX * state.zoom - anchor.clientX;
    area.scrollTop += bounds.top + anchor.pageY * state.zoom - anchor.clientY;
    editor.canvas.calcOffset();
  }, [editor, state.zoom]);

  const fit = useCallback(() => {
    const area = workArea.current?.querySelector<HTMLElement>('.canvas-scroll');
    if (area) editor.setZoom(Math.min((area.clientWidth - 72) / page.width, (area.clientHeight - 36) / page.height, 1.25));
  }, [editor, page.width, page.height]);

  useEffect(() => { fit(); }, [fit]);
  useEffect(() => {
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      // A native non-passive listener prevents the browser from zooming the whole interface.
      event.preventDefault();
      if (shortcuts || newDialog || !event.deltaY) return;
      const area = workArea.current?.querySelector<HTMLElement>('.canvas-scroll');
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? area?.clientHeight ?? 600 : 1;
      const distance = Math.max(-500, Math.min(500, event.deltaY * unit));
      const pointer = area && event.target instanceof Node && area.contains(event.target) ? event : undefined;
      changeZoom(editor.state.zoom * Math.exp(-distance * .0015), pointer);
    };
    window.addEventListener('wheel', wheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', wheel, { capture: true });
  }, [changeZoom, editor, shortcuts, newDialog]);
  useEffect(() => {
    if (!state.notice) return;
    const timer = setTimeout(() => editor.dismissNotice(), state.notice.error ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [state.notice, editor]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setShortcuts(false); setNewDialog(false); editor.deselect(); return; }
      if (editor.state.busy || shortcuts || newDialog || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : document.body;
      const field = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;
      const command = event.ctrlKey || event.metaKey;
      // Physical letter codes keep command shortcuts working on Hebrew and other layouts.
      const key = command && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
      if (command && key === 's') { event.preventDefault(); editor.saveProject(); return; }
      const canvasText = target.getAttribute('data-fabric') === 'textarea';
      const nativeText = !canvasText && (target.tagName === 'TEXTAREA' || target.isContentEditable
        || (target instanceof HTMLInputElement && !['number', 'range', 'color', 'checkbox'].includes(target.type)));
      if (command && (key === 'z' || key === 'y') && !nativeText) {
        event.preventDefault();
        event.stopPropagation();
        // Commit a focused size/rotation field before applying document history.
        if (field && !canvasText) target.blur();
        void (key === 'y' || event.shiftKey ? editor.redo() : editor.undo());
        return;
      }
      if (command && key === 'c' && editor.state.copyBounds && !nativeText) {
        event.preventDefault();
        if (field) target.blur();
        editor.copySelection();
        return;
      }
      if (field && !canvasText) return;
      if (editor.editingText) return;
      if (command && (key === 'c' || key === 'x')) { event.preventDefault(); editor.copySelection(key === 'x'); return; }
      if (command && key === 'v') { event.preventDefault(); void editor.pasteSelection(); return; }
      if (command && key === 'd') { event.preventDefault(); void editor.duplicateSelection(); return; }
      if (command && key === 'a') { event.preventDefault(); editor.selectAll(); return; }
      if (command || event.altKey) return;
      if (key === 'delete' || key === 'backspace') { event.preventDefault(); editor.deleteSelection(); }
      else if (key === 'v') editor.setTool('select');
      else if (key === 'c') editor.setTool('copy');
      else if (key === 't') editor.setTool('text');
      else if (key === 'p') editor.setTool('pencil');
      else if (key === 'e') editor.setTool('delete');
      else if (key === '?') setShortcuts(true);
      else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && state.selection) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        editor.moveSelection(event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
          event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0);
      }
    };
    window.addEventListener('keydown', keydown, { capture: true });
    return () => window.removeEventListener('keydown', keydown, { capture: true });
  }, [editor, state.busy, state.selection, shortcuts, newDialog]);

  const open = (file?: File) => { if (file) void editor.openFile(file); };
  const tools: { id: Tool | 'image'; name: string; key: string; icon: ReactNode }[] = [
    { id: 'select', name: 'Select', key: 'V', icon: <MousePointer2 size={20} /> },
    { id: 'copy', name: 'Copy area', key: 'C', icon: <SquareDashedMousePointer size={20} /> },
    { id: 'text', name: 'Text', key: 'T', icon: <Type size={21} /> },
    { id: 'image', name: 'Image', key: '', icon: <ImagePlus size={20} /> },
    { id: 'shapes', name: 'Shapes', key: '', icon: <Shapes size={20} /> },
    { id: 'pencil', name: 'Pencil', key: 'P', icon: <Pencil size={20} /> },
    { id: 'delete', name: 'Delete', key: 'E', icon: <Eraser size={20} /> },
    { id: 'compress', name: 'Compress', key: '', icon: <FileDown size={20} /> },
  ];
  return <div className="app-shell" onDragEnter={(event) => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); dragDepth.current++; setDragging(true); }}
    onDragLeave={(event) => { event.preventDefault(); if (--dragDepth.current <= 0) setDragging(false); }}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={(event) => { event.preventDefault(); dragDepth.current = 0; setDragging(false); const file = event.dataTransfer.files[0]; if (file?.type.startsWith('image/')) void editor.addImage(file); else open(file); }}>
    <input ref={fileInput} data-testid="document-input" type="file" hidden accept=".pdf,.paperdesk,application/pdf" onChange={(event) => { open(event.target.files?.[0]); event.target.value = ''; }} />
    <input ref={imageInput} data-testid="image-input" type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" onChange={(event) => { if (event.target.files?.[0]) void editor.addImage(event.target.files[0]); event.target.value = ''; }} />
    <header className="app-header"><a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="Paperdesk"><span className="brand-mark"><FileText size={22} strokeWidth={1.7} /></span><span>paperdesk<span className="brand-period">.</span></span></a>
      <div className="header-divider" /><div className="document-meta"><input key={state.name} aria-label="Document name" defaultValue={state.name} onBlur={(event) => editor.rename(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        <span className={`save-status ${state.saveStatus === 'unavailable' ? 'save-warning' : ''}`}>{state.saveStatus === 'saved' ? <Check size={11} /> : <span className="status-dot" />}{state.saveStatus === 'saved' ? 'Saved on this device' : state.saveStatus === 'saving' ? 'Saving on this device…' : state.saveStatus === 'unavailable' ? 'Use Save project to keep your work' : 'A fresh page, all yours'}</span></div>
      <div className="header-actions"><span className="local-badge"><LockKeyhole size={12} /> LOCAL WORKSPACE</span>
        <button className="button secondary" disabled={!!state.busy} onClick={() => fileInput.current?.click()}><FolderOpen size={16} /> Open PDF</button>
        <button className="button primary" disabled={!!state.busy} onClick={() => void editor.exportPdf()}><ArrowDownToLine size={16} /> Export PDF</button></div>
    </header>
    <div className="toolbar"><div className="toolbar-start"><button className="text-button" onClick={() => setNewDialog(true)} disabled={!!state.busy}><FilePlus2 size={15} /><span>New document</span></button>
      <span className="toolbar-divider" /><IconButton title="Undo (Ctrl+Z)" disabled={!state.canUndo || !!state.busy} onClick={() => void editor.undo()}><Undo2 size={17} /></IconButton>
      <IconButton title="Redo (Ctrl+Y)" disabled={!state.canRedo || !!state.busy} onClick={() => void editor.redo()}><Redo2 size={17} /></IconButton>
      <span className="toolbar-divider" /><button className="text-button" disabled={!!state.busy} onClick={() => editor.saveProject()}><Save size={15} /><span>Save project</span></button>
    </div><div className="toolbar-hint"><span className="tiny-sparkle">✦</span> Small edits. Possibilities on every page.</div>
      <button className="text-button help-button" onClick={() => setShortcuts(true)}><CircleHelp size={16} /><span>Shortcuts</span><kbd>?</kbd></button>
    </div>
    <div className="editor-layout"><nav className="tool-rail" aria-label="Editing tools"><div className="rail-tools">{tools.map((tool) => <button key={tool.id}
      className={`tool-button ${state.tool === tool.id ? 'active' : ''}`} title={`${tool.name}${tool.key ? ` (${tool.key})` : ''}`} disabled={!!state.busy}
      aria-label={tool.id === 'text' ? 'Add text tool' : tool.id === 'image' ? 'Add image' : `${tool.name} tool`} aria-pressed={state.tool === tool.id}
      onClick={() => tool.id === 'image' ? imageInput.current?.click() : editor.setTool(tool.id)}>{tool.icon}<span>{tool.name}</span></button>)}</div>
      <div className="rail-bottom"><span className="rail-line" /><IconButton title="Keyboard shortcuts" onClick={() => setShortcuts(true)}><CircleHelp size={19} /></IconButton></div></nav>
      {state.tool === 'compress' ? <CompressionPanel editor={editor} state={state} /> : <aside className="pages-panel"><div className="panel-heading"><h2>Pages <span className="count-badge">{state.pages.length}</span></h2>
        <IconButton title="Add blank page" disabled={!!state.busy} onClick={() => void editor.addPage()}><Plus size={17} /></IconButton></div>
        <div className="page-list">{state.pages.map((item, index) => <button key={item.id} className={`page-item ${state.activePageId === item.id ? 'active' : ''}`} onClick={() => void editor.goToPage(item.id)} disabled={!!state.busy} aria-label={`Go to page ${index + 1}`} aria-current={state.activePageId === item.id ? 'page' : undefined}>
          <div className="page-thumbnail" style={{ aspectRatio: `${item.width} / ${item.height}` }}>{state.thumbnails[item.id] && <img src={state.thumbnails[item.id]} alt={`Page ${index + 1} preview`} />}
            {state.activePageId === item.id && <span className="page-selected-check"><Check size={10} /></span>}</div><span className="page-label">Page {index + 1}<span>{item.sourceIndex === null ? 'Blank page' : 'Original PDF'}</span></span>
        </button>)}<button className="add-page-button" disabled={!!state.busy} onClick={() => void editor.addPage()}><Plus size={15} /> Add page</button></div>
        <div className="pages-footer"><FileText size={13} /><span>{Math.round(page.width)} × {Math.round(page.height)} pt</span><IconButton title="Delete current page" disabled={state.pages.length < 2 || !!state.busy} onClick={() => void editor.deletePage()}><Trash2 size={13} /></IconButton></div>
      </aside>}
      <main className="work-area" ref={workArea}><div className="workspace-heading"><div><span className="workspace-eyebrow">YOUR WORKSPACE</span><span className="workspace-page">Page {pageIndex + 1} <span>/ {state.pages.length}</span></span></div>
        <div className="workspace-zoom"><div className="zoom-controls" role="group" aria-label="Page zoom">
          <button type="button" className="zoom-step" aria-label="Zoom out" title="Zoom out (Ctrl + mouse wheel)" disabled={state.zoom <= MIN_ZOOM || !!state.busy} onClick={() => changeZoom(editor.state.zoom - .1)}><Minus size={16} /><span>Zoom out</span></button>
          <select aria-label="Zoom level" value={Math.round(state.zoom * 100)} disabled={!!state.busy} onChange={(event) => changeZoom(Number(event.target.value) / 100)}>
            {[...new Set([MIN_ZOOM * 100, 50, 75, 100, 125, 150, 200, 250, 300, 350, MAX_ZOOM * 100, Math.round(state.zoom * 100)])].sort((a, b) => a - b).map((value) => <option key={value} value={value}>{value}%</option>)}
          </select>
          <button type="button" className="zoom-step" aria-label="Zoom in" title="Zoom in (Ctrl + mouse wheel)" disabled={state.zoom >= MAX_ZOOM || !!state.busy} onClick={() => changeZoom(editor.state.zoom + .1)}><Plus size={16} /><span>Zoom in</span></button>
          <span className="zoom-divider" /><IconButton title="Fit page to workspace" disabled={!!state.busy} onClick={fit}><Maximize size={15} /></IconButton>
        </div><span className="zoom-hint">Ctrl + mouse wheel to zoom</span></div></div>
        <div className="canvas-scroll"><div className="paper-container" style={{ width: page.width * state.zoom, height: page.height * state.zoom }}>
          {state.backgrounds[page.id] && <img className="pdf-background" alt="Original PDF page" src={state.backgrounds[page.id]} draggable={false} />}
          {canvasElement}
          {state.tool === 'copy' && <CopyAreaOverlay key={page.id} editor={editor} state={state} />}
          {page.sourceIndex === null && state.objectCount === 0 && !state.busy && state.tool === 'select' && <div className="empty-page"><div className="empty-symbol"><FileText size={33} strokeWidth={1} /><span>✦</span></div>
            <span className="eyebrow">GOOD THINGS START WITH A BLANK PAGE</span><h1>Make your mark.</h1><p>Bring in a PDF, or start something here.<br />A few words. A picture. A little imagination.</p>
            <button className="button primary" onClick={() => fileInput.current?.click()}><FolderOpen size={15} /> Open a PDF</button><button className="empty-text-button" onClick={() => editor.addText()}>or add a little text <ArrowUpRight size={13} /></button>
            <span className="drop-hint">You can also drop a file anywhere</span></div>}
        </div></div>
        <div className="canvas-bottom"><span className="canvas-footnote"><LockKeyhole size={11} /> Private by design</span><div className="zoom-controls"><IconButton title="Previous page" disabled={pageIndex === 0 || !!state.busy} onClick={() => void editor.goToPage(state.pages[pageIndex - 1].id)}><ChevronLeft size={16} /></IconButton>
          <span className="page-counter">{pageIndex + 1} <span>/ {state.pages.length}</span></span><IconButton title="Next page" disabled={pageIndex === state.pages.length - 1 || !!state.busy} onClick={() => void editor.goToPage(state.pages[pageIndex + 1].id)}><ChevronRight size={16} /></IconButton>
          </div><span className="canvas-item-count">{state.objectCount} {state.objectCount === 1 ? 'item' : 'items'} on page</span></div>
        {state.busy && <div className="busy-overlay" role="status"><span><LoaderCircle className="spin" size={20} />{state.busy}</span></div>}
      </main><Inspector editor={editor} state={state} />
    </div>
    {state.notice && <div className={`toast ${state.notice.error ? 'error' : ''}`} role={state.notice.error ? 'alert' : 'status'}>{state.notice.error ? <CircleHelp size={17} /> : <Check size={17} />}<span>{state.notice.message}</span><IconButton title="Dismiss notification" onClick={() => editor.dismissNotice()}><X size={14} /></IconButton></div>}
    {shortcuts && <Shortcuts close={() => setShortcuts(false)} />}
    {newDialog && <div className="modal-backdrop"><section className="modal new-modal" role="dialog" aria-modal="true" aria-labelledby="new-title"><div className="modal-heading"><h2 id="new-title">A fresh start?</h2><IconButton title="Cancel new document" onClick={() => setNewDialog(false)}><X size={18} /></IconButton></div>
      <p>This opens a new blank document and replaces the current workspace. Save a project first if you’d like to return to it.</p>
      <div className="modal-buttons"><button className="button secondary" onClick={() => editor.saveProject()}><Save size={15} /> Save project</button><button className="button primary" onClick={() => { setNewDialog(false); void editor.newDocument(); }}>Start blank <Plus size={15} /></button></div></section></div>}
    {dragging && <div className="drop-overlay"><div><FolderOpen size={40} strokeWidth={1.2} /><h2>A new page in the making.</h2><p>Drop your PDF, project, or image here.</p></div></div>}
  </div>;
}

function ConnectedWorkspace({ editor, canvasElement }: { editor: PdfEditor; canvasElement: ReactNode }) {
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
  return <Workspace editor={editor} state={state} canvasElement={canvasElement} />;
}

export default function App() {
  const [editor, setEditor] = useState<PdfEditor | null>(null);
  const initialized = useRef(false);
  // Keep this host mounted across editor state updates: Fabric owns its canvas wrapper.
  const canvasRef = useCallback((element: HTMLCanvasElement | null) => {
    if (element && !initialized.current) {
      initialized.current = true;
      const instance = new PdfEditor(element);
      setEditor(instance);
      void instance.restoreLocal();
    }
  }, []);
  // Fabric owns a stable DOM host while React updates the surrounding workspace.
  return <EditorMount editor={editor} canvasRef={canvasRef} />;
}

function EditorMount({ editor, canvasRef }: { editor: PdfEditor | null; canvasRef: (element: HTMLCanvasElement | null) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    const host = document.createElement('div');
    host.className = 'canvas-host';
    return host;
  });
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', 'PDF editing canvas');
    host.appendChild(canvas);
    canvasRef(canvas);
  }, [host, canvasRef]);
  useEffect(() => {
    if (hostRef.current) hostRef.current.appendChild(host);
  });
  useEffect(() => {
    if (!editor) return;
    const unload = (event: BeforeUnloadEvent) => {
      if (editor.state.saveStatus === 'saving' || editor.state.saveStatus === 'unavailable') event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [editor]);
  return editor ? <ConnectedWorkspace editor={editor} canvasElement={<div ref={hostRef} className="canvas-slot" />} /> : <div className="startup"><LoaderCircle size={22} className="spin" /> Setting up your desk…</div>;
}
