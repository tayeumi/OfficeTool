import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import { execFile } from 'child_process';
import { mkdtemp, readFile, rm, writeFile, copyFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { promisify } from 'util';
import { PDFDocument } from 'pdf-lib';
import { Document, Packer, Paragraph, Table, type IStylesOptions } from 'docx';
import { StorageService } from '../storage/storage.service';
import {
  OCR_QUEUE,
  OcrJobName,
  OcrJobData,
  JobResult,
} from '../jobs/jobs.constants';
import { htmlToDocxBlocks } from './html-to-docx.util';
import { markdownToHtml } from './markdown-to-html.util';
import { extractPdfTextLayers } from './pdf-text-layer';
import {
  convertPdfToMarkdown,
  DocConverterError,
} from './doc-converter.client';
import { AiModelsService } from '../ai-models/ai-models.service';
import { AiModelConfig } from '../ai-models/ai-model.types';

const execFileAsync = promisify(execFile);

// "OCR PDF sang Word" - lam lai 2026-12-10 (chi dung AI noi bo):
// - Trang PDF SO (co lop chu dung duoc) -> pdf2docx (scripts/pdf2docx_tool.py):
//   dung Word truc tiep tu chu/font/vi tri/bang cua PDF, KHONG dung AI.
// - Trang SCAN (khong co chu, chi co lop OCR an cua may scan, hoac font
//   TCVN3/VNI) -> may chu AI noi bo ACT (act-document-converter) -> Markdown
//   -> Word. Truoc day moi trang deu chup anh gui AI ben ngoai (Gemini/
//   OpenRouter mien phi...) doan lai ca chu lan bo cuc.
// - PDF lan ca 2 loai: cat thanh cac doan trang lien tiep cung loai, xu ly
//   tung doan roi ghep lai dung thu tu (docxcompose).
// AI noi bo nhan toi da 2 file cung luc -> concurrency 2.

const PDF2DOCX_TIMEOUT_MS = 10 * 60_000;
const SCRIPT_PATH = resolve(
  __dirname,
  '..',
  '..',
  'scripts',
  'pdf2docx_tool.py',
);

// File Word cho phan trang scan: A4, le theo ND 30/2020, Times New Roman 13.
const PAGE_SETUP = {
  size: { width: 11906, height: 16838 },
  margin: { top: 1134, bottom: 1134, left: 1701, right: 851 },
};
const FONT = 'Times New Roman';
const headingStyle = (size: number) => ({
  run: { font: FONT, size, bold: true, color: '000000' },
  paragraph: { spacing: { before: 120, after: 120 } },
});
const DOC_STYLES: IStylesOptions = {
  default: {
    document: {
      run: { font: FONT, size: 26 },
      paragraph: { spacing: { after: 60, line: 276 } },
    },
    heading1: headingStyle(28),
    heading2: headingStyle(26),
    heading3: headingStyle(26),
  },
};

interface Segment {
  kind: 'digital' | 'scan';
  pages: number[]; // chi so trang tinh tu 0
}

/** Gom cac trang lien tiep cung loai thanh 1 doan. */
function buildSegments(isDigital: boolean[]): Segment[] {
  const segments: Segment[] = [];
  isDigital.forEach((digital, page) => {
    const kind = digital ? 'digital' : 'scan';
    const last = segments[segments.length - 1];
    if (last?.kind === kind) last.pages.push(page);
    else segments.push({ kind, pages: [page] });
  });
  return segments;
}

@Processor(OCR_QUEUE, { concurrency: 2 })
export class OcrProcessor extends WorkerHost {
  private readonly logger = new Logger(OcrProcessor.name);
  private readonly python: string;

  constructor(
    private readonly storage: StorageService,
    private readonly aiModelsService: AiModelsService,
    config: ConfigService,
  ) {
    super();
    this.python = config.get<string>('pdf2docx.python') ?? 'python3';
  }

  async process(
    job: Job<OcrJobData, JobResult, OcrJobName>,
  ): Promise<JobResult> {
    switch (job.name) {
      case OcrJobName.PdfToWordAi:
        return this.pdfToWord(job);
      default:
        throw new Error(`Unknown job: ${job.name as string}`);
    }
  }

  private async pdfToWord(
    job: Job<OcrJobData, JobResult, OcrJobName>,
  ): Promise<JobResult> {
    const { inputPath, outputFileName } = job.data;
    const outputPath = this.storage.outputPath(outputFileName);
    const workDir = await mkdtemp(join(tmpdir(), 'ocr-word-'));
    const progress = (p: number) =>
      job.updateProgress(Math.round(p)).catch(() => undefined);

    try {
      const pdfBytes = new Uint8Array(await readFile(inputPath));
      const layers = await extractPdfTextLayers(pdfBytes);
      const pageCount =
        layers.length ||
        (
          await PDFDocument.load(pdfBytes, { ignoreEncryption: true })
        ).getPageCount();
      const segments = buildSegments(
        Array.from({ length: pageCount }, (_, i) => !!layers[i]?.text),
      );
      const scanPages = segments
        .filter((s) => s.kind === 'scan')
        .reduce((n, s) => n + s.pages.length, 0);
      this.logger.log(
        `pdfToWord ${pageCount} trang: ${pageCount - scanPages} trang PDF so, ${scanPages} trang scan, ${segments.length} doan`,
      );

      let model: AiModelConfig | undefined;
      if (scanPages > 0) {
        model = await this.aiModelsService.getActive();
        if (!model) {
          throw new Error(
            'File có trang scan nhưng chưa khai báo AI nội bộ - liên hệ quản trị viên ("Cấu hình AI nội bộ").',
          );
        }
      }
      await progress(5);

      const parts: string[] = [];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const partPath = join(workDir, `part-${i}.docx`);
        const whole = segments.length === 1;
        if (seg.kind === 'digital') {
          await this.runPdf2docx([
            'convert',
            inputPath,
            partPath,
            ...(whole ? [] : [seg.pages.join(',')]),
          ]);
        } else {
          const segPdf = whole
            ? inputPath
            : await this.extractPages(pdfBytes, seg.pages, workDir, i);
          const base = 5 + (90 * i) / segments.length;
          try {
            const markdown = await convertPdfToMarkdown(
              model!,
              segPdf,
              (ms) => {
                // Uoc chung ~2,5 phut/doan, chi de thanh tien do khong dung yen.
                void progress(
                  base + (90 / segments.length) * Math.min(0.9, ms / 150_000),
                );
              },
            );
            if (!markdown.trim()) throw new DocConverterError('', false, true);
            await this.writeScanDocx(markdown, partPath);
          } catch (err) {
            // Khong co chu de doc (trang trang / so do ve) -> giu nguyen trang
            // bang pdf2docx (hinh ve, anh) thay vi lam hong ca file.
            if (!(err instanceof DocConverterError && err.empty)) throw err;
            this.logger.warn(
              `Doan trang ${seg.pages.join(',')} khong co chu -> pdf2docx`,
            );
            await this.runPdf2docx([
              'convert',
              inputPath,
              partPath,
              ...(whole ? [] : [seg.pages.join(',')]),
            ]);
          }
        }
        parts.push(partPath);
        await progress(5 + (90 * (i + 1)) / segments.length);
      }

      if (parts.length === 1) await copyFile(parts[0], outputPath);
      else await this.runPdf2docx(['compose', outputPath, ...parts]);

      return { outputFileName };
    } catch (err) {
      // Thong bao ro rang cho nguoi dung (hien o JobProgress).
      if (err instanceof DocConverterError) throw new Error(err.message);
      throw err;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  private async extractPages(
    pdfBytes: Uint8Array,
    pages: number[],
    dir: string,
    index: number,
  ): Promise<string> {
    const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const out = await PDFDocument.create();
    for (const page of await out.copyPages(src, pages)) out.addPage(page);
    const path = join(dir, `scan-${index}.pdf`);
    await writeFile(path, await out.save());
    return path;
  }

  private async writeScanDocx(markdown: string, path: string): Promise<void> {
    const children: (Paragraph | Table)[] = [];
    for (const block of htmlToDocxBlocks(markdownToHtml(markdown))) {
      // 2 bang lien nhau thi Word tu nhap lam 1 -> chen dong trong giua.
      if (
        block instanceof Table &&
        children[children.length - 1] instanceof Table
      ) {
        children.push(new Paragraph({ text: '' }));
      }
      children.push(block);
    }
    if (children.length === 0) children.push(new Paragraph({ text: '' }));
    const doc = new Document({
      styles: DOC_STYLES,
      sections: [{ properties: { page: PAGE_SETUP }, children }],
    });
    await writeFile(path, await Packer.toBuffer(doc));
  }

  private async runPdf2docx(args: string[]): Promise<void> {
    try {
      await execFileAsync(this.python, [SCRIPT_PATH, ...args], {
        timeout: PDF2DOCX_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (err) {
      const e = err as { stderr?: string; message: string };
      this.logger.error(
        `pdf2docx ${args[0]} loi: ${(e.stderr || e.message).slice(-2000)}`,
      );
      throw new Error(
        args[0] === 'compose'
          ? 'Không ghép được file Word kết quả'
          : 'Không chuyển được trang PDF sang Word',
      );
    }
  }
}
