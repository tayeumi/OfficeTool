import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export type CompressLevel = 'light' | 'medium' | 'strong';

interface CompressProfile {
  // DPI anh sau khi thu nho - quyet dinh chu trong anh chup con doc duoc khong.
  dpi: number;
  // Chat luong JPEG theo thang QFactor cua Adobe (0 -> 1, cang NHO cang net,
  // file cang to) - quyet dinh anh co bi vo hat/nhoe khong.
  qFactor: number;
}

// Tu dat tung thong so thay vi dung preset -dPDFSETTINGS: preset /screen ha
// anh xuong 72 DPI, qua thap voi anh chup giay to (chu nhoe khong doc duoc),
// va tai lieu Ghostscript cung khuyen chinh tung thong so rieng khi muc dich
// la giam do phan giai anh. Muc tieu chinh la PDF toan anh chup/scan:
// - light: in lai duoc, chu nho van ro
// - medium: gui email/luu tru, chu doc thoai mai
// - strong: file nhe nhat ma van doc duoc
const PROFILES: Record<CompressLevel, CompressProfile> = {
  light: { dpi: 200, qFactor: 0.4 },
  medium: { dpi: 150, qFactor: 0.76 },
  strong: { dpi: 110, qFactor: 1.0 },
};

function jpegDict(qFactor: number): string {
  return `<< /QFactor ${qFactor} /Blend 1 /HSamples [2 1 1 2] /VSamples [2 1 1 2] >>`;
}

/**
 * Nen 1 file PDF bang Ghostscript theo muc do chi dinh - thu nho anh ve DPI
 * muc tieu va nen lai bang JPEG voi chat luong co dinh theo muc. Anh 1-bit
 * (scan den trang) chi thu nho, khong ep sang JPEG (se to hon va xau hon).
 */
export async function compressPdfWithGhostscript(
  inputPath: string,
  outputPath: string,
  level: CompressLevel,
): Promise<void> {
  const { dpi, qFactor } = PROFILES[level];
  const dict = jpegDict(qFactor);

  await execFileAsync('gs', [
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.4',
    // Mac dinh pdfwrite tu xoay tung trang theo huong chu no "doan" duoc
    // (/PageByPage) - voi file scan/anh hay doan sai, bien trang doc thanh
    // ngang. Tat di de giu nguyen huong trang goc.
    '-dAutoRotatePages=/None',

    '-dDownsampleColorImages=true',
    `-dColorImageResolution=${dpi}`,
    '-dColorImageDownsampleType=/Bicubic',
    // Mac dinh 1.5 = chi thu nho anh lon hon 1.5x DPI muc tieu; dat 1.0 de
    // moi anh vuot DPI muc tieu deu duoc thu nho, ket qua de doan hon.
    '-dColorImageDownsampleThreshold=1.0',
    '-dAutoFilterColorImages=false',
    '-dColorImageFilter=/DCTEncode',

    '-dDownsampleGrayImages=true',
    `-dGrayImageResolution=${dpi}`,
    '-dGrayImageDownsampleType=/Bicubic',
    '-dGrayImageDownsampleThreshold=1.0',
    '-dAutoFilterGrayImages=false',
    '-dGrayImageFilter=/DCTEncode',

    // Anh 1-bit (scan den trang): giu net hon de chu khong bi rang cua.
    '-dDownsampleMonoImages=true',
    `-dMonoImageResolution=${Math.max(dpi * 2, 300)}`,
    '-dMonoImageDownsampleType=/Subsample',

    '-dDetectDuplicateImages=true',
    '-dNOPAUSE',
    '-dBATCH',
    '-dQUIET',
    `-sOutputFile=${outputPath}`,
    // QFactor chi dat duoc qua distiller params (khong co co dong lenh rieng
    // cho pdfwrite) - phai dat TRUOC file input. -f danh dau het doan -c.
    '-c',
    `<< /ColorImageDict ${dict} /ColorACSImageDict ${dict} /GrayImageDict ${dict} /GrayACSImageDict ${dict} >> setdistillerparams`,
    '-f',
    inputPath,
  ]);
}
