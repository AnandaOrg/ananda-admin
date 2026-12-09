import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { WarehouseContractInput, WarehouseInput } from '@ananda/shared';
import { InjectDb, type Db } from '../db/db.module';
import { documents, stockMovements, users, warehouses } from '../db/schema';
import { AuditService } from '../core/audit.service';
import { FilesService } from '../core/files.service';
import type { AuthContext } from '../common/context';
import { ownWarehouse } from '../core/scope';

type UploadedFile = { buffer: Buffer; originalname: string; mimetype: string };

/**
 * The places stock is kept (9 Dec 2026): the main warehouse and any others. Stock figures per warehouse
 * come from StockService; this service holds the warehouse itself, its contact and its signed contract.
 */
@Injectable()
export class WarehousesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  /** Every warehouse, main first, with the units stored there (for "All stock is here today" / "Nothing stored here yet"). */
  async list(auth: AuthContext) {
    const [rows, stored, contracts] = await Promise.all([
      this.db.select().from(warehouses).orderBy(desc(warehouses.isMain), asc(warehouses.createdAt)),
      this.db
        .select({ warehouseId: stockMovements.warehouseId, units: sql<number>`coalesce(sum(${stockMovements.units}), 0)::int` })
        .from(stockMovements)
        .where(isNull(stockMovements.eventId))
        .groupBy(stockMovements.warehouseId),
      // Only Admins and Finance see the contract; the warehouse team sees the name, address and contact.
      auth.perms.scope === 'all'
        ? this.db
            .select({ id: documents.id, warehouseId: documents.warehouseId, fileName: documents.fileName, createdAt: documents.createdAt, by: users.name })
            .from(documents)
            .leftJoin(users, eq(users.id, documents.createdById))
            .where(and(sql`${documents.warehouseId} is not null`, isNull(documents.supersededById)))
            .orderBy(desc(documents.createdAt))
        : Promise.resolve([]),
    ]);
    const all = auth.perms.scope === 'all';
    const own = ownWarehouse(auth);
    return rows.filter((w) => !own || w.id === own).map((w) => {
      const contract = contracts.find((c) => c.warehouseId === w.id) ?? null;
      return {
        id: w.id,
        name: w.name,
        isMain: w.isMain,
        operator: w.operator,
        address: w.address,
        contactName: w.contactName,
        contactPhone: w.contactPhone,
        usedFor: w.usedFor,
        units: Math.max(0, Number(stored.find((s) => s.warehouseId === w.id)?.units ?? 0)),
        ...(all
          ? {
              contract: contract ? { documentId: contract.id, fileName: contract.fileName, uploadedAt: contract.createdAt, uploadedBy: contract.by, signedOn: w.contractSignedOn, renewsOn: w.contractRenewsOn, fees: w.contractFees } : null,
            }
          : {}),
      };
    });
  }

  private onlyAdmins(auth: AuthContext) {
    if (auth.perms.scope !== 'all') throw new ForbiddenException({ message: 'Only an admin can change warehouses' });
  }

  async create(auth: AuthContext, input: WarehouseInput) {
    this.onlyAdmins(auth);
    return this.db.transaction(async (tx) => {
      const [taken] = await tx.select({ id: warehouses.id }).from(warehouses).where(sql`lower(${warehouses.name}) = lower(${input.name})`);
      if (taken) throw new BadRequestException({ message: 'Check the highlighted fields', fields: { name: 'There is already a warehouse with this name' } });
      const [row] = await tx
        .insert(warehouses)
        .values({ name: input.name, operator: input.operator, address: input.address, contactName: input.contactName, contactPhone: input.contactPhone, usedFor: input.usedFor || null, createdById: auth.user.id })
        .returning();
      await this.audit.log(auth, { category: 'stock', action: 'warehouse_added', recordType: 'warehouse', recordId: row.id, recordLabel: row.name, meta: { operator: row.operator, address: row.address, contactName: row.contactName } }, tx);
      return { id: row.id };
    });
  }

  /** Upload (or replace) the signed storage contract. The previous one is kept, marked as replaced. */
  async uploadContract(auth: AuthContext, id: string, file: UploadedFile | undefined, input: WarehouseContractInput) {
    this.onlyAdmins(auth);
    if (!file) throw new BadRequestException({ message: 'Choose the signed contract', fields: { file: 'Choose the signed contract (PDF)' } });
    if (!this.files.isAllowed(file.mimetype)) throw new BadRequestException({ message: 'Upload a PDF or a photo', fields: { file: 'Upload a PDF or a photo (JPG, PNG, HEIC)' } });
    if (input.signedOn && input.renewsOn && input.renewsOn < input.signedOn) throw new BadRequestException({ message: 'Check the highlighted fields', fields: { renewsOn: 'The renewal date is before the signing date' } });
    const saved = await this.files.save(file);
    return this.db.transaction(async (tx) => {
      const [w] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).for('update');
      if (!w) throw new NotFoundException({ message: 'Warehouse not found' });
      const [doc] = await tx
        .insert(documents)
        .values({ type: 'upload', warehouseId: id, label: 'Storage contract', filePath: saved.path, fileName: saved.name, mimeType: saved.mime, createdById: auth.user.id })
        .returning({ id: documents.id });
      await tx
        .update(documents)
        .set({ supersededById: doc.id })
        .where(and(eq(documents.warehouseId, id), isNull(documents.supersededById), sql`${documents.id} <> ${doc.id}`));
      await tx
        .update(warehouses)
        .set({ contractSignedOn: input.signedOn ?? w.contractSignedOn, contractRenewsOn: input.renewsOn ?? w.contractRenewsOn, contractFees: input.fees || w.contractFees })
        .where(eq(warehouses.id, id));
      await this.audit.log(auth, { category: 'documents', action: 'warehouse_contract_uploaded', recordType: 'warehouse', recordId: id, recordLabel: w.name, meta: { documentId: doc.id, fileName: saved.name, signedOn: input.signedOn ?? null, renewsOn: input.renewsOn ?? null } }, tx);
      return { id: doc.id };
    });
  }
}
