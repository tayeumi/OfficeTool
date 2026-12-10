import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AmsAuthService } from './ams-auth.service';

const AMS_PERMS_KEY = 'amsPermissions';

/**
 * Bat buoc dang nhap AMS. Truyen ma quyen thi can co IT NHAT 1 trong so do
 * (vd @RequireAms('SYSTEM_AI_MODEL_UPDATE')); khong truyen = chi can dang nhap.
 */
export const RequireAms = (...permissions: string[]) =>
  SetMetadata(AMS_PERMS_KEY, permissions);

@Injectable()
export class AmsAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AmsAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permissions = this.reflector.getAllAndOverride<string[] | undefined>(
      AMS_PERMS_KEY,
      [context.getHandler(), context.getClass()],
    );
    // Route khong gan @RequireAms -> giu nguyen nhu cu (cac cong cu PDF/anh
    // khong goi AI van mo).
    if (permissions === undefined) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const user = await this.auth.authenticate(req.header('authorization'));
    this.auth.assertPermission(user, permissions);
    return true;
  }
}
