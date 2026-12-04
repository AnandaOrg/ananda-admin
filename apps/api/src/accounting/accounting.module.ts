import { Global, Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { AccountingScheduler } from './accounting.scheduler';

/** Global so Orders and the cron jobs reach Smetni through one service. */
@Global()
@Module({ controllers: [AccountingController], providers: [AccountingService, AccountingScheduler], exports: [AccountingService] })
export class AccountingModule {}
