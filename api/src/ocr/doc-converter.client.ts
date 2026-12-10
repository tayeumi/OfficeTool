import { randomUUID } from 'crypto';
import { readFile } from 'fs/promises';
import { PDFDocument } from 'pdf-lib';
import { AiModelConfig } from '../ai-models/ai-model.types';

// Goi may chu AI noi bo ACT doc trang scan (2026-12-10) - cung giao thuc AMS
// dang chay that (AMS-NEW/API/Services/Ai/DocConverterClient.cs):
// 1. POST {base}/files (multipart: file, purpose=user_data) -> file id
// 2. POST {base}/responses {model, background: true, input: [input_file]}
// 3. GET  {base}/responses/{id} den khi het queued/in_progress
// 4. DELETE {base}/files/{id} (don dep; may chu tu xoa sau 24 gio)
// Ket qua: Markdown (kieu docling) trong output_text / output[].content[].

const MAX_WAIT_MS = 30 * 60_000; // file scan dai ~2-3 phut/file, xep hang them
const REQUEST_TIMEOUT_MS = 120_000;

export class DocConverterError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    /** Trang khong co chu nao de doc (vd trang trang, so do ve). */
    readonly empty = false,
  ) {
    super(message);
  }
}

interface ResponsesBody {
  id?: string;
  status?: string;
  output_text?: string;
  output?: { content?: { type?: string; text?: string }[] }[];
  error?: { code?: string; message?: string } | string | null;
  conversion_error?: { code?: string; message?: string } | string | null;
}

function errorFor(status: number, code?: string): DocConverterError {
  if (code === 'empty_document')
    return new DocConverterError(
      'Không nhận diện được chữ trong trang scan',
      false,
      true,
    );
  switch (status) {
    case 401:
    case 403:
      return new DocConverterError(
        'AI nội bộ từ chối truy cập - kiểm tra API key trong "Cấu hình AI nội bộ"',
      );
    case 404:
      return new DocConverterError(
        'Không tìm thấy dịch vụ AI nội bộ - kiểm tra Base URL / tên model',
      );
    case 413:
      return new DocConverterError(
        'File quá lớn so với giới hạn của AI nội bộ',
      );
    case 415:
      return new DocConverterError('AI nội bộ không nhận định dạng file này');
    case 429:
      return new DocConverterError('AI nội bộ đang quá tải, thử lại sau', true);
    default:
      return new DocConverterError(
        `AI nội bộ lỗi (HTTP ${status})`,
        status >= 500,
      );
  }
}

async function call(
  model: AiModelConfig,
  method: string,
  path: string,
  init: {
    body?: BodyInit;
    json?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<ResponsesBody & { data?: { id?: string }[] }> {
  let res: Response;
  try {
    res = await fetch(`${model.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${model.apiKey}`,
        ...(init.json !== undefined && { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new DocConverterError(
      `Không kết nối được AI nội bộ (${(err as Error).message})`,
      true,
    );
  }
  const text = await res.text();
  if (!res.ok) {
    let code: string | undefined;
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string } };
      code = parsed.error?.code;
    } catch {
      /* body khong phai JSON */
    }
    throw errorFor(res.status, code);
  }
  try {
    return JSON.parse(text) as ResponsesBody;
  } catch {
    throw new DocConverterError('AI nội bộ trả về dữ liệu không đọc được');
  }
}

function outputText(resp: ResponsesBody): string {
  if (typeof resp.output_text === 'string') return resp.output_text;
  return (resp.output ?? [])
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === 'output_text')
    .map((c) => c.text ?? '')
    .join('');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Chuyen 1 file PDF (scan) thanh Markdown qua AI noi bo. */
export async function convertPdfToMarkdown(
  model: AiModelConfig,
  pdfPath: string,
  onWaiting?: (elapsedMs: number) => void,
): Promise<string> {
  const form = new FormData();
  form.append(
    'file',
    new Blob([await readFile(pdfPath)], { type: 'application/pdf' }),
    'source.pdf',
  );
  form.append('purpose', 'user_data');

  const idemKey = `officetool-${randomUUID()}`;
  const file = await call(model, 'POST', '/files', {
    body: form,
    headers: { 'Idempotency-Key': idemKey },
  });
  if (!file.id) throw new DocConverterError('AI nội bộ không nhận file');

  try {
    let resp = await call(model, 'POST', '/responses', {
      json: {
        model: model.modelId,
        background: true,
        input: [
          {
            role: 'user',
            content: [{ type: 'input_file', file_id: file.id }],
          },
        ],
      },
    });

    const started = Date.now();
    let interval = 3000;
    while (resp.status === 'queued' || resp.status === 'in_progress') {
      if (Date.now() - started > MAX_WAIT_MS) {
        throw new DocConverterError(
          'AI nội bộ xử lý quá 30 phút - thử lại sau',
        );
      }
      await sleep(interval);
      interval = Math.min(15_000, interval * 1.5);
      onWaiting?.(Date.now() - started);
      try {
        resp = await call(
          model,
          'GET',
          `/responses/${encodeURIComponent(resp.id ?? '')}`,
        );
      } catch (err) {
        // Loi tam thoi khi hoi trang thai: tac vu van chay ben may chu.
        if (err instanceof DocConverterError && err.retryable) continue;
        throw err;
      }
    }

    if (resp.status !== 'completed') {
      const e = resp.conversion_error ?? resp.error;
      const code = typeof e === 'string' ? e : e?.code;
      throw code === 'empty_document'
        ? errorFor(422, code)
        : new DocConverterError(
            `AI nội bộ không chuyển đổi được file (${code ?? resp.status})`,
          );
    }
    return outputText(resp);
  } finally {
    await call(model, 'DELETE', `/files/${encodeURIComponent(file.id)}`).catch(
      () => undefined,
    );
  }
}

/**
 * Nut "Thu ket noi" o trang cau hinh. Thu bang DUNG duong dung that: tai len
 * 1 file PDF trang 1 trang roi xoa ngay (khong ton luot chuyen doi). Truoc day
 * goi GET /models - key rieng cua mo hinh chuyen doi tai lieu khong duoc goi
 * /models (hoac /models khong liet ke mo hinh nay) nen bao loi du key dung.
 * /models chi con dung de xac nhan them ten mo hinh neu may chu co liet ke.
 */
export async function testConverterConnection(
  model: AiModelConfig,
): Promise<{ ok: boolean; message: string }> {
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 200]);
    const form = new FormData();
    form.append(
      'file',
      new Blob([Buffer.from(await pdf.save())], { type: 'application/pdf' }),
      'officetool-test.pdf',
    );
    form.append('purpose', 'user_data');
    const file = await call(model, 'POST', '/files', {
      body: form,
      headers: { 'Idempotency-Key': `officetool-test-${randomUUID()}` },
    });
    if (file.id) {
      await call(
        model,
        'DELETE',
        `/files/${encodeURIComponent(file.id)}`,
      ).catch(() => undefined);
    }
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }

  const ids = await call(model, 'GET', '/models')
    .then((res) => (res.data ?? []).map((m) => m.id))
    .catch(() => [] as (string | undefined)[]);
  return {
    ok: true,
    message: ids.includes(model.modelId)
      ? `Kết nối AI nội bộ thành công (mô hình ${model.modelId})`
      : 'Kết nối AI nội bộ thành công. Tên mô hình được kiểm tra khi chuyển file đầu tiên.',
  };
}
