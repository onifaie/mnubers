import { BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { Transaction } from 'kysely';
import type { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';
import type { DB as Schema } from '../../db/types';
import { BundleInput, BundleUpdate, ProductInput, ProductUpdate } from './schemas';

type Trx = Transaction<Schema>;
type ProductFields = Partial<z.infer<typeof ProductInput>>;

/**
 * Salla products → what they grant. Activation in later phases reads only these
 * mappings (by Salla product id + variant id), never product names.
 */
@Controller()
export class ProductsController {
  constructor(@Inject(DB) private readonly db: Database, @Inject(AuditService) private readonly audit: AuditService) {}

  @Get('products')
  @Requires('products.read')
  async list(@Query('archived') archived?: string) {
    return this.db.selectFrom('products as pr')
      .leftJoin('product_service_mappings as m', 'm.product_id', 'pr.id')
      .leftJoin('services as s', 's.id', 'm.service_id')
      .leftJoin('plans as p', 'p.id', 'm.plan_id')
      .leftJoin('bundle_products as b', 'b.product_id', 'pr.id')
      .selectAll('pr')
      .select(['m.service_id', 'm.plan_id', 's.display_name as service_name', 's.type as service_type', 'p.name as plan_name', 'p.price as plan_price', 'b.id as bundle_id', 'b.name as bundle_name'])
      .$if(archived !== 'true', (q) => q.where('pr.archived_at', 'is', null))
      .orderBy('pr.created_at', 'desc')
      .execute();
  }

  @Post('products')
  @Requires('products.write')
  async create(@Body(new ZodPipe(ProductInput)) b: z.infer<typeof ProductInput>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      const plan = await this.planOf(trx, b.service_id, b.plan_id);
      const { service_id, plan_id, ...fields } = b;
      const product = await this.insertProduct(trx, { ...fields, expected_price: fields.expected_price ?? Number(plan.price), currency: fields.currency ?? plan.currency }, 'single');
      await trx.insertInto('product_service_mappings').values({ product_id: product.id, service_id, plan_id }).execute();
      await this.audit.log({ admin, action: 'product.create', entityType: 'product', entityId: product.id, after: b, req }, trx);
      return { ...product, service_id, plan_id };
    });
  }

  @Patch('products/:id')
  @Requires('products.write')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ProductUpdate)) b: z.infer<typeof ProductUpdate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('products as pr').leftJoin('product_service_mappings as m', 'm.product_id', 'pr.id')
        .selectAll('pr').select(['m.service_id', 'm.plan_id']).where('pr.id', '=', id).forUpdate('pr').executeTakeFirst();
      if (!before) throw new NotFoundException('المنتج غير موجود');
      if (before.kind !== 'single') throw new BadRequestException('عدّل الباقة الشاملة من صفحة الباقات الشاملة');
      const { service_id, plan_id, ...fields } = b;
      if (service_id || plan_id) {
        const sid = service_id ?? before.service_id!;
        const pid = plan_id ?? before.plan_id!;
        await this.planOf(trx, sid, pid);
        await trx.updateTable('product_service_mappings').set({ service_id: sid, plan_id: pid }).where('product_id', '=', id).execute();
      }
      const product = await this.updateProduct(trx, id, fields, before.expected_price);
      await this.audit.log({ admin, action: 'product.update', entityType: 'product', entityId: id, before, after: b, req }, trx);
      return product;
    });
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  @Requires('products.write')
  async archive(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const r = await this.db.updateTable('products').set({ archived_at: new Date(), is_active: false, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirst();
    if (!r) throw new NotFoundException('المنتج غير موجود');
    await this.audit.log({ admin, action: 'product.archive', entityType: 'product', entityId: id, req });
    return r;
  }

  // ---------- Bundles ----------

  @Get('bundles')
  @Requires('products.read')
  async bundles() {
    const bundles = await this.db.selectFrom('bundle_products as b').innerJoin('products as pr', 'pr.id', 'b.product_id')
      .select(['b.id', 'b.name', 'b.description', 'b.is_active', 'b.sort_order', 'b.archived_at', 'b.product_id',
        'pr.salla_product_id', 'pr.salla_variant_id', 'pr.salla_url', 'pr.expected_price', 'pr.currency', 'pr.allow_coupons', 'pr.min_paid_amount', 'pr.price_includes_vat'])
      .where('b.archived_at', 'is', null).orderBy('b.sort_order').execute();
    if (!bundles.length) return [];
    const items = await this.db.selectFrom('bundle_items as i').innerJoin('services as s', 's.id', 'i.service_id').innerJoin('plans as p', 'p.id', 'i.plan_id')
      .select(['i.id', 'i.bundle_id', 'i.service_id', 'i.plan_id', 'i.override_duration_value', 'i.override_duration_unit', 's.display_name as service_name', 's.type as service_type', 'p.name as plan_name', 'p.duration_value', 'p.duration_unit'])
      .where('i.bundle_id', 'in', bundles.map((b) => b.id)).execute();
    return bundles.map((b) => ({ ...b, items: items.filter((i) => i.bundle_id === b.id) }));
  }

  @Post('bundles')
  @Requires('products.write')
  async createBundle(@Body(new ZodPipe(BundleInput)) b: z.infer<typeof BundleInput>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      await this.checkItems(trx, b.items);
      const product = await this.insertProduct(trx, { ...b.product, name_snapshot: b.product.name_snapshot ?? b.name }, 'bundle');
      const bundle = await trx.insertInto('bundle_products').values({ product_id: product.id, name: b.name, description: b.description ?? null, sort_order: b.sort_order, is_active: b.is_active }).returningAll().executeTakeFirstOrThrow();
      await trx.insertInto('bundle_items').values(b.items.map((i) => ({ ...i, bundle_id: bundle.id }))).execute();
      await this.audit.log({ admin, action: 'bundle.create', entityType: 'bundle', entityId: bundle.id, after: b, req }, trx);
      return bundle;
    });
  }

  /** Changing items affects future purchases only; subscriptions already granted keep their own rows. */
  @Patch('bundles/:id')
  @Requires('products.write')
  async updateBundle(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(BundleUpdate)) b: z.infer<typeof BundleUpdate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('bundle_products').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw new NotFoundException('الباقة الشاملة غير موجودة');
      const { product, items, ...fields } = b;
      if (Object.keys(fields).length) await trx.updateTable('bundle_products').set(fields).where('id', '=', id).execute();
      if (product) {
        const cur = await trx.selectFrom('products').select('expected_price').where('id', '=', before.product_id).executeTakeFirstOrThrow();
        await this.updateProduct(trx, before.product_id, product, cur.expected_price);
      }
      if (items) {
        await this.checkItems(trx, items);
        await trx.deleteFrom('bundle_items').where('bundle_id', '=', id).execute();
        await trx.insertInto('bundle_items').values(items.map((i) => ({ ...i, bundle_id: id }))).execute();
      }
      await this.audit.log({ admin, action: 'bundle.update', entityType: 'bundle', entityId: id, before, after: b, req }, trx);
      return trx.selectFrom('bundle_products').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    });
  }

  @Post('bundles/:id/archive')
  @HttpCode(200)
  @Requires('products.write')
  async archiveBundle(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      const b = await trx.updateTable('bundle_products').set({ archived_at: new Date(), is_active: false }).where('id', '=', id).returningAll().executeTakeFirst();
      if (!b) throw new NotFoundException('الباقة الشاملة غير موجودة');
      await trx.updateTable('products').set({ archived_at: new Date(), is_active: false }).where('id', '=', b.product_id).execute();
      await this.audit.log({ admin, action: 'bundle.archive', entityType: 'bundle', entityId: id, req }, trx);
      return b;
    });
  }

  // ---------- helpers ----------

  private async planOf(trx: Trx, serviceId: string, planId: string) {
    const plan = await trx.selectFrom('plans').selectAll().where('id', '=', planId).where('service_id', '=', serviceId).where('archived_at', 'is', null).executeTakeFirst();
    if (!plan) throw new BadRequestException('الباقة لا تتبع الخدمة المختارة أو مؤرشفة');
    return plan;
  }

  private async checkItems(trx: Trx, items: { service_id: string; plan_id: string }[]) {
    if (new Set(items.map((i) => i.service_id)).size !== items.length) throw new BadRequestException('كل خدمة تظهر مرة واحدة في الباقة الشاملة');
    for (const i of items) await this.planOf(trx, i.service_id, i.plan_id);
  }

  private checkPrices(expected: number, min: number | null | undefined) {
    if (min != null && min > expected) throw new BadRequestException('الحد الأدنى للمبلغ بعد الخصم أكبر من سعر المنتج');
  }

  private async insertProduct(trx: Trx, f: ProductFields & { expected_price: number }, kind: 'single' | 'bundle') {
    this.checkPrices(f.expected_price, f.min_paid_amount);
    return trx.insertInto('products').values({
      kind,
      salla_product_id: f.salla_product_id!,
      salla_variant_id: f.salla_variant_id ?? null,
      salla_url: f.salla_url ?? null,
      name_snapshot: f.name_snapshot ?? null,
      expected_price: f.expected_price.toFixed(2),
      currency: f.currency ?? 'SAR',
      price_includes_vat: f.price_includes_vat ?? true,
      allow_coupons: f.allow_coupons ?? false,
      min_paid_amount: f.min_paid_amount == null ? null : f.min_paid_amount.toFixed(2),
      is_active: f.is_active ?? true,
    }).returningAll().executeTakeFirstOrThrow();
  }

  private async updateProduct(trx: Trx, id: string, f: ProductFields, currentPrice: string) {
    this.checkPrices(f.expected_price ?? Number(currentPrice), f.min_paid_amount);
    const set: Record<string, unknown> = { ...f, updated_at: new Date() };
    if (f.expected_price !== undefined) set.expected_price = f.expected_price.toFixed(2);
    if (f.min_paid_amount != null) set.min_paid_amount = f.min_paid_amount.toFixed(2);
    return trx.updateTable('products').set(set).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  }
}
