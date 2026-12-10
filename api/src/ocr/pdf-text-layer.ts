// Phan loai tung trang PDF: PDF SO (co lop chu dung duoc -> pdf2docx dung Word
// truc tiep, khong can AI) hay SCAN (-> AI noi bo doc). Xem ocr.processor.ts.
//
// KHONG tin lop chu khi:
// - Chu ve o che do an (text rendering mode 3) - do la lop OCR may scan tu
//   chen vao anh scan, chat luong tieng Viet thuong kem -> coi nhu trang scan.
// - Chu dung font TCVN3/VNI cu - trich ra thanh ky tu rac ("§iÒu", "Ñieàu").
// - Qua it chu (trang chu yeu la hinh).
// - Anh phu gan kin trang ma chu it (2026-12-10): ban scan co chen them chu
//   that (o "So / Ngay ban hanh", dau van thu, thong tin chu ky so...) du 40
//   chu nen truoc day bi coi la PDF so -> pdf2docx giu nguyen anh scan.

const MIN_LETTERS = 40;
// Ky tu Latin-1 hop le trong tieng Viet Unicode; ky tu Latin-1 KHAC xuat hien
// day dac = dau hieu font TCVN3/VNI (vd "§", "µ", "¸", "Ñ", "ø").
const VIET_LATIN1 = new Set('àáâãèéêìíòóôõùúýÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝ'.split(''));
const INVISIBLE_TEXT_MODE = 3;
// Anh phu >= 60% trang + it hon 1500 chu cai = trang scan. Trang PDF so co
// nen anh (giay tieu de) thuong day chu; neu ngan thi AI van doc dung.
const SCAN_IMAGE_COVERAGE = 0.6;
const SCAN_MAX_LETTERS = 1500;

type Matrix = [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  n[0] * m[0] + n[1] * m[2],
  n[0] * m[1] + n[1] * m[3],
  n[2] * m[0] + n[3] * m[2],
  n[2] * m[1] + n[3] * m[3],
  n[4] * m[0] + n[5] * m[2] + m[4],
  n[4] * m[1] + n[5] * m[3] + m[5],
];

export interface PageTextLayer {
  /** Chu dung duoc, hoac undefined neu trang phai OCR tu anh. */
  text?: string;
  reason:
    | 'ok'
    | 'too-little'
    | 'invisible-ocr-layer'
    | 'legacy-font'
    | 'scanned-image'
    | 'error';
}

function isTextTrustworthy(text: string): PageTextLayer['reason'] {
  const chars = [...text.replace(/\s+/g, '')];
  const letters = chars.filter((c) => /\p{L}/u.test(c)).length;
  if (letters < MIN_LETTERS) return 'too-little';

  let suspicious = 0;
  for (const c of chars) {
    const code = c.codePointAt(0)!;
    if (code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff)) suspicious++;
    else if (code >= 0xa0 && code <= 0xff && !VIET_LATIN1.has(c)) suspicious++;
  }
  return suspicious / chars.length > 0.02 ? 'legacy-font' : 'ok';
}

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

/**
 * Tra ve lop chu cho TUNG trang (cung thu tu trang voi pdf-to-img). Loi bat
 * ky (file hong, ma hoa...) -> coi moi trang la scan, khong lam hong job.
 */
export async function extractPdfTextLayers(
  pdfBytes: Uint8Array,
): Promise<PageTextLayer[]> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      // Ban sao: pdfjs CHUYEN HAN (transfer) bo nho mang truyen vao sang worker -
      // mang goc cua nguoi goi se rong (pdf-lib cat trang sau do bao loi).
      data: pdfBytes.slice(),
      useSystemFonts: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;

    const result: PageTextLayer[] = [];
    try {
      for (let n = 1; n <= doc.numPages; n++) {
        result.push(await extractPage(pdfjs, doc, n));
      }
    } finally {
      await loadingTask.destroy();
    }
    return result;
  } catch {
    return [];
  }
}

async function extractPage(
  pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs'),
  doc: Awaited<
    ReturnType<
      typeof import('pdfjs-dist/legacy/build/pdf.mjs').getDocument
    >['promise']
  >,
  pageNumber: number,
): Promise<PageTextLayer> {
  try {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = (content.items as TextItemLike[])
      .map((it) => (it.str ?? '') + (it.hasEOL ? '\n' : ''))
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const reason = isTextTrustworthy(text);
    if (reason !== 'ok') return { reason };

    // Chu an (render mode 3) = lop OCR cua may scan -> khong tin.
    const ops = await page.getOperatorList();
    const OPS = pdfjs.OPS;
    const imageOps = new Set<number>([
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageMaskXObject,
      OPS.paintImageXObjectRepeat,
    ]);
    // Dien tich lon nhat 1 anh chiem (anh la hinh vuong don vi bien doi theo CTM).
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    let maxImageArea = 0;
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i] as unknown[] | undefined;
      if (
        fn === OPS.setTextRenderingMode &&
        args?.[0] === INVISIBLE_TEXT_MODE
      ) {
        return { reason: 'invisible-ocr-layer' };
      }
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform && args?.length === 6) {
        ctm = multiply(ctm, args as Matrix);
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        const m = args?.[0];
        if (Array.isArray(m) && m.length === 6)
          ctm = multiply(ctm, m as Matrix);
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = stack.pop() ?? ctm;
      } else if (imageOps.has(fn)) {
        maxImageArea = Math.max(
          maxImageArea,
          Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]),
        );
      }
    }
    const [x0, y0, x1, y1] = page.view;
    const pageArea = Math.abs((x1 - x0) * (y1 - y0)) || 1;
    const letters = [...text].filter((c) => /\p{L}/u.test(c)).length;
    if (
      maxImageArea / pageArea >= SCAN_IMAGE_COVERAGE &&
      letters < SCAN_MAX_LETTERS
    ) {
      return { reason: 'scanned-image' };
    }
    return { text, reason: 'ok' };
  } catch {
    return { reason: 'error' };
  }
}
