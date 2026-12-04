import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { Access, Auth, Sensitive, type AuthContext } from '../common/context';
import { ZodPipe } from '../common/zod.pipe';
import { AccountingService } from './accounting.service';

const uuid = new ParseUUIDPipe();
const linkSchema = z.object({ smetniClientId: z.string().trim().max(64).nullable() });
const enteredSchema = z.object({ smetniNumber: z.string().trim().max(40).optional().nullable() });

/** Smetni (accounting). Issuing invoices stays on POST /orders/:id/invoice; these are the extras around it. */
@Controller('accounting')
export class AccountingController {
  constructor(private readonly accounting: AccountingService) {}

  /** Settings: is Smetni connected (calls Smetni). */
  @Access('view', 'settings')
  @Get('status')
  status() {
    return this.accounting.status();
  }

  /** Customer card: link to a client that already exists in Smetni, or remove the link (null). */
  @Sensitive('issue_invoices')
  @Post('customers/:id/link')
  @HttpCode(200)
  link(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(linkSchema)) body: z.infer<typeof linkSchema>) {
    return this.accounting.linkCustomer(auth, id, body.smetniClientId);
  }

  /** Order: Smetni lost the invoice it made (deleted there). Send it as a new invoice next time. */
  @Sensitive('issue_invoices')
  @Post('invoices/:orderId/new-key')
  @HttpCode(200)
  newKey(@Auth() auth: AuthContext, @Param('orderId', uuid) orderId: string) {
    return this.accounting.newInvoiceKey(auth, orderId);
  }

  /** Order: the credit note was entered in Smetni by hand. */
  @Sensitive('issue_invoices')
  @Post('credit-notes/:documentId/entered')
  @HttpCode(200)
  entered(@Auth() auth: AuthContext, @Param('documentId', uuid) documentId: string, @Body(new ZodPipe(enteredSchema)) body: z.infer<typeof enteredSchema>) {
    return this.accounting.creditNoteEntered(auth, documentId, body.smetniNumber);
  }
}
