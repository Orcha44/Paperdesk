import { util, type FabricImage, type TMat2D } from 'fabric';
import {
  PDFArray, PDFDict, PDFName, PDFPageEmbedder, type PDFPage, type PDFRef,
  appendBezierCurve, clip, closePath, concatTransformationMatrix, drawObject, endPath,
  fill, lineTo, moveTo, popGraphicsState, pushGraphicsState, rectangle, setFillingGrayscaleColor,
} from 'pdf-lib';
import type { Bounds, EditorState } from './editor';
import type { ProjectPage } from './storage';

export type PdfRegion = Bounds & { pageId: string; shape: EditorState['copyShape']['id'] };
type Source = { ref: PDFRef; page: ProjectPage };

// The editor measures from the displayed top left. PDF content uses the unrotated crop box.
export function pageTransform(page: PDFPage, model: ProjectPage) {
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const crop = page.getCropBox();
  const origins: Record<number, [number, number]> = {
    0: [crop.x, crop.y], 90: [crop.x + crop.width, crop.y],
    180: [crop.x + crop.width, crop.y + crop.height], 270: [crop.x, crop.y + crop.height],
  };
  const [x, y] = origins[rotation] ?? origins[0];
  const radians = rotation * Math.PI / 180;
  const matrix = util.multiplyTransformMatrices(
    [Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians), x, y],
    [1, 0, 0, -1, 0, model.height],
  );
  return { rotation, x, y, matrix };
}

// Snapshot the original page before writing any edits. The form can share the original
// scan and fonts, but its resource dictionaries must never acquire a reference to itself.
async function sourceForm(page: PDFPage, model: ProjectPage) {
  const node = page.node.clone();
  const contents = node.Contents();
  if (!contents) return null;
  if (contents instanceof PDFArray) node.set(PDFName.Contents, contents.clone());
  const resources = node.Resources()?.clone() ?? node.context.obj({});
  for (const key of [PDFName.XObject, PDFName.ExtGState, PDFName.Font]) {
    const dict = resources.lookupMaybe(key, PDFDict);
    if (dict) resources.set(key, dict.clone());
  }
  node.set(PDFName.Resources, resources);
  const { x, y, width, height } = page.getCropBox();
  const embedder = await PDFPageEmbedder.for(node, {
    left: x, bottom: y, right: x + width, top: y + height,
  }, util.invertTransform(pageTransform(page, model).matrix));
  return embedder.embedIntoContext(node.context);
}

export async function prepareRegionSources(pages: ProjectPage[], copied: PDFPage[]) {
  const requested = new Set<string>();
  for (const page of pages) {
    for (const item of page.objects.objects as { pdfRegion?: PdfRegion }[]) {
      if (item.pdfRegion) requested.add(item.pdfRegion.pageId);
    }
  }
  const sources = new Map<string, Source>();
  // Only reference pages included in this export. A removed page must stay removed.
  let index = 0;
  for (const page of pages) {
    if (page.sourceIndex === null) continue;
    const original = copied[index++];
    if (!original || !requested.has(page.id)) continue;
    // Unsupported PDF streams can still be exported using the saved preview.
    const ref = await sourceForm(original, page).catch(() => null);
    if (ref) sources.set(page.id, { ref, page });
  }
  return sources;
}

function unitOutline(shape: PdfRegion['shape']) {
  switch (shape) {
    case 'rectangle': return [rectangle(0, 0, 1, 1)];
    case 'diamond': return [moveTo(.5, 0), lineTo(1, .5), lineTo(.5, 1), lineTo(0, .5), closePath()];
    case 'triangle': return [moveTo(.5, 0), lineTo(1, 1), lineTo(0, 1), closePath()];
    case 'circle': {
      const k = 2 * (Math.SQRT2 - 1) / 3;
      return [
        moveTo(.5, 0), appendBezierCurve(.5 + k, 0, 1, .5 - k, 1, .5),
        appendBezierCurve(1, .5 + k, .5 + k, 1, .5, 1), appendBezierCurve(.5 - k, 1, 0, .5 + k, 0, .5),
        appendBezierCurve(0, .5 - k, .5 - k, 0, .5, 0), closePath(),
      ];
    }
  }
}

export function regionOperators(sources: Map<string, Source>, page: PDFPage, pageMatrix: TMat2D, object: FabricImage) {
  const region = object.pdfRegion;
  if (!region || object.getObjectOpacity() !== 1 || object.hasCrop() || object.filters.length || object.resizeFilter) return null;
  const source = sources.get(region.pageId);
  const { left, top, width, height, shape } = region;
  if (!source || ![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0 || width < 1 || height < 1
    || left + width > source.page.width + .001 || top + height > source.page.height + .001) return null;
  const outline = unitOutline(shape);
  if (!outline) return null;
  const matrix = util.multiplyTransformMatrices(pageMatrix, object.calcTransformMatrix());
  const placement = util.multiplyTransformMatrices(matrix, [object.width, 0, 0, object.height, -object.width / 2, -object.height / 2]);
  const name = page.node.newXObject('Source', source.ref);
  return [
    pushGraphicsState(), concatTransformationMatrix(...placement), ...outline, clip(), endPath(),
    // Blank parts of a copied area cover items below it just like the white page preview.
    pushGraphicsState(), setFillingGrayscaleColor(1), rectangle(0, 0, 1, 1), fill(), popGraphicsState(),
    concatTransformationMatrix(1 / width, 0, 0, 1 / height, -left / width, -top / height),
    drawObject(name), popGraphicsState(),
  ];
}
