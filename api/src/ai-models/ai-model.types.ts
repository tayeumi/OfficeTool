// Cau hinh AI cho "OCR PDF sang Word" - CHI dung may chu AI noi bo ACT
// (2026-12-10, theo yeu cau "chỉ dùng AI nội bộ thôi"). Truoc day ho tro
// Gemini/Claude/GPT/OpenRouter (gom ca goi MIEN PHI) vi he thong chua co AI
// rieng - da bo: van ban cong ty khong duoc gui ra dich vu AI ben ngoai.
//
// May chu noi bo (vd https://ai.vienthongact.vn/api/v1) theo chuan OpenAI
// Files + Responses, model chuyen doi tai lieu (vd act-document-converter):
// nhan nguyen file PDF, tra Markdown. Xem ocr/doc-converter.client.ts.
export type AiProvider = 'local';

export interface AiModelConfig {
  id: string;
  label: string;
  provider: AiProvider;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  enabled: boolean;
  createdAt: string;
}

// Gui ve FRONTEND - KHONG BAO GIO tra nguyen ven apiKey (chi 4 ky tu cuoi).
export type AiModelConfigPublic = Omit<AiModelConfig, 'apiKey'> & {
  apiKeyMasked: string;
};

export function toPublicAiModelConfig(
  config: AiModelConfig,
): AiModelConfigPublic {
  const { apiKey, ...rest } = config;
  return { ...rest, apiKeyMasked: `${'*'.repeat(8)}${apiKey.slice(-4)}` };
}

/** Chuan hoa + kiem tra Base URL (http/https, bo "/" cuoi). Tra null neu sai. */
export function normalizeBaseUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}
