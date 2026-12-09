import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { warehouseContractSchema, warehouseSchema } from '@ananda/shared';
import { Access, Auth, type AuthContext } from '../common/context';
import { ZodPipe } from '../common/zod.pipe';
import { MAX_UPLOAD_BYTES } from '../core/files.service';
import { JsonBodyPipe } from '../purchasing/purchasing.schemas';
import { WarehousesService } from './warehouses.service';

const uuid = new ParseUUIDPipe();

/** The warehouses themselves (9 Dec 2026): listed wherever stock is split by warehouse; Admins add them. */
@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Access('view', 'inventory', 'warehouse', 'purchasing', 'events')
  @Get()
  list(@Auth() auth: AuthContext) {
    return this.warehouses.list(auth);
  }

  @Access('edit', 'inventory', 'warehouse')
  @Post()
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(warehouseSchema)) body: z.infer<typeof warehouseSchema>) {
    return this.warehouses.create(auth, body);
  }

  /** Multipart: file (the signed contract) and data (JSON: signedOn, renewsOn, fees). */
  @Access('edit', 'inventory', 'warehouse')
  @Post(':id/contract')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  contract(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new JsonBodyPipe(warehouseContractSchema)) body: z.infer<typeof warehouseContractSchema>, @UploadedFile() file?: Express.Multer.File) {
    return this.warehouses.uploadContract(auth, id, file, body);
  }
}
