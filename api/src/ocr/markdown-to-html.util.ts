// Markdown cua AI noi bo (act-document-converter, kieu docling) cho trang scan
// -> HTML ma html-to-docx.util.ts hieu.
//
// AI chi tra ve CHU (khong co vi tri / can le), nen buoc nay dung lai bo cuc
// van ban hanh chinh theo ND 30/2020 bang quy tac nhan dien (2026-12-10, sau
// khi doi chieu ban scan that: ban dau ra chi xep chu thanh dong, mat het bo cuc):
// - Phan dau: ten co quan / So / V/v ben trai, Quoc hieu / Tieu ngu / dia danh
//   ngay thang ben phai (bang 2 cot khong vien); ten loai van ban can giua.
// - Than bai: can deu 2 ben, thut dau dong, cach doan 6pt.
// - Cuoi: "Noi nhan" ben trai, chuc danh + ten nguoi ky ben phai.
// - Bo chu thua: o "So / Ngay ban hanh" trong ma he thong dong tren moi trang,
//   cau canh bao bao mat cua AMS, noi dung dau "CONG VAN DEN", so trang "1/3".
// Khong nhan ra cau truc (vd khong co Quoc hieu) thi van ra van ban sach,
// chi khong dung bang dau / cuoi.

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/__(.+?)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, '$1<i>$2</i>');
}

// Bo dau ** __ de so khop quy tac tren chu thuan.
const plain = (s: string) => s.replace(/\*\*|__/g, '').trim();

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isTableSeparator = (line: string) =>
  /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(line);

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}

// Bang Markdown khong co o gop - bo chuyen doi lap lai noi dung o gop ngang
// sang cac o ke ben; gop lai thanh colspan. Hang chi co o dau (vd "A. PHAI THU")
// con lai trong -> gop het hang.
function tableHtml(lines: string[]): string {
  const rows = lines.filter((l) => !isTableSeparator(l)).map(splitRow);
  const hasHeader = lines.length > 1 && isTableSeparator(lines[1]);
  const body = rows
    .map((cells, r) => {
      const tag = hasHeader && r === 0 ? 'th' : 'td';
      if (
        cells.length > 2 &&
        cells[0] !== '' &&
        cells.slice(1).every((c) => c === '')
      ) {
        return `<tr><${tag} colspan="${cells.length}"><b>${inline(cells[0])}</b></${tag}></tr>`;
      }
      const out: string[] = [];
      for (let c = 0; c < cells.length; c++) {
        let span = 1;
        // Chi gop o CHU (vd tieu de gop ngang) - o so "0 | 0" giong nhau la that.
        while (
          /\p{L}{2,}/u.test(cells[c]) &&
          c + span < cells.length &&
          cells[c + span] === cells[c]
        ) {
          span++;
        }
        const attr = span > 1 ? ` colspan="${span}"` : '';
        out.push(`<${tag}${attr}>${inline(cells[c])}</${tag}>`);
        c += span - 1;
      }
      return `<tr>${out.join('')}</tr>`;
    })
    .join('');
  // Do rong cot theo do dai noi dung (cot "Noi dung" rong, cot so / STT hep)
  // thay vi chia deu.
  const cols = Math.max(...rows.map((r) => r.length));
  // Do rong (twip): moi cot it nhat du cho tu dai nhat (so tien, ngay - khong
  // ngat giua tu), phan con lai chia cho cot nhieu chu. ~140 twip / ky tu 13pt.
  const CHAR = 140;
  const PAD = 240;
  const TOTAL = 9354; // = CONTENT_WIDTH_TWIPS (html-to-docx.util.ts)
  const full = rows.filter((r) => r.length === cols);
  const stats = Array.from({ length: cols }, (_, c) => {
    const texts = full.map((r) => plain(r[c] ?? ''));
    const word = Math.max(
      2,
      ...texts.flatMap((t) => t.split(/\s+/).map((w) => w.length)),
    );
    const longest = Math.max(word, ...texts.map((t) => t.length));
    const min = word * CHAR + PAD;
    return { min, want: Math.max(min, Math.min(longest, 60) * CHAR + PAD) };
  });
  const minSum = stats.reduce((a, s) => a + s.min, 0);
  const extra = stats.reduce((a, s) => a + (s.want - s.min), 0);
  const free = Math.max(0, TOTAL - minSum);
  const weights = stats.map((s) =>
    Math.round(
      s.min + (extra > 0 ? ((s.want - s.min) / extra) * free : free / cols),
    ),
  );
  return `<table data-widths="${weights.join(',')}">${body}</table>`;
}

// ---------------------------------------------------------------------------
// 1. Tach Markdown thanh cac khoi

type Item =
  | { kind: 'para'; lines: string[]; heading: boolean }
  | { kind: 'bullet'; mark: string; text: string }
  | { kind: 'table'; html: string }
  | { kind: 'row'; cells: string[] } // "A | B | C" khong co | dau dong (khoi chu ky nhieu ben)
  | { kind: 'break' };

function parseItems(markdown: string): Item[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const items: Item[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) items.push({ kind: 'para', lines: para, heading: false });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      flush();
      continue;
    }
    if (/^<!--.*-->$/.test(t)) continue;

    if (/^<table[\s>]/i.test(t)) {
      flush();
      const block: string[] = [];
      while (i < lines.length) {
        block.push(lines[i]);
        if (/<\/table>/i.test(lines[i])) break;
        i++;
      }
      items.push({ kind: 'table', html: block.join('\n') });
      continue;
    }
    if (isTableRow(line)) {
      flush();
      const block: string[] = [];
      while (i < lines.length && isTableRow(lines[i])) block.push(lines[i++]);
      i--;
      items.push({ kind: 'table', html: tableHtml(block) });
      continue;
    }
    // "---" dung rieng 1 dong = ngat trang; dai hon (duoi Tieu ngu) thi bo.
    if (/^-{3,}$/.test(t) || /^[_=]{3,}$/.test(t)) {
      flush();
      if (t === '---') items.push({ kind: 'break' });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(t);
    if (heading) {
      flush();
      items.push({ kind: 'para', lines: [heading[2]], heading: true });
      continue;
    }
    const bullet = /^([-*+•])\s+(.*)$/.exec(t);
    if (bullet) {
      flush();
      const mark = bullet[1] === '+' ? '+' : '-';
      items.push({ kind: 'bullet', mark, text: bullet[2] });
      continue;
    }
    if (/\s\|\s/.test(t)) {
      flush();
      items.push({
        kind: 'row',
        cells: t.split(/\s+\|\s+/).map((c) => c.trim()),
      });
      continue;
    }
    para.push(t);
  }
  flush();
  return items;
}

// ---------------------------------------------------------------------------
// 2. Bo chu thua

const NOISE_LINE = [
  /^(Số|Ngày ban hành)\s*:?\s*$/i, // o "So / Ngay ban hanh" trong cua he thong
  /^Tài liệu này thuộc sở hữu của .{0,120}nghiêm cấm\.?$/i, // canh bao bao mat AMS
  /^(Trang\s*)?\d{1,3}\s*\/\s*\d{1,3}$/i, // so trang "1/3"
];
const STAMP_LINE = /^(CÔNG VĂN ĐẾN|VĂN BẢN ĐẾN|ĐẾN)$/i;

function clean(items: Item[]): Item[] {
  const out: Item[] = [];
  for (const item of items) {
    if (item.kind !== 'para') {
      out.push(item);
      continue;
    }
    // Dau "CONG VAN DEN" cua van thu ben nhan - bo ca khoi.
    if (item.lines.some((l) => STAMP_LINE.test(plain(l)))) continue;
    const lines = item.lines.filter(
      (l) => !NOISE_LINE.some((re) => re.test(plain(l))),
    );
    if (lines.length) out.push({ ...item, lines });
  }
  // Bo ngat trang o dau / cuoi / lien nhau.
  return out.filter(
    (it, i) =>
      it.kind !== 'break' ||
      (i > 0 && i < out.length - 1 && out[i + 1].kind !== 'break'),
  );
}

// ---------------------------------------------------------------------------
// 3. Nhan dien

function isUpper(s: string): boolean {
  const letters = [...plain(s)].filter(
    (c) => c.toLowerCase() !== c.toUpperCase(),
  );
  if (letters.length < 3) return false;
  const upper = letters.filter((c) => c === c.toUpperCase()).length;
  return upper / letters.length >= 0.9;
}

const QUOC_HIEU =
  /c[ộo]ng\s+h[òo]a\s+x[ãa]\s+h[ộo]i\s+ch[ủu]\s+ngh[ĩi]a\s+vi[ệe]t\s+nam/i;
const TIEU_NGU =
  /đ[ộo]c\s+l[ậa]p\s*[-–]\s*t[ựu]\s+do\s*[-–]\s*h[ạa]nh\s+ph[úu]c/i;
const DATE_LINE = /ngày\s+\d{1,2}\s+tháng\s+\d{1,2}\s+năm\s+\d{4}/i;
const SO_LINE = /^Số\s*[:.]\s*\S/i;
const VV_LINE = /^(V\/v|Về việc)\b/i;
const KINH_GUI = /^Kính\s+gửi\b/i;
const NOI_NHAN = /^Nơi\s+nhận\s*:?/i;
const SECTION = /^([IVXLC]+|\d+(\.\d+)*|[a-zđ])[.)]\s+\S/i;
const SIGNER =
  /^(KT\.|TM\.|TL\.|TUQ\.|Q\.)|GIÁM ĐỐC|CHỦ TỊCH|TRƯỞNG|THỦ TRƯỞNG|NGƯỜI LẬP|ĐẠI DIỆN|PHỤ TRÁCH/;

const itemText = (it: Item) =>
  it.kind === 'para'
    ? plain(it.lines.join(' '))
    : it.kind === 'bullet'
      ? plain(it.text)
      : '';

function isBodyStart(it: Item): boolean {
  if (it.kind !== 'para') return true;
  const t = itemText(it);
  return (
    KINH_GUI.test(t) ||
    /^(Căn cứ|Hôm nay|Thực hiện|Theo|Xét)\b/i.test(t) ||
    /^\(\d+\)/.test(t) ||
    (SECTION.test(t) && !SO_LINE.test(t)) ||
    t.length > 160
  );
}

// ---------------------------------------------------------------------------
// 4. Dung HTML

interface POpts {
  align?: 'center' | 'right' | 'justify';
  bold?: boolean;
  italic?: boolean;
  size?: string; // data-size: xl lg 12 11 sm
  indent?: boolean;
  before?: number; // twip
  after?: number;
  line?: number; // 240 = don
}

function p(text: string, o: POpts = {}): string {
  let body = inline(text);
  if (o.italic) body = `<i>${body}</i>`;
  if (o.bold) body = `<b>${body}</b>`;
  const attrs = [
    o.align ? `align="${o.align}"` : '',
    o.size ? `data-size="${o.size}"` : '',
    o.indent ? 'data-indent="true"' : '',
    o.before ? `data-before="${o.before}"` : '',
    o.after ? `data-after="${o.after}"` : '',
    o.line ? `data-line="${o.line}"` : '',
  ].filter(Boolean);
  return `<p${attrs.length ? ' ' + attrs.join(' ') : ''}>${body}</p>`;
}

const BODY: POpts = { align: 'justify', indent: true, after: 120, line: 300 };
const blank = () => '<p data-blank="true"></p>';

const twoColumns = (widths: string, left: string[], right: string[]) =>
  `<table data-layout="borderless" data-widths="${widths}"><tr><td>${left.join('') || blank()}</td><td>${right.join('') || blank()}</td></tr></table>`;

/** Phan dau van ban; tra ve [html, so khoi da dung]. */
function renderHeader(items: Item[]): [string[], number] {
  const qh = items
    .slice(0, 6)
    .findIndex(
      (it) => it.kind === 'para' && it.lines.some((l) => QUOC_HIEU.test(l)),
    );
  if (qh < 0) return [[], 0];

  let end = 0;
  const lines: string[] = [];
  while (end < items.length && end < 12 && !isBodyStart(items[end])) {
    const it = items[end] as Extract<Item, { kind: 'para' }>;
    lines.push(...it.lines.map(plain));
    end++;
  }

  const org: string[] = [];
  const so: string[] = [];
  const vv: string[] = [];
  const right: string[] = [];
  const title: string[] = [];
  const sub: string[] = [];
  let seenQh = false;
  let last = '';
  for (const raw of lines) {
    let line = raw;
    if (QUOC_HIEU.test(line)) {
      seenQh = true;
      const tn = TIEU_NGU.exec(line);
      if (tn) line = line.slice(0, tn.index).trim();
      right.push(
        p(line.toUpperCase(), { align: 'center', bold: true, size: '12' }),
      );
      if (tn)
        right.push(
          p('Độc lập - Tự do - Hạnh phúc', { align: 'center', bold: true }),
        );
      last = 'qh';
      continue;
    }
    if (TIEU_NGU.test(line)) {
      right.push(
        p('Độc lập - Tự do - Hạnh phúc', { align: 'center', bold: true }),
      );
      last = 'tn';
      continue;
    }
    if (DATE_LINE.test(line) && !title.length) {
      right.push(p(line, { align: 'center', italic: true, before: 120 }));
      last = 'date';
      continue;
    }
    if (SO_LINE.test(line) && !seenQh) {
      so.push(p(line, { align: 'center', before: 60 }));
      last = 'so';
      continue;
    }
    if (VV_LINE.test(line) || (last === 'vv' && !isUpper(line) && !seenQh)) {
      vv.push(line);
      last = 'vv';
      continue;
    }
    if (seenQh && isUpper(line) && !sub.length) {
      title.push(line);
      last = 'title';
      continue;
    }
    if (title.length || seenQh) {
      sub.push(line);
      last = 'sub';
      continue;
    }
    org.push(p(line, { align: 'center', bold: isUpper(line) }));
    last = 'org';
  }

  const html: string[] = [];
  const left = [
    ...org,
    ...so,
    ...(vv.length ? [p(vv.join(' '), { align: 'center', size: '12' })] : []),
  ];
  if (left.length) {
    html.push(twoColumns('40,60', left, right));
  } else {
    // Khong co ten co quan (vd bien ban): Quoc hieu can giua ca trang.
    html.push(...right);
  }
  title.forEach((t, i) =>
    html.push(
      p(t, { align: 'center', bold: true, size: 'lg', before: i ? 0 : 360 }),
    ),
  );
  sub.forEach((t) =>
    html.push(
      p(t, {
        align: 'center',
        bold: !DATE_LINE.test(t),
        italic: DATE_LINE.test(t),
      }),
    ),
  );
  html.push(blank());
  return [html, end];
}

/** Khoi cuoi: tim "Noi nhan" / chuc danh nguoi ky; tra ve [html, vi tri bat dau] hoac null. */
function renderFooter(items: Item[]): [string, number] | null {
  const isTitle = (it: Item) =>
    it.kind === 'para' &&
    isUpper(it.lines[0]) &&
    plain(it.lines[0]).length <= 60;

  let start = -1;
  let signerAt = -1;
  const nn = items.findIndex(
    (it) => it.kind === 'para' && NOI_NHAN.test(plain(it.lines[0])),
  );
  if (nn >= 0) {
    start = nn;
    signerAt = items.findIndex((it, i) => i > nn && isTitle(it));
  } else {
    for (let i = Math.max(0, items.length - 5); i < items.length; i++) {
      const it = items[i];
      if (
        it.kind !== 'para' ||
        !isTitle(it) ||
        !SIGNER.test(plain(it.lines[0]))
      )
        continue;
      const rest = items.slice(i + 1);
      if (rest.every((r) => r.kind === 'para' && r.lines.length <= 3)) {
        start = i;
        signerAt = i;
        break;
      }
    }
  }
  if (start < 0) return null;

  const left: string[] = [];
  if (nn >= 0) {
    const recipients = items.slice(nn, signerAt >= 0 ? signerAt : items.length);
    recipients.forEach((it, k) => {
      const texts =
        it.kind === 'bullet'
          ? [`${it.mark} ${it.text}`]
          : it.kind === 'para'
            ? it.lines
            : [];
      texts.forEach((t, j) => {
        if (k === 0 && j === 0) {
          const m = NOI_NHAN.exec(plain(t));
          const restText = plain(t)
            .slice(m ? m[0].length : 0)
            .trim();
          left.push(p('Nơi nhận:', { bold: true, italic: true, size: '12' }));
          if (restText) left.push(p(restText, { size: '11' }));
        } else {
          left.push(p(t, { size: '11' }));
        }
      });
    });
  }

  const right: string[] = [];
  if (signerAt >= 0) {
    const lines = items
      .slice(signerAt)
      .flatMap((it) =>
        it.kind === 'para'
          ? it.lines.map(plain)
          : it.kind === 'bullet'
            ? [it.text]
            : [],
      );
    let k = 0;
    while (k < lines.length && isUpper(lines[k]) && k < 3)
      right.push(p(lines[k++], { align: 'center', bold: true }));
    right.push(blank(), blank(), blank());
    for (; k < lines.length; k++)
      right.push(p(lines[k], { align: 'center', bold: true }));
  }
  return [twoColumns('45,55', left, right), start];
}

function renderBody(items: Item[]): string[] {
  const html: string[] = [];
  let afterTable = false;
  for (const it of items) {
    if (it.kind === 'table') {
      html.push(it.html);
      afterTable = true;
      continue;
    }
    if (afterTable && it.kind !== 'row')
      html.push('<p data-blank="true" data-line="120"></p>');
    afterTable = false;
    if (it.kind === 'row') {
      const cells = it.cells
        .map((c) => `<td>${p(c, { align: 'center', bold: true })}</td>`)
        .join('');
      html.push(`<table data-layout="borderless"><tr>${cells}</tr></table>`);
      continue;
    }
    if (it.kind === 'break') continue;
    if (it.kind === 'bullet') {
      html.push(p(`${it.mark} ${it.text}`, BODY));
      continue;
    }
    it.lines.forEach((line, i) => {
      const t = plain(line);
      const lastLine = i === it.lines.length - 1;
      const spacing = { after: lastLine ? 120 : 0, line: 300 };
      if (KINH_GUI.test(t)) {
        html.push(
          p(line, {
            align: 'center',
            bold: it.heading,
            ...spacing,
            before: 120,
          }),
        );
      } else if (
        SECTION.test(t) &&
        (it.heading || isUpper(t.replace(SECTION, '')))
      ) {
        html.push(p(line, { ...BODY, ...spacing, bold: true }));
      } else if (isUpper(t) && t.length <= 120 && !/[:(]/.test(t)) {
        html.push(p(line, { align: 'center', bold: true, ...spacing }));
      } else {
        html.push(p(line, { ...BODY, ...spacing, bold: it.heading }));
      }
    });
  }
  return html;
}

function renderSegment(items: Item[]): string[] {
  const [header, used] = renderHeader(items);
  const rest = items.slice(used);
  const footer = renderFooter(rest);
  const body = renderBody(footer ? rest.slice(0, footer[1]) : rest);
  return [...header, ...body, ...(footer ? [footer[0]] : [])];
}

export function markdownToHtml(markdown: string): string {
  const items = clean(parseItems(markdown));
  // Cac trang da duoc AI ngat bang "---": moi doan co the la 1 van ban rieng
  // (vd bo bien ban), nen nhan dien dau / cuoi theo tung doan.
  const segments: Item[][] = [[]];
  for (const it of items) {
    if (it.kind === 'break') segments.push([]);
    else segments[segments.length - 1].push(it);
  }
  return segments
    .map((seg) => renderSegment(seg).join('\n'))
    .join('\n<p data-page-break="true"></p>\n');
}
