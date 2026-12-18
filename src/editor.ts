import {
  ActiveSelection, Canvas, Color, FabricImage, FabricObject, IText, Path, PencilBrush, Rect, StaticCanvas, util,
  type TPointerEvent,
} from 'fabric';
import { PDFDocument, concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, rgb, type PDFImage } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { base64ToBytes, bytesToBase64, downloadFile, readLocal, saveLocal, type Project, type ProjectPage } from './storage';
import { pageTransform, prepareRegionSources, regionOperators, type PdfRegion } from './pdf-regions';
import { compressPdf, compressionSaving, estimatePdfCompression, formatFileSize, isCompressionLevel, type CompressionEstimates, type CompressionLevel } from './compression';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const MIN_ZOOM = .25;
export const MAX_ZOOM = 4;
export const clampZoom = (value: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));

export const FONTS = ['Arial', 'Tahoma', 'Times New Roman', 'Georgia', 'Courier New', 'David'];
export const COLORS = ['#253d32', '#1f2937', '#68756c', '#be5446', '#d5a247', '#4666ac', '#8b5d9a', '#ffffff'];
export const SHAPES = [
  { id: 'check', label: 'Check mark', path: 'M6 38 L27 59 L70 8', viewBox: '0 0 78 68', closed: false },
  { id: 'cross', label: 'X mark', path: 'M8 8 L64 64 M64 8 L8 64', viewBox: '0 0 72 72', closed: false },
  { id: 'rectangle', label: 'Rectangle', path: 'M0 0 H112 V72 H0 Z', viewBox: '-8 -8 128 88', closed: true, width: 112, height: 72 },
  { id: 'circle', label: 'Circle', path: 'M40 0 A40 40 0 1 1 40 80 A40 40 0 1 1 40 0 Z', viewBox: '-8 -8 96 96', closed: true, width: 80, height: 80 },
  { id: 'triangle', label: 'Triangle', path: 'M48 0 L96 80 H0 Z', viewBox: '-8 -8 112 96', closed: true, width: 96, height: 80 },
  { id: 'diamond', label: 'Diamond', path: 'M40 0 L80 48 L40 96 L0 48 Z', viewBox: '-8 -8 96 112', closed: true, width: 80, height: 96 },
  { id: 'arrow', label: 'Arrow', path: 'M0 28 H100 M74 2 L100 28 L74 54', viewBox: '-8 -6 116 68', closed: false },
  { id: 'line', label: 'Line', path: 'M0 0 H112', viewBox: '-8 -32 128 64', closed: false },
] as const;
export const COPY_SHAPES = SHAPES.filter((shape) => shape.closed);
export type Bounds = { left: number; top: number; width: number; height: number };
export type ShapeKind = typeof SHAPES[number]['id'];
export type ShapeSettings = { stroke: string; strokeWidth: number; fill: string };
export type Tool = 'select' | 'copy' | 'text' | 'pencil' | 'shapes' | 'delete' | 'compress';

declare module 'fabric' {
  interface FabricObject { shapeKind?: ShapeKind; deleteRegion?: boolean; pdfRegion?: PdfRegion; }
  interface SerializedObjectProps { shapeKind?: ShapeKind; deleteRegion?: boolean; pdfRegion?: PdfRegion; }
}

FabricObject.customProperties = [...new Set([...FabricObject.customProperties, 'shapeKind', 'deleteRegion', 'pdfRegion'])];
export type TextSettings = {
  fontFamily: string; fontSize: number; fontWeight: string; fontStyle: IText['fontStyle'];
  underline: boolean; fill: string; direction: 'ltr' | 'rtl'; textAlign: IText['textAlign'];
};
export type Selection = {
  kind: 'text' | 'image' | 'drawing' | 'shape' | 'delete' | 'multiple'; text: string; shapeKind?: ShapeKind;
  left: number; top: number; width: number; height: number; angle: number; opacity: number;
} & TextSettings;
export type EditorState = {
  name: string; pages: ProjectPage[]; activePageId: string; tool: Tool; zoom: number;
  canUndo: boolean; canRedo: boolean; selection: Selection | null; objectCount: number;
  textSettings: TextSettings; pencilColor: string; pencilWidth: number; shapeSettings: ShapeSettings; deleteColor: string;
  copyShape: typeof COPY_SHAPES[number]; copyBounds: Bounds | null;
  busy: string | null; saveStatus: 'ready' | 'saving' | 'saved' | 'unavailable';
  thumbnails: Record<string, string>; backgrounds: Record<string, string>;
  notice: { message: string; error: boolean; id: number } | null;
  layers: { index: number; label: string; kind: string; selected: boolean }[];
  compression: CompressionLevel; compressionEstimates: CompressionEstimates | null;
  compressionEstimating: boolean; compressionEstimateError: boolean;
};

const EMPTY = () => ({ version: '6.0.0', objects: [] });
const blankPage = (): ProjectPage => ({
  id: crypto.randomUUID(), width: 595.28, height: 841.89, sourceIndex: null, objects: EMPTY(),
});
const defaults: TextSettings = {
  fontFamily: 'Arial', fontSize: 24, fontWeight: 'normal', fontStyle: 'normal',
  underline: false, fill: '#253d32', direction: 'ltr', textAlign: 'left',
};
const objectAppearance = {
  cornerStyle: 'circle' as const, cornerSize: 9, transparentCorners: false,
  cornerColor: '#ffffff', cornerStrokeColor: '#395b4a', borderColor: '#395b4a',
  borderScaleFactor: 1.3, padding: 5,
};

FabricObject.ownDefaults = {
  ...FabricObject.ownDefaults, cornerStyle: 'circle', cornerSize: 9, transparentCorners: false,
  cornerColor: '#ffffff', cornerStrokeColor: '#395b4a', borderColor: '#395b4a',
  borderScaleFactor: 1.3, padding: 5,
};

export class PdfEditor {
  canvas: Canvas;
  private listeners = new Set<() => void>();
  private original: Uint8Array | null = null;
  private sourceBase64: string | null = null;
  private pdf: pdfjs.PDFDocumentProxy | null = null;
  private history: string[] = [];
  private historyIndex = -1;
  private loading = false;
  private autosaveTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private textEditStart: string | null = null;
  private clipboard: string | null = null;
  private pasteOffset = 0;
  private deleteDraft: { start: { x: number; y: number }; rectangle: Rect } | null = null;
  private exportRevision = 0;
  private preparedPdf: { revision: number; bytes: Uint8Array } | null = null;
  private compressionTimer?: ReturnType<typeof setTimeout>;
  private compressionController: AbortController | null = null;
  state: EditorState;

  constructor(element: HTMLCanvasElement) {
    const page = blankPage();
    this.canvas = new Canvas(element, {
      width: page.width, height: page.height, preserveObjectStacking: true,
      selectionColor: 'rgba(57,91,74,.08)', selectionBorderColor: '#395b4a',
      selectionLineWidth: 1, stopContextMenu: true,
      // Corner handles always preserve the current aspect ratio, with no modifier needed.
      uniformScaling: true, uniScaleKey: null,
    });
    this.state = {
      name: 'Untitled document', pages: [page], activePageId: page.id, tool: 'select', zoom: 1,
      canUndo: false, canRedo: false, selection: null, objectCount: 0,
      textSettings: { ...defaults }, pencilColor: '#253d32', pencilWidth: 3,
      shapeSettings: { stroke: '#253d32', strokeWidth: 4, fill: 'transparent' },
      deleteColor: '#ffffff', copyShape: COPY_SHAPES[0], copyBounds: null,
      busy: null, saveStatus: 'ready', thumbnails: {}, backgrounds: {}, notice: null, layers: [],
      compression: 'original', compressionEstimates: null, compressionEstimating: false, compressionEstimateError: false,
    };
    this.canvas.on('selection:created', () => this.syncSelection());
    this.canvas.on('selection:updated', () => this.syncSelection());
    this.canvas.on('selection:cleared', () => this.syncSelection());
    this.canvas.on('object:modified', () => this.commit());
    this.canvas.on('path:created', ({ path }) => {
      path.set({ ...objectAppearance, strokeUniform: true });
      this.commit();
    });
    this.canvas.on('text:editing:entered', () => { this.textEditStart = this.snapshot(); });
    this.canvas.on('text:editing:exited', () => {
      if (!this.loading && this.textEditStart !== this.snapshot()) this.commit();
      this.textEditStart = null;
    });
    this.canvas.on('text:changed', () => { this.syncSelection(); this.invalidateCompression(); this.queueAutosave(); });
    this.canvas.on('mouse:down', (event) => {
      if (this.loading || this.state.busy) return;
      if (this.state.tool === 'delete') {
        if ('button' in event.e && event.e.button !== 0) return;
        this.startDeleteRegion(event.e);
        return;
      }
      if (this.state.tool !== 'text' || event.target) return;
      const point = this.canvas.getScenePoint(event.e);
      this.addText(point.x, point.y);
    });
    this.canvas.on('mouse:move', (event) => this.resizeDeleteRegion(event.e));
    this.canvas.on('mouse:up', (event) => this.finishDeleteRegion(event.e));
    this.resetHistory();
    this.updateThumbnail();
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.state;
  private emit(patch: Partial<EditorState> = {}) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  notify(message: string, error = false) {
    this.emit({ notice: { message, error, id: Date.now() } });
  }
  dismissNotice() { this.emit({ notice: null }); }
  get activePage() { return this.state.pages.find((page) => page.id === this.state.activePageId)!; }
  private get active() { return this.canvas.getActiveObject(); }
  get editingText() { return this.active instanceof IText && this.active.isEditing; }

  private syncSelection() {
    if (this.loading) return;
    const object = this.active;
    const text = object instanceof IText ? object : null;
    const selection: Selection | null = object ? {
      ...this.state.textSettings,
      kind: object instanceof ActiveSelection ? 'multiple' : text ? 'text' : object instanceof FabricImage ? 'image' : object.deleteRegion ? 'delete' : object.shapeKind ? 'shape' : 'drawing',
      shapeKind: object.shapeKind,
      text: text?.text ?? '', left: Math.round(object.left), top: Math.round(object.top),
      width: Math.round(object.getScaledWidth()), height: Math.round(object.getScaledHeight()),
      angle: Math.round(object.angle), opacity: Math.round(object.opacity * 100),
      ...(text ? {
        fontFamily: text.fontFamily, fontSize: text.fontSize,
        fontWeight: String(text.fontWeight), fontStyle: text.fontStyle,
        underline: text.underline, fill: String(text.fill), direction: text.direction === 'rtl' ? 'rtl' : 'ltr',
        textAlign: text.textAlign,
      } : {}),
    } : null;
    const selected = this.canvas.getActiveObjects();
    this.emit({
      selection, objectCount: this.canvas.getObjects().length,
      ...(selection?.kind === 'drawing' && object ? { pencilColor: String(object.stroke), pencilWidth: object.strokeWidth } : {}),
      ...(selection?.kind === 'delete' && object ? { deleteColor: String(object.fill) } : {}),
      ...(selection?.kind === 'shape' && object ? { shapeSettings: {
        stroke: String(object.stroke), strokeWidth: object.strokeWidth, fill: String(object.fill || 'transparent'),
      } } : {}),
      layers: this.canvas.getObjects().map((item, index) => ({
        index, label: item instanceof IText ? item.text.slice(0, 30) || 'Empty text' : item instanceof FabricImage ? 'Image' : item.deleteRegion ? 'Delete area' : SHAPES.find((shape) => shape.id === item.shapeKind)?.label ?? 'Pencil drawing',
        kind: item instanceof IText ? 'text' : item instanceof FabricImage ? 'image' : item.deleteRegion ? 'delete' : item.shapeKind ? 'shape' : 'drawing',
        selected: selected.includes(item),
      })).reverse(),
    });
  }

  private saveActive() {
    if (this.loading) return;
    this.activePage.objects = this.canvas.toObject();
  }
  private snapshot() {
    this.saveActive();
    return JSON.stringify({ name: this.state.name, pages: this.state.pages, activePageId: this.state.activePageId });
  }
  private resetHistory() {
    this.invalidateCompression();
    this.history = [this.snapshot()];
    this.historyIndex = 0;
    this.emit({ canUndo: false, canRedo: false });
  }
  private commit() {
    if (this.loading || this.disposed) return;
    const snapshot = this.snapshot();
    if (this.history[this.historyIndex] !== snapshot) {
      this.invalidateCompression();
      this.history = this.history.slice(0, this.historyIndex + 1);
      this.history.push(snapshot);
      if (this.history.length > 80) this.history.shift();
      this.historyIndex = this.history.length - 1;
    }
    this.emit({ pages: [...this.state.pages], canUndo: this.historyIndex > 0, canRedo: this.historyIndex < this.history.length - 1 });
    this.syncSelection();
    this.updateThumbnail();
    this.queueAutosave();
  }

  private queueAutosave() {
    clearTimeout(this.autosaveTimer);
    this.emit({ saveStatus: 'saving' });
    this.autosaveTimer = setTimeout(() => {
      const project = this.project();
      void saveLocal(project).then(() => this.emit({ saveStatus: 'saved' }))
        .catch(() => this.emit({ saveStatus: 'unavailable' }));
    }, 400);
  }

  private project(): Project {
    this.saveActive();
    return {
      format: 'paperdesk', version: 1, name: this.state.name, sourcePdf: this.sourceBase64,
      pages: JSON.parse(JSON.stringify(this.state.pages)), activePageId: this.state.activePageId,
      compression: this.state.compression,
    };
  }

  async restoreLocal() {
    this.emit({ busy: 'Opening your workspace…' });
    try {
      const project = await readLocal();
      if (project && !this.disposed) {
        await this.loadProject(project);
        this.notify('Your last workspace is ready.');
      }
    } catch {
      this.notify('Local recovery is unavailable. You can still save a project file.', true);
    } finally { this.emit({ busy: null }); }
  }

  finishEditing() {
    if (this.active instanceof IText && this.active.isEditing) this.active.exitEditing();
  }

  async undo() {
    this.finishEditing();
    if (this.historyIndex <= 0 || this.loading || this.state.busy) return;
    await this.restoreHistory(this.historyIndex - 1);
  }
  async redo() {
    this.finishEditing();
    if (this.historyIndex >= this.history.length - 1 || this.loading || this.state.busy) return;
    await this.restoreHistory(this.historyIndex + 1);
  }
  private async restoreHistory(index: number) {
    this.loading = true;
    this.emit({ busy: 'Updating document…' });
    try {
      const snapshot = JSON.parse(this.history[index]);
      this.emit({ name: snapshot.name, pages: snapshot.pages, activePageId: snapshot.activePageId });
      await this.loadActiveCanvas();
      this.historyIndex = index;
    } finally {
      this.loading = false;
      this.emit({ busy: null, canUndo: this.historyIndex > 0, canRedo: this.historyIndex < this.history.length - 1 });
      this.syncSelection();
      this.updateThumbnail();
      this.invalidateCompression();
      this.queueAutosave();
    }
  }

  private async loadActiveCanvas() {
    this.cancelDeleteRegion();
    this.setCopyBounds(null);
    const page = this.activePage;
    this.canvas.discardActiveObject();
    await this.canvas.loadFromJSON(page.objects);
    this.canvas.getObjects().forEach((object) => object.set(objectAppearance));
    this.applyZoom();
    this.canvas.requestRenderAll();
  }

  private applyZoom() {
    const page = this.activePage;
    this.canvas.setDimensions({ width: page.width * this.state.zoom, height: page.height * this.state.zoom });
    this.canvas.setViewportTransform([this.state.zoom, 0, 0, this.state.zoom, 0, 0]);
    this.canvas.calcOffset();
  }

  setZoom(zoom: number) {
    if (this.loading || !Number.isFinite(zoom)) return;
    this.cancelDeleteRegion();
    this.emit({ zoom: clampZoom(zoom) });
    this.applyZoom();
  }

  setTool(tool: Tool) {
    this.finishEditing();
    this.cancelDeleteRegion();
    this.canvas.isDrawingMode = tool === 'pencil';
    this.canvas.selection = tool !== 'delete';
    this.canvas.skipTargetFind = tool === 'delete';
    this.canvas.defaultCursor = tool === 'text' ? 'text' : tool === 'delete' ? 'crosshair' : 'default';
    if (tool === 'shapes' || tool === 'delete' || tool === 'compress' || tool === 'copy') this.canvas.discardActiveObject();
    if (tool === 'pencil') {
      this.canvas.discardActiveObject();
      const brush = new PencilBrush(this.canvas);
      brush.color = this.state.pencilColor;
      brush.width = this.state.pencilWidth;
      brush.limitedToCanvasSize = true;
      this.canvas.freeDrawingBrush = brush;
    }
    this.canvas.requestRenderAll();
    this.emit({ tool, copyBounds: null });
    this.syncSelection();
    if (tool === 'compress' && !this.state.compressionEstimates) this.scheduleCompressionEstimate(0);
    else if (tool !== 'compress') {
      clearTimeout(this.compressionTimer);
      this.compressionController?.abort();
      this.emit({ compressionEstimating: false });
    }
  }

  setCompression(compression: CompressionLevel) {
    if (this.state.busy || !isCompressionLevel(compression) || compression === this.state.compression) return;
    this.emit({ compression });
    this.queueAutosave();
  }

  private invalidateCompression() {
    this.exportRevision++;
    this.preparedPdf = null;
    this.compressionController?.abort();
    clearTimeout(this.compressionTimer);
    this.emit({ compressionEstimates: null, compressionEstimating: false, compressionEstimateError: false });
    if (this.state.tool === 'compress') this.scheduleCompressionEstimate();
  }

  private scheduleCompressionEstimate(delay = 450) {
    clearTimeout(this.compressionTimer);
    if (this.disposed || this.state.tool !== 'compress') return;
    this.emit({ compressionEstimating: true, compressionEstimateError: false });
    this.compressionTimer = setTimeout(() => {
      if (this.state.busy || this.loading) this.scheduleCompressionEstimate();
      else void this.prepareCompressionEstimates();
    }, delay);
  }

  private get pagePoints() { return Math.max(...this.state.pages.map((page) => Math.max(page.width, page.height))); }

  private async prepareCompressionEstimates() {
    this.compressionController?.abort();
    const controller = new AbortController();
    this.compressionController = controller;
    const revision = this.exportRevision;
    const points = this.pagePoints;
    this.saveActive();
    try {
      const bytes = this.preparedPdf?.revision === revision ? this.preparedPdf.bytes : await this.buildPdf(controller.signal);
      controller.signal.throwIfAborted();
      this.preparedPdf = { revision, bytes };
      const compressionEstimates = await estimatePdfCompression(bytes, points, controller.signal);
      controller.signal.throwIfAborted();
      this.emit({ compressionEstimates, compressionEstimating: false });
    } catch {
      if (!controller.signal.aborted) this.emit({ compressionEstimating: false, compressionEstimateError: true });
    }
  }

  addText(x?: number, y?: number) {
    if (this.loading || this.state.busy) return;
    this.finishEditing();
    const settings = this.state.textSettings;
    const rtl = settings.direction === 'rtl';
    const text = new IText(rtl ? 'הטקסט שלך כאן' : 'Your text here', {
      ...settings, ...objectAppearance, left: x ?? 64, top: y ?? 80 + (this.canvas.getObjects().length % 8) * 36,
      originX: 'left', originY: 'top', lineHeight: 1.25, editable: true,
    });
    this.setTool('select');
    this.canvas.add(text);
    this.canvas.setActiveObject(text);
    this.commit();
    text.enterEditing();
    text.selectAll();
    text.hiddenTextarea?.focus();
  }

  updateText(settings: Partial<TextSettings>) {
    this.emit({ textSettings: { ...this.state.textSettings, ...settings } });
    const objects = this.canvas.getActiveObjects().filter((object) => object instanceof IText) as IText[];
    if (!objects.length) return;
    this.finishEditing();
    for (const text of objects) {
      text.set(settings);
      text.setCoords();
    }
    this.canvas.requestRenderAll();
    this.commit();
  }

  replaceText(value: string, commit = false) {
    if (!(this.active instanceof IText)) return;
    this.active.set('text', value);
    this.active.setCoords();
    this.canvas.requestRenderAll();
    this.syncSelection();
    this.invalidateCompression();
    this.queueAutosave();
    if (commit) this.commit();
  }
  commitText() { this.commit(); }

  setPencil(color: string, width: number) {
    this.emit({ pencilColor: color, pencilWidth: width });
    if (this.canvas.freeDrawingBrush) {
      this.canvas.freeDrawingBrush.color = color;
      this.canvas.freeDrawingBrush.width = width;
    }
    const paths = this.canvas.getActiveObjects().filter((object) => object instanceof Path && !object.shapeKind);
    if (paths.length) {
      paths.forEach((path) => path.set({ stroke: color, strokeWidth: width }));
      this.canvas.requestRenderAll();
      this.commit();
    }
  }

  setDeleteColor(color: string) {
    if (this.loading || this.state.busy) return;
    this.emit({ deleteColor: color });
    const regions = this.canvas.getActiveObjects().filter((object) => object.deleteRegion);
    if (!regions.length) return;
    regions.forEach((region) => region.set({ fill: color }));
    this.canvas.requestRenderAll();
    this.commit();
  }

  private deletePoint(event: TPointerEvent) {
    const point = this.canvas.getScenePoint(event);
    return {
      x: Math.max(0, Math.min(this.activePage.width, point.x)),
      y: Math.max(0, Math.min(this.activePage.height, point.y)),
    };
  }

  private startDeleteRegion(event: TPointerEvent) {
    this.cancelDeleteRegion();
    const start = this.deletePoint(event);
    const rectangle = new Rect({
      ...objectAppearance, left: start.x, top: start.y, width: 0, height: 0,
      originX: 'left', originY: 'top', fill: this.state.deleteColor, stroke: null, strokeWidth: 0,
      rx: 0, ry: 0, objectCaching: false, selectable: false, evented: false, excludeFromExport: true,
    });
    rectangle.set('deleteRegion', true);
    this.deleteDraft = { start, rectangle };
    this.canvas.add(rectangle);
  }

  private resizeDeleteRegion(event: TPointerEvent) {
    if (!this.deleteDraft) return;
    const { start, rectangle } = this.deleteDraft;
    const point = this.deletePoint(event);
    rectangle.set({
      left: Math.min(start.x, point.x), top: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y),
    });
    this.canvas.requestRenderAll();
  }

  private finishDeleteRegion(event: TPointerEvent) {
    if (!this.deleteDraft) return;
    this.resizeDeleteRegion(event);
    const { rectangle } = this.deleteDraft;
    if (rectangle.width < 1 || rectangle.height < 1) {
      this.cancelDeleteRegion();
      return;
    }
    this.deleteDraft = null;
    rectangle.set({ selectable: true, evented: true, excludeFromExport: false });
    rectangle.setCoords();
    this.commit();
  }

  private cancelDeleteRegion() {
    if (!this.deleteDraft) return;
    this.canvas.remove(this.deleteDraft.rectangle);
    this.deleteDraft = null;
    this.canvas.requestRenderAll();
  }

  addShape(kind: ShapeKind) {
    if (this.loading || this.state.busy) return;
    const definition = SHAPES.find((shape) => shape.id === kind);
    if (!definition) return;
    this.finishEditing();
    const shape = new Path(definition.path, {
      ...objectAppearance, ...this.state.shapeSettings,
      fill: definition.closed ? this.state.shapeSettings.fill : 'transparent',
      left: 64 + (this.canvas.getObjects().length % 8) * 20,
      top: 80 + (this.canvas.getObjects().length % 8) * 20,
      originX: 'left', originY: 'top', strokeLineCap: 'round', strokeLineJoin: 'round', strokeUniform: true,
    });
    shape.set('shapeKind', kind);
    this.setTool('select');
    this.canvas.add(shape);
    this.canvas.setActiveObject(shape);
    this.commit();
  }

  updateShape(settings: Partial<ShapeSettings>) {
    if (this.loading || this.state.busy) return;
    this.emit({ shapeSettings: { ...this.state.shapeSettings, ...settings } });
    const shapes = this.canvas.getActiveObjects().filter((object) => object.shapeKind);
    if (!shapes.length) return;
    for (const shape of shapes) {
      shape.set({ ...settings, ...(SHAPES.find((item) => item.id === shape.shapeKind)?.closed ? {} : { fill: 'transparent' }) });
      shape.setCoords();
    }
    this.canvas.requestRenderAll();
    this.commit();
  }

  async addImage(file: File) {
    if (this.state.busy || this.loading) return;
    this.finishEditing();
    this.emit({ busy: 'Adding your image…' });
    try {
      if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type)) {
        throw new Error('Choose a PNG, JPG, WebP, GIF, or BMP image.');
      }
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('This image could not be read.'));
        reader.readAsDataURL(file);
      });
      const image = await FabricImage.fromURL(url);
      const page = this.activePage;
      const scale = Math.min(1, page.width * .6 / image.width, page.height * .5 / image.height);
      this.placeImage(image, (page.width - image.width * scale) / 2, (page.height - image.height * scale) / 2, scale);
    } catch (error) { this.notify(error instanceof Error ? error.message : 'This image could not be opened.', true); }
    finally { this.emit({ busy: null }); }
  }

  private placeImage(image: FabricImage, left: number, top: number, scaleX: number, scaleY = scaleX) {
    image.set({ ...objectAppearance, left, top, originX: 'left', originY: 'top', scaleX, scaleY });
    this.setTool('select');
    this.canvas.add(image);
    this.canvas.setActiveObject(image);
    this.commit();
  }

  setCopyShape(copyShape: EditorState['copyShape']) { this.emit({ copyShape }); }
  setCopyBounds(copyBounds: Bounds | null) {
    if (this.state.copyBounds !== copyBounds) this.emit({ copyBounds });
  }

  private async canCopySource(page: ProjectPage, bounds: Bounds) {
    if (page.sourceIndex === null || !this.pdf) return false;
    const overlaps = ({ left, top, width, height }: Bounds) => left < bounds.left + bounds.width
      && top < bounds.top + bounds.height && left + width > bounds.left && top + height > bounds.top;
    // The original page content stream does not include added items or PDF annotations.
    if (this.canvas.getObjects().some((item) => item.visible && item.opacity && overlaps(item.getBoundingRect()))) return false;
    const source = await this.pdf.getPage(page.sourceIndex + 1);
    const view = source.getViewport({ scale: 1 });
    const annotations = await source.getAnnotations({ intent: 'display' });
    return !annotations.some(({ rect }) => {
      if (!rect) return true;
      const [x1, y1] = view.convertToViewportPoint(rect[0], rect[1]);
      const [x2, y2] = view.convertToViewportPoint(rect[2], rect[3]);
      return overlaps({ left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
    });
  }

  private async copyArea(bounds: Bounds) {
    const { left, top, width, height } = bounds;
    const { copyShape, zoom } = this.state;
    const page = this.activePage;
    this.emit({ busy: 'Copying selection…' });
    try {
      // Crop the exact page bitmap shown in the editor. Rendering the PDF again
      // at a different resolution changes text edges and the detail in scans.
      const src = this.state.backgrounds[page.id];
      const background = src ? await util.loadImage(src) : null;
      const overlay = this.canvas.getElement();
      const overlayScale = zoom * this.canvas.getRetinaScaling();
      const scaleX = background ? background.naturalWidth / page.width : overlayScale;
      const scaleY = background ? background.naturalHeight / page.height : overlayScale;
      const x = Math.min(Math.round(left * scaleX), (background?.naturalWidth ?? overlay.width) - 1);
      const y = Math.min(Math.round(top * scaleY), (background?.naturalHeight ?? overlay.height) - 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((left + width) * scaleX) - x);
      canvas.height = Math.max(1, Math.round((top + height) * scaleY) - y);
      const context = canvas.getContext('2d')!;
      if (background) {
        context.drawImage(background, -x, -y);
      } else {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      if (this.canvas.size()) {
        // Flush pending edits, then align the visible annotation pixels with the page crop.
        this.canvas.renderAll();
        context.drawImage(overlay, -x, -y, overlay.width * scaleX / overlayScale, overlay.height * scaleY / overlayScale);
      }
      if (copyShape.id !== 'rectangle') {
        context.globalCompositeOperation = 'destination-in';
        context.scale(canvas.width / copyShape.width, canvas.height / copyShape.height);
        context.fill(new Path2D(copyShape.path));
      }
      const image = await FabricImage.fromURL(canvas.toDataURL('image/png'));
      // The PNG is an editable preview and a portable fallback, not the resolution limit
      // for a mark that can be drawn from the source PDF at export time.
      if (await this.canCopySource(page, bounds).catch(() => false)) {
        image.pdfRegion = { pageId: page.id, shape: copyShape.id, ...bounds };
      }
      if (this.disposed || this.state.copyBounds !== bounds) return;
      this.placeImage(image, Math.min(left + 20, page.width - width), Math.min(top + 20, page.height - height),
        width / image.width, height / image.height);
      this.clipboard = JSON.stringify([image.toObject()]);
      this.pasteOffset = 0;
    } catch {
      this.notify('Could not copy this area. Try a smaller selection.', true);
    } finally { this.emit({ busy: null }); }
  }

  transform(values: Partial<Pick<Selection, 'left' | 'top' | 'width' | 'height' | 'angle' | 'opacity'>>) {
    const object = this.active;
    if (!object || this.loading) return;
    this.finishEditing();
    if (values.width !== undefined && values.width > 0) object.set('scaleX', values.width / (object.width + object.strokeWidth));
    if (values.height !== undefined && values.height > 0) object.set('scaleY', values.height / (object.height + object.strokeWidth));
    if (values.angle !== undefined) object.rotate(values.angle);
    if (values.opacity !== undefined) object.set('opacity', Math.max(0, Math.min(100, values.opacity)) / 100);
    if (values.left !== undefined) object.set('left', values.left);
    if (values.top !== undefined) object.set('top', values.top);
    object.setCoords();
    this.canvas.requestRenderAll();
    this.commit();
  }

  moveSelection(dx: number, dy: number) {
    if (!this.active || this.editingText || this.loading) return;
    this.transform({ left: this.active.left + dx, top: this.active.top + dy });
  }
  deleteSelection() {
    if (this.loading || this.state.busy) return;
    if (this.state.tool === 'copy') { this.setCopyBounds(null); return; }
    this.finishEditing();
    const objects = this.canvas.getActiveObjects();
    if (!objects.length) return;
    this.canvas.discardActiveObject();
    this.canvas.remove(...objects);
    this.commit();
  }
  private serializeSelection(): string | null {
    const selected = new Set(this.canvas.getActiveObjects());
    if (!selected.size) return null;
    // Canvas serialization applies an active selection's transform to its children.
    // Store those page coordinates so copying a moved/rotated group keeps its layout.
    const objects = this.canvas.getObjects().filter((object) => !object.excludeFromExport);
    return JSON.stringify(this.canvas.toObject().objects.filter((_: unknown, index: number) => selected.has(objects[index])));
  }

  copySelection(cut = false) {
    if (this.editingText || this.loading || this.state.busy) return;
    if (this.state.tool === 'copy') {
      if (!cut && this.state.copyBounds) void this.copyArea(this.state.copyBounds);
      return;
    }
    if (!this.active) return;
    this.clipboard = this.serializeSelection();
    this.pasteOffset = 0;
    if (cut) this.deleteSelection();
  }

  async pasteSelection() {
    if (!this.clipboard || this.editingText || this.loading || this.state.busy) return;
    const offset = this.pasteOffset + 20;
    if (await this.insertCopies(this.clipboard, offset)) this.pasteOffset = offset;
  }

  async duplicateSelection() {
    if (!this.active || this.loading || this.state.busy) return;
    this.finishEditing();
    const objects = this.serializeSelection();
    if (objects) await this.insertCopies(objects, 20);
  }

  private async insertCopies(serialized: string, offset: number) {
    this.emit({ busy: 'Pasting items…' });
    try {
      const clones = await util.enlivenObjects<FabricObject>(JSON.parse(serialized));
      if (this.disposed || !clones.length) return false;
      this.setTool('select');
      this.canvas.discardActiveObject();
      for (const clone of clones) {
        clone.set({ ...objectAppearance, left: clone.left + offset, top: clone.top + offset });
        clone.setCoords();
      }
      this.canvas.add(...clones);
      this.canvas.setActiveObject(clones.length === 1 ? clones[0] : new ActiveSelection(clones, { canvas: this.canvas }));
      this.canvas.requestRenderAll();
      this.commit();
      return true;
    } catch {
      this.notify('These items could not be pasted. Try copying them again.', true);
      return false;
    } finally { this.emit({ busy: null }); }
  }
  changeOrder(direction: 'front' | 'back') {
    if (!this.active) return;
    this.finishEditing();
    this.canvas.getActiveObjects().forEach((object) => {
      if (direction === 'front') this.canvas.bringObjectToFront(object);
      else this.canvas.sendObjectToBack(object);
    });
    this.commit();
  }
  selectLayer(index: number) {
    const object = this.canvas.getObjects()[index];
    if (!object || this.state.busy) return;
    this.setTool('select');
    this.canvas.setActiveObject(object);
    this.canvas.requestRenderAll();
    this.syncSelection();
  }
  selectAll() {
    if (this.editingText || this.loading || !this.canvas.getObjects().length) return;
    this.setTool('select');
    this.canvas.discardActiveObject();
    this.canvas.setActiveObject(new ActiveSelection(this.canvas.getObjects(), { canvas: this.canvas }));
    this.canvas.requestRenderAll();
    this.syncSelection();
  }
  deselect() {
    this.finishEditing();
    this.canvas.discardActiveObject();
    this.setTool('select');
    this.canvas.requestRenderAll();
  }

  rename(name: string) {
    const value = name.trim() || 'Untitled document';
    if (value === this.state.name) return;
    this.emit({ name: value });
    this.commit();
  }
  async goToPage(id: string) {
    if (id === this.state.activePageId || this.loading || this.state.busy) return;
    this.finishEditing();
    this.saveActive();
    this.updateThumbnail();
    this.loading = true;
    this.emit({ activePageId: id, busy: 'Opening page…' });
    try { await this.loadActiveCanvas(); }
    finally { this.loading = false; this.emit({ busy: null }); this.syncSelection(); }
  }
  async addPage() {
    if (this.loading || this.state.busy) return;
    this.finishEditing();
    this.saveActive();
    const page = blankPage();
    this.loading = true;
    this.emit({ pages: [...this.state.pages, page], activePageId: page.id });
    try { await this.loadActiveCanvas(); }
    finally { this.loading = false; }
    this.commit();
  }
  async deletePage() {
    if (this.state.pages.length <= 1 || this.loading || this.state.busy) return;
    this.finishEditing();
    const index = this.state.pages.findIndex((page) => page.id === this.state.activePageId);
    const pages = this.state.pages.filter((page) => page.id !== this.state.activePageId);
    this.loading = true;
    this.emit({ pages, activePageId: pages[Math.min(index, pages.length - 1)].id });
    try { await this.loadActiveCanvas(); }
    finally { this.loading = false; }
    this.commit();
  }

  async newDocument() {
    if (this.state.busy || this.loading) return;
    this.finishEditing();
    this.loading = true;
    const page = blankPage();
    this.original = null;
    this.sourceBase64 = null;
    await this.pdf?.loadingTask.destroy();
    this.pdf = null;
    this.emit({ name: 'Untitled document', pages: [page], activePageId: page.id, backgrounds: {}, thumbnails: {}, compression: 'original' });
    await this.loadActiveCanvas();
    this.loading = false;
    this.resetHistory();
    this.setTool('select');
    this.syncSelection();
    this.updateThumbnail();
    this.queueAutosave();
  }

  private async readPdf(bytes: Uint8Array, pages?: ProjectPage[]) {
    // Validate before replacing the current workspace. Encrypted PDFs are rejected explicitly.
    const validation = await PDFDocument.load(bytes);
    void validation;
    const pdf = await pdfjs.getDocument({
      data: bytes.slice(), cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
    }).promise;
    const models: ProjectPage[] = pages ?? [];
    const backgrounds: Record<string, string> = {};
    const thumbnails: Record<string, string> = {};
    try {
      const count = pages?.length ?? pdf.numPages;
      for (let index = 0; index < count; index++) {
        if (pages && pages[index].sourceIndex === null) continue;
        const sourceIndex = pages ? pages[index].sourceIndex! : index;
        const page = await pdf.getPage(sourceIndex + 1);
        const viewport = page.getViewport({ scale: 1 });
        const model = pages ? pages[index] : {
          id: crypto.randomUUID(), width: viewport.width, height: viewport.height,
          sourceIndex, objects: EMPTY(),
        };
        if (!pages) models.push(model);
        const scale = Math.min(2, 2400 / Math.max(viewport.width, viewport.height));
        const view = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(view.width);
        canvas.height = Math.ceil(view.height);
        await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: view }).promise;
        backgrounds[model.id] = canvas.toDataURL('image/png');
        const thumb = document.createElement('canvas');
        thumb.width = 140;
        thumb.height = 140 * viewport.height / viewport.width;
        thumb.getContext('2d')!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
        thumbnails[model.id] = thumb.toDataURL('image/png');
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
      return { pdf, pages: models, backgrounds, thumbnails };
    } catch (error) { await pdf.loadingTask.destroy(); throw error; }
  }

  async openFile(file: File) {
    if (this.state.busy || this.loading) return;
    this.finishEditing();
    clearTimeout(this.autosaveTimer);
    this.emit({ busy: 'Opening your document…' });
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error('Please choose a file smaller than 100 MB.');
      if (/\.paperdesk$/i.test(file.name)) {
        const project = JSON.parse(await file.text());
        await this.loadProject(project);
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const loaded = await this.readPdf(bytes);
        await this.pdf?.loadingTask.destroy();
        this.pdf = loaded.pdf;
        this.original = bytes;
        this.sourceBase64 = bytesToBase64(bytes);
        this.loading = true;
        this.emit({ ...loaded, name: file.name.replace(/\.pdf$/i, ''), activePageId: loaded.pages[0].id, compression: 'original' });
        await this.loadActiveCanvas();
        this.loading = false;
        this.resetHistory();
        this.syncSelection();
      }
      this.setTool('select');
      this.queueAutosave();
      this.notify('Document opened. Make it yours.');
    } catch (error) {
      this.loading = false;
      const message = error instanceof Error ? error.message : '';
      this.notify(/encrypt|password/i.test(message)
        ? 'This PDF is password protected. Open an unlocked copy to edit it.'
        : message.startsWith('Please') || message.startsWith('This project') ? message : 'This file could not be opened. Choose a valid PDF or Paperdesk project.', true);
    } finally { this.emit({ busy: null }); }
  }

  private validateProject(project: Project) {
    if (project?.format !== 'paperdesk' || project.version !== 1 || !Array.isArray(project.pages)
      || !project.pages.length || project.pages.length > 2000 || typeof project.name !== 'string'
      || !(project.sourcePdf === null || typeof project.sourcePdf === 'string')
      || !(project.compression === undefined || isCompressionLevel(project.compression))
      || !project.pages.some((page) => page.id === project.activePageId)) {
      throw new Error('This project file is not supported.');
    }
    const ids = new Set<string>();
    for (const page of project.pages) {
      if (!page || typeof page.id !== 'string' || ids.has(page.id)
        || !Number.isFinite(page.width) || !Number.isFinite(page.height) || page.width <= 0 || page.height <= 0
        || page.width > 14400 || page.height > 14400 || !Array.isArray(page.objects?.objects)
        || !(page.sourceIndex === null || (Number.isInteger(page.sourceIndex) && page.sourceIndex >= 0 && project.sourcePdf))) {
        throw new Error('This project contains an invalid page.');
      }
      ids.add(page.id);
      // Project assets must be embedded. Never load remote URLs from an imported project.
      const validateObject = (object: Record<string, unknown>) => {
        if (!object || typeof object !== 'object') throw new Error('This project contains an invalid item.');
        if (object.src && (typeof object.src !== 'string' || !/^data:image\/(png|jpeg|webp|gif|bmp);base64,/i.test(object.src))) {
          throw new Error('This project contains an unsupported image.');
        }
        if (Array.isArray(object.objects)) object.objects.forEach(validateObject);
        if (object.clipPath) validateObject(object.clipPath as Record<string, unknown>);
      };
      (page.objects.objects as Record<string, unknown>[]).forEach(validateObject);
    }
  }

  private async loadProject(project: Project) {
    this.validateProject(project);
    const bytes = project.sourcePdf ? base64ToBytes(project.sourcePdf) : null;
    const pages = JSON.parse(JSON.stringify(project.pages)) as ProjectPage[];
    const loaded = bytes ? await this.readPdf(bytes, pages) : null;
    let thumbnails: Record<string, string>;
    try {
      // Fully decode the imported objects before replacing the current workspace.
      thumbnails = await this.renderThumbnails(pages, loaded?.backgrounds ?? {});
    } catch (error) {
      await loaded?.pdf.loadingTask.destroy();
      throw error;
    }
    await this.pdf?.loadingTask.destroy();
    this.pdf = loaded?.pdf ?? null;
    this.original = bytes;
    this.sourceBase64 = project.sourcePdf;
    this.loading = true;
    try {
      this.emit({
        name: project.name, pages, activePageId: project.activePageId,
        compression: project.compression ?? 'original',
        backgrounds: loaded?.backgrounds ?? {}, thumbnails,
      });
      await this.loadActiveCanvas();
    } finally { this.loading = false; }
    this.resetHistory();
    this.syncSelection();
    this.emit({ saveStatus: 'saved' });
  }

  saveProject() {
    this.finishEditing();
    downloadFile(JSON.stringify(this.project()), 'application/json', `${this.safeName()}.paperdesk`);
    this.notify('Project saved. Reopen it to keep editing every item.');
  }
  private safeName() { return this.state.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 120) || 'Untitled document'; }

  async exportPdf() {
    if (this.loading || this.state.busy) return;
    this.finishEditing();
    this.saveActive();
    clearTimeout(this.compressionTimer);
    this.compressionController?.abort();
    const revision = this.exportRevision;
    const level = this.state.compression;
    this.emit({ busy: 'Preparing your PDF…' });
    try {
      const original = this.preparedPdf?.revision === revision ? this.preparedPdf.bytes : await this.buildPdf();
      this.preparedPdf = { revision, bytes: original };
      const bytes = await compressPdf(original, level, this.pagePoints, (done, total) => {
        this.emit({ busy: `Compressing images… ${done} / ${total}` });
      });
      if (this.state.compressionEstimates) this.emit({ compressionEstimates: { ...this.state.compressionEstimates, [level]: bytes.length } });
      downloadFile(bytes.slice().buffer, 'application/pdf', `${this.safeName()}.pdf`);
      const saved = compressionSaving(bytes.length, original.length);
      this.notify(level === 'original' ? 'Your PDF is ready.' : saved > 0
        ? `Your PDF is ready. ${formatFileSize(bytes.length)} · ${saved}% smaller.`
        : 'Your PDF is ready. This document is already compact; its size stayed the same.');
    } catch { this.notify('The PDF could not be exported. Save your project and try again.', true); }
    finally {
      this.emit({ busy: null, compressionEstimating: false });
      if (this.state.tool === 'compress' && !this.state.compressionEstimates) this.scheduleCompressionEstimate(0);
    }
  }

  private async buildPdf(signal?: AbortSignal): Promise<Uint8Array> {
      const pages = JSON.parse(JSON.stringify(this.state.pages)) as ProjectPage[];
      const title = this.state.name;
      const original = this.original;
      const output = await PDFDocument.create();
      const source = original ? await PDFDocument.load(original) : null;
      signal?.throwIfAborted();
      // An untouched PDF with Original selected can be downloaded byte for byte.
      if (original && source && pages.length === source.getPageCount()
        && pages.every((page, index) => page.sourceIndex === index && !(page.objects.objects as unknown[]).length)) return original;
      const surface = new StaticCanvas(undefined, { enableRetinaScaling: false });
      const embeddedImages = new Map<string, PDFImage>();
      const nativePng = async (object: FabricImage) => {
        if (object.hasCrop() || object.filters.length || object.resizeFilter) return null;
        const src = object.getSrc();
        if (!src.startsWith('data:image/png;base64,')) return null;
        // Some PNGs (e.g. animated images) need the browser-rendered fallback.
        const image = embeddedImages.get(src) ?? await output.embedPng(src).catch(() => null);
        if (!image || image.width !== object.width || image.height !== object.height) return null;
        embeddedImages.set(src, image);
        return image;
      };
      try {
        const copied = source ? await output.copyPages(source, pages.flatMap((page) => page.sourceIndex === null ? [] : [page.sourceIndex])) : [];
        const regionSources = await prepareRegionSources(pages, copied);
        let copiedIndex = 0;
        for (const model of pages) {
          signal?.throwIfAborted();
          const page = source && model.sourceIndex !== null
            ? output.addPage(copied[copiedIndex++])
            : output.addPage([model.width, model.height]);
          await surface.loadFromJSON(model.objects);
          surface.setDimensions({ width: model.width, height: model.height });
          if (!surface.getObjects().length) continue;
          const multiplier = Math.min(3, 8000 / Math.max(model.width, model.height));
          const { rotation, x, y, matrix: pageMatrix } = pageTransform(page, model);
          const batch = new Set<object>();
          const flushOverlay = async () => {
            if (!batch.size) return;
            // Browser rendering preserves Hebrew shaping and local fonts in ordinary additions.
            const overlay = await output.embedPng(surface.toDataURL({ format: 'png', multiplier, filter: (object) => batch.has(object) }));
            page.drawImage(overlay, { x, y, width: model.width, height: model.height, rotate: degrees(rotation) });
            batch.clear();
          };
          for (const object of surface.getObjects()) {
            if (!object.visible || object.excludeFromExport) continue;
            const plain = !object.stroke && !object.clipPath && !surface.clipPath && !object.shadow
              && !object.backgroundColor && object.globalCompositeOperation === 'source-over';
            const region = plain && object instanceof FabricImage && regionOperators(regionSources, page, pageMatrix, object);
            if (region) {
              await flushOverlay();
              page.pushOperators(...region);
              continue;
            }
            const image = plain && object instanceof FabricImage ? await nativePng(object) : null;
            if (image) {
              // Drawing the original PNG avoids resampling small copied marks into the page overlay.
              await flushOverlay();
              const [a, b, c, d, e, f] = util.multiplyTransformMatrices(pageMatrix, object.calcTransformMatrix());
              // Fabric's local Y axis points down. PDF image coordinates point up.
              page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, -c, -d, e, f));
              page.drawImage(image, {
                x: -image.width / 2, y: -image.height / 2, width: image.width, height: image.height,
                opacity: object.getObjectOpacity(),
              });
              page.pushOperators(popGraphicsState());
            } else if (plain && object instanceof Rect && object.deleteRegion && typeof object.fill === 'string' && !object.rx && !object.ry) {
              await flushOverlay();
              // Solid PDF fills have no raster alpha fringe or stroke. Interleave them with
              // image batches so items above and below each delete area keep their order.
              const matrix = util.multiplyTransformMatrices(pageMatrix, object.calcTransformMatrix());
              const [red, green, blue, alpha] = new Color(object.fill).getSource();
              page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
              page.drawRectangle({
                x: -object.width / 2, y: -object.height / 2, width: object.width, height: object.height,
                color: rgb(red / 255, green / 255, blue / 255), borderWidth: 0,
                opacity: object.getObjectOpacity() * alpha,
              });
              page.pushOperators(popGraphicsState());
            } else batch.add(object);
          }
          await flushOverlay();
        }
      } finally { await surface.dispose(); }
      signal?.throwIfAborted();
      output.setTitle(title);
      output.setCreator('Paperdesk');
      return output.save();
  }

  private updateThumbnail() {
    if (this.loading) return;
    const page = this.activePage;
    const zoom = this.state.zoom;
    const overlay = this.canvas.toDataURL({ format: 'png', multiplier: 140 / (page.width * zoom) });
    const base = this.state.backgrounds[page.id];
    void this.composeThumbnail(page, base, overlay).then((thumbnail) => {
      this.emit({ thumbnails: { ...this.state.thumbnails, [page.id]: thumbnail } });
    });
  }
  private async composeThumbnail(page: ProjectPage, base?: string, overlay?: string) {
    const canvas = document.createElement('canvas');
    canvas.width = 140;
    canvas.height = 140 * page.height / page.width;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const src of [base, overlay]) {
      if (!src) continue;
      const image = new Image();
      image.src = src;
      await image.decode();
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    return canvas.toDataURL('image/png');
  }
  private async renderThumbnails(pages: ProjectPage[], backgrounds: Record<string, string>) {
    const surface = new StaticCanvas(undefined, { enableRetinaScaling: false });
    const thumbnails: Record<string, string> = {};
    try {
      for (const page of pages) {
        await surface.loadFromJSON(page.objects);
        surface.setDimensions({ width: page.width, height: page.height });
        const overlay = surface.toDataURL({ format: 'png', multiplier: 140 / page.width });
        thumbnails[page.id] = await this.composeThumbnail(page, backgrounds[page.id], overlay);
      }
      return thumbnails;
    } finally { await surface.dispose(); }
  }

  async dispose() {
    this.finishEditing();
    clearTimeout(this.autosaveTimer);
    clearTimeout(this.compressionTimer);
    this.compressionController?.abort();
    if (this.state.saveStatus !== 'ready') {
      try { await saveLocal(this.project()); } catch { /* Explicit project saving remains available. */ }
    }
    this.disposed = true;
    this.listeners.clear();
    await this.canvas.dispose();
    await this.pdf?.loadingTask.destroy();
  }
}
