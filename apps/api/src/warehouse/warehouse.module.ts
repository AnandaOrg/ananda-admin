import { Module } from '@nestjs/common';
import { WarehouseController } from './warehouse.controller';
import { WarehouseService } from './warehouse.service';
import { WarehousesController } from './warehouses.controller';
import { WarehousesService } from './warehouses.service';

@Module({ controllers: [WarehousesController, WarehouseController], providers: [WarehouseService, WarehousesService] })
export class WarehouseModule {}
