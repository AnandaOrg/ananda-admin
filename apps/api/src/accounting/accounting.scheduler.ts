import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AccountingService } from './accounting.service';

/** Local and Docker: the daily Smetni check on an in-process timer (Vercel calls /api/cron/accounting). */
@Injectable()
export class AccountingScheduler {
  private readonly log = new Logger(AccountingScheduler.name);

  constructor(private readonly accounting: AccountingService) {}

  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async run() {
    const { reminded } = await this.accounting.remindStuck();
    if (reminded) this.log.log(`Reminded about ${reminded} invoices not in Smetni`);
  }
}
