import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AiModelsService } from './ai-models.service';
import { normalizeBaseUrl, toPublicAiModelConfig } from './ai-model.types';
import { RequireAms } from '../auth/ams-auth.guard';
import { testConverterConnection } from '../ocr/doc-converter.client';

// Phan quyen dung lai bo quyen AMS (2026-12-10) - truoc day ai dang nhap ams
// cung xem/sua/xoa duoc API key o day.
const PERM_VIEW = 'SYSTEM_AI_MODEL_VIEW';
const PERM_INSERT = 'SYSTEM_AI_MODEL_INSERT';
const PERM_UPDATE = 'SYSTEM_AI_MODEL_UPDATE';
const PERM_DELETE = 'SYSTEM_AI_MODEL_DELETE';

interface AiModelDto {
  label?: string;
  baseUrl?: string;
  modelId?: string;
  apiKey?: string;
  enabled?: boolean;
}

function requireBaseUrl(value: string | undefined): string {
  const url = normalizeBaseUrl(value ?? '');
  if (!url) {
    throw new BadRequestException(
      'Base URL không hợp lệ (vd https://ai.vienthongact.vn/api/v1)',
    );
  }
  return url;
}

@ApiTags('ai-models')
@ApiBearerAuth()
@Controller('ai-models')
export class AiModelsController {
  constructor(private readonly aiModelsService: AiModelsService) {}

  @Get('available')
  @RequireAms()
  @ApiOperation({
    summary: 'Đã có AI nội bộ đang bật cho OCR chưa (mọi người dùng đăng nhập)',
  })
  async available() {
    const active = await this.aiModelsService.getActive();
    return { available: !!active, label: active?.label ?? null };
  }

  @Get()
  @RequireAms(PERM_VIEW)
  @ApiOperation({ summary: 'Danh sách cấu hình AI nội bộ (API key được che)' })
  async list() {
    return (await this.aiModelsService.list()).map(toPublicAiModelConfig);
  }

  @Post()
  @RequireAms(PERM_INSERT)
  @ApiOperation({ summary: 'Khai báo 1 cấu hình AI nội bộ' })
  async create(@Body() dto: AiModelDto) {
    if (!dto.label?.trim())
      throw new BadRequestException('Cần nhập tên hiển thị');
    if (!dto.modelId?.trim()) throw new BadRequestException('Cần nhập model');
    if (!dto.apiKey?.trim()) throw new BadRequestException('Cần nhập API key');

    const created = await this.aiModelsService.create({
      label: dto.label.trim(),
      provider: 'local',
      baseUrl: requireBaseUrl(dto.baseUrl),
      modelId: dto.modelId.trim(),
      apiKey: dto.apiKey.trim(),
      enabled: dto.enabled ?? true,
    });
    return toPublicAiModelConfig(created);
  }

  @Put(':id')
  @RequireAms(PERM_UPDATE)
  @ApiOperation({ summary: 'Sửa 1 cấu hình AI nội bộ' })
  async update(@Param('id') id: string, @Body() dto: AiModelDto) {
    const updated = await this.aiModelsService.update(id, {
      ...(dto.label !== undefined && { label: dto.label.trim() }),
      ...(dto.baseUrl !== undefined && {
        baseUrl: requireBaseUrl(dto.baseUrl),
      }),
      ...(dto.modelId !== undefined && { modelId: dto.modelId.trim() }),
      ...(dto.apiKey !== undefined && { apiKey: dto.apiKey.trim() }),
      ...(dto.enabled !== undefined && { enabled: dto.enabled }),
    });
    return toPublicAiModelConfig(updated);
  }

  @Delete(':id')
  @RequireAms(PERM_DELETE)
  @ApiOperation({ summary: 'Xoá 1 cấu hình AI nội bộ' })
  async remove(@Param('id') id: string) {
    await this.aiModelsService.remove(id);
    return { success: true };
  }

  @Post(':id/test')
  @RequireAms(PERM_UPDATE)
  @ApiOperation({
    summary: 'Thử kết nối máy chủ AI nội bộ (địa chỉ + API key + model)',
  })
  async test(@Param('id') id: string) {
    return testConverterConnection(await this.aiModelsService.getById(id));
  }
}
