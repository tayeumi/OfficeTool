import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';

// Xac thuc bang phien dang nhap AMS (2026-12-10). OfficeTool khong co user
// rieng: web gui kem "Authorization: Bearer <AccessToken AMS>", OfficeTool
// hoi lai AMS "Systems/Permissions/Me" bang chinh token do de biet nguoi goi
// la ai va co nhung quyen gi. Dung lai bo quyen AMS da co
// (SYSTEM_AI_MODEL_VIEW/INSERT/UPDATE/DELETE) - phan quyen o 1 cho duy nhat.
//
// O_RESULT cua AMS: 1 = OK, -2..-5 = het phien / chua dang nhap (cung quy
// uoc isSessionExpired o web) -> tra HTTP 401 de web tu lam moi token roi
// goi lai (attachBearerAuthInterceptors).

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 500;

export interface AmsUser {
  permissions: Set<string>;
}

interface PermissionsMeResponse {
  O_RESULT?: number;
  O_DATATABLE?: { PERM_CODE?: string }[] | null;
}

@Injectable()
export class AmsAuthService {
  private readonly logger = new Logger(AmsAuthService.name);
  private readonly apiUrl: string;
  private readonly cache = new Map<string, { user: AmsUser; exp: number }>();

  constructor(config: ConfigService) {
    const url = config.get<string>('ams.apiUrl') ?? '';
    this.apiUrl = url.endsWith('/') ? url : `${url}/`;
  }

  /** Nguoi goi da dang nhap AMS (token hop le) - nem 401 neu khong. */
  async authenticate(authorization: string | undefined): Promise<AmsUser> {
    const token = /^Bearer\s+(.+)$/i.exec(authorization ?? '')?.[1]?.trim();
    if (!token) throw new UnauthorizedException('Cần đăng nhập AMS');

    const key = createHash('sha256').update(token).digest('hex');
    const cached = this.cache.get(key);
    if (cached && cached.exp > Date.now()) return cached.user;

    const user = await this.fetchUser(token);
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    this.cache.set(key, { user, exp: Date.now() + CACHE_TTL_MS });
    return user;
  }

  /** Can co it nhat 1 trong cac ma quyen - nem 403 neu khong. */
  assertPermission(user: AmsUser, codes: string[]): void {
    if (codes.length === 0) return;
    if (!codes.some((c) => user.permissions.has(c.toUpperCase()))) {
      throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này');
    }
  }

  private async fetchUser(token: string): Promise<AmsUser> {
    let res: Response;
    try {
      res = await fetch(`${this.apiUrl}Systems/Permissions/Me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      this.logger.error(`Khong goi duoc AMS: ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        'Không kiểm tra được đăng nhập (không kết nối được AMS)',
      );
    }

    if (res.status === 401)
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn');
    if (!res.ok) {
      this.logger.error(`AMS Permissions/Me HTTP ${res.status}`);
      throw new ServiceUnavailableException('Không kiểm tra được đăng nhập');
    }

    const body = (await res.json().catch(() => ({}))) as PermissionsMeResponse;
    const result = Number(body.O_RESULT);
    if (result < -1 && result > -6) {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn');
    }
    if (result !== 1) {
      // Loi phia AMS (DB...) - KHONG tra 401 (web se tuong het phien va day
      // nguoi dung ra trang dang nhap).
      this.logger.error(`AMS Permissions/Me O_RESULT=${body.O_RESULT}`);
      throw new ServiceUnavailableException(
        'Không kiểm tra được quyền (AMS lỗi)',
      );
    }

    const permissions = new Set(
      (body.O_DATATABLE ?? [])
        .map((p) =>
          String(p?.PERM_CODE ?? '')
            .trim()
            .toUpperCase(),
        )
        .filter(Boolean),
    );
    return { permissions };
  }
}
