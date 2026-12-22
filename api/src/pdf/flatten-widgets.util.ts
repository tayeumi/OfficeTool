import {
  concatTransformationMatrix,
  drawObject,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFPage,
  PDFRef,
  PDFStream,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';

// Annotation flags (PDF 32000-1 bang 165).
const FLAG_HIDDEN = 1 << 1;
const FLAG_NO_VIEW = 1 << 5;

type Box = [number, number, number, number];

function numbersOf(value: unknown): number[] | undefined {
  if (!(value instanceof PDFArray)) return undefined;
  const out = value
    .asArray()
    .map((item) => (item instanceof PDFNumber ? item.asNumber() : NaN));
  return out.every(Number.isFinite) ? out : undefined;
}

function normalizeBox([x0, y0, x1, y1]: number[]): Box {
  return [
    Math.min(x0, x1),
    Math.min(y0, y1),
    Math.max(x0, x1),
    Math.max(y0, y1),
  ];
}

// Appearance "normal" cua widget: stream truc tiep, hoac dict trang thai
// (checkbox, ...) -> lay theo /AS.
function normalAppearance(
  doc: PDFDocument,
  widget: PDFDict,
): PDFRef | PDFStream | undefined {
  const ap = widget.lookup(PDFName.of('AP'));
  if (!(ap instanceof PDFDict)) return undefined;
  const normal = ap.get(PDFName.of('N'));
  const resolved = normal ? doc.context.lookup(normal) : undefined;
  if (resolved instanceof PDFStream) {
    return normal instanceof PDFRef ? normal : resolved;
  }
  if (resolved instanceof PDFDict) {
    const state = widget.get(PDFName.of('AS'));
    if (!(state instanceof PDFName)) return undefined;
    const entry = resolved.get(state);
    const entryResolved = entry ? doc.context.lookup(entry) : undefined;
    if (entryResolved instanceof PDFStream) {
      return entry instanceof PDFRef ? entry : entryResolved;
    }
  }
  return undefined;
}

// Ve appearance cua 1 widget vao noi dung trang - thuat toan PDF 32000-1
// 12.5.5: bien BBox cua form theo /Matrix, roi co gian + dich bounding box do
// cho khop /Rect. Lenh Do tu ap /Matrix cua form nen chi can cm = phep khop.
function drawAppearance(
  doc: PDFDocument,
  page: PDFPage,
  widget: PDFDict,
  appearance: PDFRef | PDFStream,
): boolean {
  const rectNums = numbersOf(widget.lookup(PDFName.of('Rect')));
  if (!rectNums || rectNums.length < 4) return false;
  const [rx0, ry0, rx1, ry1] = normalizeBox(rectNums);
  if (rx1 - rx0 <= 0 || ry1 - ry0 <= 0) return false;

  const stream =
    appearance instanceof PDFRef
      ? doc.context.lookup(appearance, PDFStream)
      : appearance;
  const bboxNums = numbersOf(stream.dict.lookup(PDFName.of('BBox')));
  if (!bboxNums || bboxNums.length < 4) return false;
  const [a, b, c, d, e, f] = numbersOf(
    stream.dict.lookup(PDFName.of('Matrix')),
  ) ?? [1, 0, 0, 1, 0, 0];

  const corners = [
    [bboxNums[0], bboxNums[1]],
    [bboxNums[2], bboxNums[1]],
    [bboxNums[0], bboxNums[3]],
    [bboxNums[2], bboxNums[3]],
  ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const [bx0, by0, bx1, by1] = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ];
  if (bx1 - bx0 <= 0 || by1 - by0 <= 0) return false;

  const sx = (rx1 - rx0) / (bx1 - bx0);
  const sy = (ry1 - ry0) / (by1 - by0);
  const ref =
    appearance instanceof PDFRef ? appearance : doc.context.register(stream);
  const name = page.node.newXObject('FlatWidget', ref);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(sx, 0, 0, sy, rx0 - bx0 * sx, ry0 - by0 * sy),
    drawObject(name),
    popGraphicsState(),
  );
  return true;
}

// Trang chep sang file moi bang copyPages() mang theo cac widget (o chu ky so,
// o nhap lieu) nhung KHONG mang theo /AcroForm cua file goc - widget thanh mo
// coi. Acrobat/pdf.js van ve hinh cua no, con Chrome/Edge (PDFium), Foxit, ...
// bo qua -> hinh chu ky/con dau bien mat sau khi ghep/tach. Ve hinh cua tung
// widget thang vao noi dung trang roi bo widget di: chu ky so da mat hieu luc
// khi file bi ghep/tach, nhung hinh ky van hien day du o moi chuong trinh.
// Chi dung cho file tao bang PDFDocument.create() + copyPages (khong co
// AcroForm); annotation khac (link, ghi chu, ...) giu nguyen.
export function flattenOrphanWidgets(doc: PDFDocument): number {
  let flattened = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const kept: PDFObject[] = [];
    for (const item of annots.asArray()) {
      const annot = doc.context.lookup(item);
      const isWidget =
        annot instanceof PDFDict &&
        annot.get(PDFName.of('Subtype')) === PDFName.of('Widget');
      if (!isWidget) {
        kept.push(item);
        continue;
      }
      const flagsObj = annot.lookup(PDFName.of('F'));
      const flags = flagsObj instanceof PDFNumber ? flagsObj.asNumber() : 0;
      const visible = !(flags & FLAG_HIDDEN) && !(flags & FLAG_NO_VIEW);
      const appearance = visible ? normalAppearance(doc, annot) : undefined;
      if (appearance && drawAppearance(doc, page, annot, appearance)) {
        flattened += 1;
      }
      // Widget an / khong co hinh / Rect rong (o chu ky vo hinh): bo luon.
    }
    if (kept.length === annots.size()) continue;
    if (kept.length) {
      page.node.set(PDFName.of('Annots'), doc.context.obj(kept));
    } else {
      page.node.delete(PDFName.of('Annots'));
    }
  }
  return flattened;
}
