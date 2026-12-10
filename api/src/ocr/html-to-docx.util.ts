import * as cheerio from 'cheerio';
import { isTag, isText, type Element } from 'domhandler';
import {
  Paragraph,
  TextRun,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  WidthType,
  VerticalMergeType,
  UnderlineType,
  AlignmentType,
  BorderStyle,
  TableLayoutType,
  PageBreak,
} from 'docx';

// Doc thuoc tinh align="center|right|left" (Gemini duoc yeu cau ghi truc
// tiep attribute nay, xem OCR_PROMPT) - fallback doc ca "style=text-align:
// ..." phong khi model tra ve dang CSS inline thay vi attribute don gian.
function readAlignment(
  $: CheerioAny,
  el: Element,
): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  const alignAttr = ($(el).attr('align') || '').toLowerCase();
  const styleAttr = ($(el).attr('style') || '').toLowerCase();
  const styleMatch = /text-align\s*:\s*(center|right|left|justify)/.exec(
    styleAttr,
  );
  const value = alignAttr || styleMatch?.[1] || '';

  switch (value) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    default:
      return undefined;
  }
}

// docx dung don vi "half-point" cho TextRun.size (vd co 12pt -> size: 24).
// Anh xa 4 muc RỜI RẠC ("xl"/"lg"/"md"/"sm") thay vi bat AI uoc luong so pt
// chinh xac - AI Vision doc so pt tu 1 buc anh scan gan nhu khong the chinh
// xac (khong co thuoc do), nhung SO SANH tuong doi "to hon/nho hon thanh
// phan xung quanh" thi kha tin cay. "md" (than bai) khong set gi - de docx
// dung mac dinh cua template, tranh ghi de khong can thiet.
const FONT_SIZE_HALF_POINTS: Record<string, number> = {
  xl: 32, // ~16pt - tieu de lon (vd "THÔNG TƯ", "QUYẾT ĐỊNH")
  lg: 28, // ~14pt - tieu de phu/de muc
  '12': 24, // Quoc hieu, V/v, "Noi nhan"
  '11': 22, // danh sach noi nhan
  sm: 20, // ~10pt - chu thich/ghi chu nho
};

function readFontSize($: CheerioAny, el: Element): number | undefined {
  const size = ($(el).attr('data-size') || '').toLowerCase();
  return FONT_SIZE_HALF_POINTS[size];
}

// Thut le dau dong - docx dung don vi TWIP (1/20 point), 720 TWIP = 0.5 inch
// = muc thut le chuan cua Word ("First Line Indent" mac dinh).
const FIRST_LINE_INDENT_TWIPS = 720;

function readIndent(
  $: CheerioAny,
  el: Element,
): { firstLine: number } | undefined {
  return $(el).attr('data-indent') === 'true'
    ? { firstLine: FIRST_LINE_INDENT_TWIPS }
    : undefined;
}

// Cach doan / gian dong (twip) - ghi TRUC TIEP len tung doan vi kieu "Normal"
// cua phan scan bi thay khi ghep voi file pdf2docx. Mac dinh: dong don, khong cach.
function readSpacing(
  $: CheerioAny,
  el: Element,
): { before: number; after: number; line: number } {
  const num = (name: string, fallback: number) => {
    const v = Number($(el).attr(name));
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    before: num('data-before', 0),
    after: num('data-after', 0),
    line: num('data-line', 240),
  };
}

type DocxBlock = Paragraph | Table;

const HEADING_TAG_TO_LEVEL: Record<
  string,
  (typeof HeadingLevel)[keyof typeof HeadingLevel]
> = {
  h1: HeadingLevel.HEADING_1,
  h2: HeadingLevel.HEADING_2,
  h3: HeadingLevel.HEADING_3,
};

type CheerioAny = ReturnType<typeof cheerio.load>;

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  underline?: { type: (typeof UnderlineType)[keyof typeof UnderlineType] };
  size?: number;
  font?: string;
  color?: string;
}

// Gan font/co chu TRUC TIEP len tung run (2026-12-10): phan trang scan duoc
// ghep vao file Word cua pdf2docx (docxcompose) - kieu chu "Normal"/"Heading"
// cua file ghep bi thay bang kieu cua file dau (Calibri, tieu de mau xanh),
// chi dinh dang truc tiep tren run moi giu nguyen.
const BASE_RUN: RunStyle = {
  font: 'Times New Roman',
  size: 26,
  color: '000000',
};
const HEADING_SIZE: Record<string, number> = { h1: 28, h2: 26, h3: 26 };

// Doc de quy 1 the (vd <p>, <td>) thanh cac TextRun, giu dinh dang
// b/i/u/br - cheerio cho phep duyet cay DOM lồng nhau (vd "<b>vua <i>dam
// va nghieng</i></b>") ma khong can tu viet regex tach tag thu cong (de vo
// voi HTML long nhau).
function extractRuns(
  $: CheerioAny,
  el: Element,
  style: RunStyle = BASE_RUN,
): TextRun[] {
  const runs: TextRun[] = [];
  $(el)
    .contents()
    .each((_, node) => {
      if (isText(node)) {
        const text = $(node).text();
        if (text) runs.push(new TextRun({ text, ...style }));
        return;
      }
      if (!isTag(node)) return;
      const tag = node.tagName?.toLowerCase();
      if (tag === 'br') {
        runs.push(new TextRun({ text: '', break: 1 }));
        return;
      }
      const nextStyle: RunStyle = { ...style };
      if (tag === 'b' || tag === 'strong') nextStyle.bold = true;
      if (tag === 'i' || tag === 'em') nextStyle.italics = true;
      if (tag === 'u') nextStyle.underline = { type: UnderlineType.SINGLE };
      runs.push(...extractRuns($, node, nextStyle));
    });
  return runs;
}

// 1 o "that" (co noi dung, la goc cua 1 nhom gop neu co colspan/rowspan).
interface RealCellSlot {
  kind: 'real';
  colSpan: number;
  rowSpan: number;
  el: Element;
}
// 1 o "bi gop theo chieu doc" - phai la 1 <w:tc> RIENG voi vMerge="continue"
// trong OOXML (docx KHONG tu sinh cai nay khi chi set rowSpan tren o goc -
// da kiem tra truc tiep type definition cua thu vien "docx", field rowSpan
// chi ghi so vao o goc, cac hang duoi van can co the <w:tc> rieng).
interface ContinueCellSlot {
  kind: 'continue';
  colSpan: number;
}
// Vi tri bi 1 o gop NGANG che (khong sinh <w:tc> nao - o goc/o continue da
// mang columnSpan). Truoc 2026-12-10 vi tri nay bi danh dau 'continue' ->
// moi o colspan sinh them 1 o thua cuoi hang.
interface CoveredCellSlot {
  kind: 'covered';
}
type CellSlot = RealCellSlot | ContinueCellSlot | CoveredCellSlot;

// Dung ma tran [row][col] -> CellSlot de xac dinh CHINH XAC moi <tr> HTML
// (co the co it <td> hon so cot thuc te neu hang tren co o rowspan de
// xuong) tuong ung voi bao nhieu TableCell docx that su can render, va o
// nao la "continue" cua 1 rowspan tu hang tren.
function buildCellGrid($: CheerioAny, tableEl: Element): CellSlot[][] {
  // Chi lay hang/o cua CHINH bang nay (khong lan sang bang long ben trong o).
  const trEls = $(tableEl)
    .find('tr')
    .toArray()
    .filter((tr) => $(tr).closest('table')[0] === tableEl);
  const grid: CellSlot[][] = trEls.map(() => []);

  trEls.forEach((tr, rowIndex) => {
    let colCursor = 0;
    const tdEls = $(tr).children('td, th').toArray();

    for (const td of tdEls) {
      while (grid[rowIndex][colCursor]) colCursor++;

      const colSpan = Math.max(1, parseInt($(td).attr('colspan') || '1', 10));
      // rowspan vuot qua so hang that cua bang (model dem sai) -> cat bot.
      const rowSpan = Math.min(
        trEls.length - rowIndex,
        Math.max(1, parseInt($(td).attr('rowspan') || '1', 10)),
      );

      grid[rowIndex][colCursor] = { kind: 'real', colSpan, rowSpan, el: td };

      for (let r = rowIndex; r < rowIndex + rowSpan; r++) {
        for (let c = colCursor; c < colCursor + colSpan; c++) {
          if (r === rowIndex && c === colCursor) continue; // o goc, da gan o tren
          grid[r][c] =
            c === colCursor
              ? { kind: 'continue', colSpan }
              : { kind: 'covered' };
        }
      }
      colCursor += colSpan;
    }
  });

  return grid;
}

// Be rong vung soan thao (twip) - phai khop PAGE_SETUP trong ocr.processor.ts
// (A4 rong 11906, le trai 30mm = 1701, le phai 15mm = 851).
export const CONTENT_WIDTH_TWIPS = 11906 - 1701 - 851;

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
};

// data-widths="40,60" (% cac cot) -> twip; sai/thieu thi chia deu.
function columnWidths(
  $: CheerioAny,
  tableEl: Element,
  columnCount: number,
): number[] {
  const parts = ($(tableEl).attr('data-widths') || '')
    .split(',')
    .map((p) => Number(p.trim()));
  const valid =
    parts.length === columnCount &&
    parts.every((n) => Number.isFinite(n) && n > 0);
  const weights: number[] = valid
    ? parts
    : Array.from({ length: columnCount }, () => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => Math.round((w / total) * CONTENT_WIDTH_TWIPS));
}

// Noi dung 1 o: neu co the khoi (p/h/table) thi dung tung khoi rieng,
// khong thi gop runs 1 doan.
function buildCellChildren($: CheerioAny, td: Element): DocxBlock[] {
  const isTh = $(td).is('th');
  const hasBlocks =
    $(td).children('p, div, h1, h2, h3, img, table, ul, ol').length > 0;
  if (hasBlocks) {
    const blocks = convertChildren($, td, readAlignment($, td));
    if (blocks.length > 0) return blocks;
  }
  return [
    new Paragraph({
      alignment: readAlignment($, td),
      spacing: { before: 40, after: 40, line: 240 },
      children: extractRuns(
        $,
        td,
        isTh ? { ...BASE_RUN, bold: true } : BASE_RUN,
      ),
    }),
  ];
}

function buildTableFromHtml($: CheerioAny, tableEl: Element): Table {
  const grid = buildCellGrid($, tableEl);
  const borderless = $(tableEl).attr('data-layout') === 'borderless';
  const columnCount = Math.max(1, ...grid.map((r) => r.length));
  const widths = columnWidths($, tableEl, columnCount);

  const rows: TableRow[] = [];
  for (const rowSlots of grid) {
    const cells: TableCell[] = [];

    for (let col = 0; col < rowSlots.length; col++) {
      const slot = rowSlots[col];
      if (!slot || slot.kind === 'covered') continue;

      if (slot.kind === 'continue') {
        // O "tiep tuc gop doc" - PHAI la 1 TableCell rieng de OOXML co dung
        // so <w:tc> khop voi so cot.
        cells.push(
          new TableCell({
            verticalMerge: VerticalMergeType.CONTINUE,
            columnSpan: slot.colSpan > 1 ? slot.colSpan : undefined,
            width: {
              size: widths
                .slice(col, col + slot.colSpan)
                .reduce((a, b) => a + b, 0),
              type: WidthType.DXA,
            },
            children: [new Paragraph({ text: '' })],
          }),
        );
        continue;
      }

      const spanWidth = widths
        .slice(col, col + slot.colSpan)
        .reduce((a, b) => a + b, 0);
      cells.push(
        new TableCell({
          columnSpan: slot.colSpan > 1 ? slot.colSpan : undefined,
          verticalMerge:
            slot.rowSpan > 1 ? VerticalMergeType.RESTART : undefined,
          width: { size: spanWidth, type: WidthType.DXA },
          children: buildCellChildren($, slot.el),
        }),
      );
    }

    rows.push(new TableRow({ children: cells }));
  }

  return new Table({
    width: { size: CONTENT_WIDTH_TWIPS, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: borderless ? NO_BORDERS : undefined,
    rows,
  });
}

/**
 * Parser HTML sang cac khoi docx (Paragraph/Table) - chi ho tro tap the
 * h1-h3, p, table/tr/td (colspan/rowspan), b/i/u/br, ul/ol - KHONG phai parser HTML day
 * du, nhung dung cheerio (thay vi regex tu viet) de duyet cay DOM dung dan
 * voi cau truc long nhau/khong deu (2026-09-23, theo phan hoi "OCR PDF
 * sang Word (AI)... vẫn chưa giống hoàn toàn bản gốc" - thay
 * markdown-to-docx.util.ts cu vi Markdown table khong bieu dien duoc merge
 * cell; sau do bo sung co chu/thut le/hinh anh that theo cung phan hoi).
 * 2026-12-10: nguon HTML gio la Markdown cua AI noi bo (markdown-to-html.util.ts);
 * bo phan cat anh theo toa do AI doan (data-bbox) - the <img> bi bo qua.
 */
export function htmlToDocxBlocks(html: string): DocxBlock[] {
  const $ = cheerio.load(`<div id="root">${html}</div>`);
  return convertChildren($, $('#root')[0]);
}

// Chuyen cac the con TRUC TIEP cua 1 the (goc trang, hoac 1 o bang) thanh
// khoi docx. inheritedAlign: can le cua o chua (the con khong ghi align thi theo o).
function convertChildren(
  $: CheerioAny,
  parent: Element,
  inheritedAlign?: (typeof AlignmentType)[keyof typeof AlignmentType],
): DocxBlock[] {
  const blocks: DocxBlock[] = [];

  for (const el of $(parent).children().toArray()) {
    const tag = el.tagName?.toLowerCase();
    const alignment = readAlignment($, el) ?? inheritedAlign;

    if (tag === 'img') continue;
    if (tag === 'table') {
      blocks.push(buildTableFromHtml($, el));
      continue;
    }
    if (tag in HEADING_TAG_TO_LEVEL) {
      const fontSize = readFontSize($, el);
      blocks.push(
        new Paragraph({
          heading: HEADING_TAG_TO_LEVEL[tag],
          alignment,
          children: extractRuns($, el, {
            ...BASE_RUN,
            bold: true,
            size: fontSize ?? HEADING_SIZE[tag],
          }),
        }),
      );
      continue;
    }
    if (tag === 'p' && $(el).attr('data-page-break') === 'true') {
      blocks.push(new Paragraph({ children: [new PageBreak()] }));
      continue;
    }
    if (tag === 'p' && $(el).attr('data-blank') === 'true') {
      blocks.push(
        new Paragraph({
          spacing: readSpacing($, el),
          children: [new TextRun({ text: '', ...BASE_RUN })],
        }),
      );
      continue;
    }
    if (tag === 'p' || tag === 'div') {
      // <p>/<div> boc bang ben trong -> tach bang ra thanh khoi rieng.
      if ($(el).children('table').length > 0) {
        const rest = $(el).clone();
        rest.children('table, img').remove();
        if (rest.text().trim()) {
          blocks.push(
            new Paragraph({ alignment, children: extractRuns($, rest[0]) }),
          );
        }
        $(el)
          .children('table')
          .each((_, t) => {
            blocks.push(buildTableFromHtml($, t));
          });
        continue;
      }
      const fontSize = readFontSize($, el);
      const runs = extractRuns(
        $,
        el,
        fontSize ? { ...BASE_RUN, size: fontSize } : BASE_RUN,
      );
      if (runs.length > 0) {
        blocks.push(
          new Paragraph({
            alignment,
            indent: readIndent($, el),
            spacing: readSpacing($, el),
            children: runs,
          }),
        );
      }
      continue;
    }
    if (tag === 'ul' || tag === 'ol') {
      $(el)
        .children('li')
        .each((i, li) => {
          const prefix = tag === 'ol' ? `${i + 1}. ` : '- ';
          blocks.push(
            new Paragraph({
              alignment,
              children: [
                new TextRun({ text: prefix, ...BASE_RUN }),
                ...extractRuns($, li),
              ],
            }),
          );
        });
      continue;
    }
    // The la khac - fallback lay text thuan thay vi bo qua noi dung.
    const text = $(el).text().trim();
    if (text) {
      blocks.push(
        new Paragraph({
          alignment,
          children: [new TextRun({ text, ...BASE_RUN })],
        }),
      );
    }
  }

  return blocks;
}
