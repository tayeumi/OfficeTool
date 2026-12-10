import {
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { OcrService } from './ocr.service';
import { singleFileUpload, assertMimetype } from '../uploads/upload.util';
import { RequireAms } from '../auth/ams-auth.guard';

const singlePdfForWordUpload = singleFileUpload('file');

// "OCR PDF sang Word" (2026-12-10): trang PDF so dung Word truc tiep, trang
// scan doc bang AI noi bo ACT - xem ocr.processor.ts. Bat buoc dang nhap AMS
// vi tieu ton han muc AI noi bo cua cong ty.
@ApiTags('ocr')
@ApiBearerAuth()
@Controller('ocr')
export class OcrController {
  constructor(private readonly ocrService: OcrService) {}

  @Post('pdf-to-word-ai')
  @RequireAms()
  @ApiOperation({
    summary:
      'Chuyển PDF sang Word (.docx): trang PDF số giữ nguyên bố cục, trang scan đọc bằng AI nội bộ',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(singlePdfForWordUpload)
  async pdfToWordAi(
    @UploadedFile() file: { path: string; mimetype: string } | undefined,
  ) {
    assertMimetype(file, ['application/pdf'], 'File phải là PDF');
    return this.ocrService.queuePdfToWordAi(file.path);
  }
}
