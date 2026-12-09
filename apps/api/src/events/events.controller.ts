import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { eventAddBrokerSchema, eventAnswerSchema, eventRemoveBrokerSchema, eventSchema, eventStockSchema } from '@ananda/shared';
import { Access, Auth, type AuthContext } from '../common/context';
import { ZodPipe } from '../common/zod.pipe';
import { EventsService } from './events.service';
import { eventSaleSchema, type EventSaleInput } from './events.schemas';

const uuid = new ParseUUIDPipe();

/** Events & festivals (PRD §5.9). Admins edit; Brokers see the events they are invited to. */
@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Access('view', 'events')
  @Get()
  list(@Auth() auth: AuthContext) {
    return this.events.list(auth);
  }

  @Access('view', 'events')
  @Get(':id')
  detail(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.events.detail(auth, id);
  }

  @Access('edit', 'events')
  @Post()
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(eventSchema)) body: z.infer<typeof eventSchema>) {
    return this.events.create(auth, body);
  }

  @Access('edit', 'events')
  @Post(':id/stock')
  @HttpCode(200)
  stock(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(eventStockSchema)) body: z.infer<typeof eventStockSchema>) {
    return this.events.moveStock(auth, id, body.direction, body.cartons, body.warehouseId);
  }

  @Access('edit', 'events')
  @Post(':id/sales')
  @HttpCode(200)
  sale(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(eventSaleSchema)) body: EventSaleInput) {
    return this.events.recordSale(auth, id, body.brokerId, body.cartons, body.amountNetCents);
  }

  @Access('edit', 'events')
  @Post(':id/brokers')
  @HttpCode(200)
  addBroker(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(eventAddBrokerSchema)) body: z.infer<typeof eventAddBrokerSchema>) {
    return this.events.addBroker(auth, id, body.brokerId);
  }

  /** Body: { message? } for the broker's notification. */
  @Access('edit', 'events')
  @Post(':id/brokers/:brokerId/remove')
  @HttpCode(200)
  removeBroker(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Param('brokerId', uuid) brokerId: string, @Body(new ZodPipe(eventRemoveBrokerSchema)) body: z.infer<typeof eventRemoveBrokerSchema>) {
    return this.events.removeBroker(auth, id, brokerId, body.message);
  }

  /** A broker accepts or declines their invitation. */
  @Access('view', 'events')
  @Post(':id/answer')
  @HttpCode(200)
  answer(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(eventAnswerSchema)) body: z.infer<typeof eventAnswerSchema>) {
    return this.events.answer(auth, id, body.accept);
  }
}
