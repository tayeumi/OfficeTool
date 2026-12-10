// Markdown (kieu docling, do may chu AI noi bo tra ve cho trang scan) ->
// HTML dung tap the ma html-to-docx.util.ts hieu (h1-h3, p, table, b/i, br). Chi ho tro dung nhung gi bo chuyen doi sinh ra - khong phai bo
// parse Markdown day du (2026-12-10).
//
// Vi du dau ra that (es_docfiletext tren AMS): "## 1. HIỆN TRẠNG", "- ...",
// cac doan cach nhau bang dong trong, bang dang "| a | b |" + dong "|---|".

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/__(.+?)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, '$1<i>$2</i>');
}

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
// sang cac o ke ben; gop lai thanh colspan cho giong ban goc hon.
function tableHtml(lines: string[]): string {
  const rows = lines.filter((l) => !isTableSeparator(l)).map(splitRow);
  const hasHeader = lines.length > 1 && isTableSeparator(lines[1]);
  const body = rows
    .map((cells, r) => {
      const tag = hasHeader && r === 0 ? 'th' : 'td';
      const out: string[] = [];
      for (let c = 0; c < cells.length; c++) {
        let span = 1;
        while (
          cells[c] !== '' &&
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
  return `<table>${body}</table>`;
}

export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let para: string[] = [];

  // Cac dong lien nhau (khong cach dong trong) = 1 doan, giu xuong dong.
  const flushAll = () => {
    if (para.length) html.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushAll();
      continue;
    }
    // Danh dau anh / chu thich cua docling - bo qua.
    if (/^<!--.*-->$/.test(trimmed)) continue;

    // Bang HTML co san trong Markdown (docling dung cho bang phuc tap) - giu nguyen.
    if (/^<table[\s>]/i.test(trimmed)) {
      flushAll();
      const block: string[] = [];
      while (i < lines.length) {
        block.push(lines[i]);
        if (/<\/table>/i.test(lines[i])) break;
        i++;
      }
      html.push(block.join('\n'));
      continue;
    }

    if (isTableRow(line)) {
      flushAll();
      const block: string[] = [];
      while (i < lines.length && isTableRow(lines[i])) block.push(lines[i++]);
      i--;
      html.push(tableHtml(block));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushAll();
      const level = Math.min(3, heading[1].length);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    // Gach dau dong: giu nguyen ky hieu ("-", "+") nhu van ban goc thay vi
    // doi sang bullet Word - van ban hanh chinh VN dung "-"/"+" lam ky tu.
    const bullet = /^([-*+])\s+(.*)$/.exec(trimmed);
    if (bullet) {
      flushAll();
      const mark = bullet[1] === '*' ? '-' : bullet[1];
      html.push(`<p>${inline(`${mark} ${bullet[2]}`)}</p>`);
      continue;
    }
    const numbered = /^(\d+[.)])\s+(.*)$/.exec(trimmed);
    if (numbered) {
      flushAll();
      html.push(`<p>${inline(`${numbered[1]} ${numbered[2]}`)}</p>`);
      continue;
    }

    para.push(trimmed);
  }
  flushAll();
  return html.join('\n');
}
