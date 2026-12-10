import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AmsAuthService } from './ams-auth.service';
import { AmsAuthGuard } from './ams-auth.guard';

// Guard toan cuc nhung chi co tac dung voi route gan @RequireAms(...).
@Global()
@Module({
  providers: [AmsAuthService, { provide: APP_GUARD, useClass: AmsAuthGuard }],
  exports: [AmsAuthService],
})
export class AuthModule {}
