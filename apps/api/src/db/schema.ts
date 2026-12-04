/**
 * sortirapp database schema (ICT-8).
 *
 * Rules: uuidv7() primary keys (PostgreSQL 18+), weights as numeric(12,2),
 * timestamps as timestamptz. ERP ids (iDempiere *_ID) are stored as integer columns
 * named erp_* or *_id next to a readable name snapshot taken at save time.
 *
 * Objects drizzle-kit cannot express live in custom migrations:
 *   0000_turus_code_fn   next_turus_code() + turus_code_counter (TRS-YYYYMMDD-nnnn)
 *   0002_db_guards       audit_log append-only trigger
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  inet,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

const pk = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);

/** Weight in kg, 2 decimals. Returned as string by node-postgres to keep precision. */
const kg = (name: string) => numeric(name, { precision: 12, scale: 2 });

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

const timestamps = {
  createdAt: tstz('created_at').notNull().defaultNow(),
  updatedAt: tstz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const userRole = pgEnum('user_role', ['admin', 'operator']);

/**
 * waiting   saved by the operator, weighing not finished in the ERP yet
 * ready     weighing finished (ready_at set), queued in erp_outbox
 * posted    PR created in iDempiere (pr_no set)
 * cancelled cancelled before posting; frees the nota for a new turus
 */
export const turusStatus = pgEnum('turus_status', ['waiting', 'ready', 'posted', 'cancelled']);

/** Decides the selisih rule (ICT-12). Set by the readiness job from the ERP product category. */
export const productType = pgEnum('product_type', ['gabah', 'non_gabah']);

/**
 * pending      waiting to be posted (also: waiting for an ERP account or product category)
 * processing   claimed by the worker; the request may be on its way to the ERP
 * posted       PR created (pr_no set)
 * failed       the ERP refused it clearly; retried with backoff
 * needs_check  outcome unknown (timeout, crash mid-post): never resent automatically,
 *              an admin checks iDempiere first (ICT-12 decision 2026-12-03)
 * dead         gave up (too many attempts, or a PR line would be <= 0 kg)
 */
export const outboxStatus = pgEnum('outbox_status', [
  'pending',
  'processing',
  'posted',
  'failed',
  'needs_check',
  'dead',
]);

export const erpEnvironment = pgEnum('erp_environment', ['staging', 'production']);

// ---------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------

export const sites = pgTable(
  'sites',
  {
    id: pk(),
    /** Short code, e.g. BPR1. */
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    /** iDempiere AD_Org_ID, e.g. 1000003 for BPR 1. */
    erpOrgId: integer('erp_org_id').notNull().unique(),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [check('sites_code_format', sql`${t.code} ~ '^[A-Z0-9_-]+$'`)],
);

export const appUsers = pgTable(
  'app_users',
  {
    id: pk(),
    /** Clerk user id (user_...). Mirrored by the Clerk webhook (ICT-9). */
    clerkUserId: text('clerk_user_id').notNull().unique(),
    nik: text('nik').unique(),
    name: text('name').notNull(),
    email: text('email'),
    role: userRole('role').notNull().default('operator'),
    homeSiteId: uuid('home_site_id').references(() => sites.id, { onDelete: 'restrict' }),
    isActive: boolean('is_active').notNull().default(true),
    lastSyncedAt: tstz('last_synced_at'),
    ...timestamps,
  },
  (t) => [index('app_users_home_site_idx').on(t.homeSiteId)],
);

export const terminals = pgTable(
  'terminals',
  {
    id: pk(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'restrict' }),
    /** Terminal code, unique within a site, e.g. T01. */
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** User currently working at this terminal. Null when free. */
    assignedUserId: uuid('assigned_user_id').references(() => appUsers.id, {
      onDelete: 'set null',
    }),
    assignedAt: tstz('assigned_at'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    unique('terminals_site_code_uq').on(t.siteId, t.code),
    index('terminals_assigned_user_idx').on(t.assignedUserId),
    check(
      'terminals_assignment_consistent',
      sql`(${t.assignedUserId} IS NULL) = (${t.assignedAt} IS NULL)`,
    ),
  ],
);

/**
 * iDempiere login per site and environment (ICT-24). The password is AES-256-GCM
 * encrypted with ERP_CRED_MASTER_KEY from the environment; it is never stored in clear.
 */
export const erpAccounts = pgTable(
  'erp_accounts',
  {
    id: pk(),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'restrict' }),
    environment: erpEnvironment('environment').notNull(),
    erpUsername: text('erp_username').notNull(),
    erpPasswordEnc: bytea('erp_password_enc'),
    erpPasswordIv: bytea('erp_password_iv'),
    erpPasswordTag: bytea('erp_password_tag'),
    keyVersion: smallint('key_version').notNull().default(1),
    clientId: integer('client_id').notNull(),
    roleId: integer('role_id').notNull(),
    orgId: integer('org_id').notNull(),
    warehouseId: integer('warehouse_id'),
    lang: text('lang').notNull().default('en_US'),
    isActive: boolean('is_active').notNull().default(true),
    lastVerifiedAt: tstz('last_verified_at'),
    lastVerifyResult: text('last_verify_result'),
    updatedBy: uuid('updated_by').references(() => appUsers.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    unique('erp_accounts_site_env_uq').on(t.siteId, t.environment),
    check(
      'erp_accounts_password_parts',
      sql`(${t.erpPasswordEnc} IS NULL AND ${t.erpPasswordIv} IS NULL AND ${t.erpPasswordTag} IS NULL)
       OR (${t.erpPasswordEnc} IS NOT NULL AND ${t.erpPasswordIv} IS NOT NULL AND ${t.erpPasswordTag} IS NOT NULL)`,
    ),
  ],
);

/** Replaces the legacy BprOps M_ProductERP join: ERP product -> category, refreshed from iDempiere. */
export const productCategoryCache = pgTable(
  'product_category_cache',
  {
    id: pk(),
    /** iDempiere M_Product_ID. */
    productId: integer('product_id').notNull().unique(),
    productValue: text('product_value'),
    productName: text('product_name').notNull(),
    /** iDempiere M_Product_Category_ID. */
    categoryId: integer('category_id').notNull(),
    categoryName: text('category_name').notNull(),
    /** Legacy rule: category name contains GABAH. */
    isGabah: boolean('is_gabah')
      .notNull()
      .generatedAlwaysAs(sql`upper(category_name) LIKE '%GABAH%'`),
    fetchedAt: tstz('fetched_at').notNull().defaultNow(),
  },
  (t) => [index('product_category_cache_category_idx').on(t.categoryId)],
);

// ---------------------------------------------------------------------------
// Turus (sack tally)
// ---------------------------------------------------------------------------

export const turusHeader = pgTable(
  'turus_header',
  {
    id: pk(),
    /** Human-readable code TRS-YYYYMMDD-nnnn (date in Asia/Jakarta), set by next_turus_code(). */
    code: text('code')
      .notNull()
      .unique()
      .default(sql`next_turus_code()`),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'restrict' }),
    terminalId: uuid('terminal_id').references(() => terminals.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => appUsers.id, { onDelete: 'restrict' }),

    // Nota timbang (weigh ticket) from the ERP
    /** iDempiere BPR_Timbangan_ID. */
    notaId: bigint('nota_id', { mode: 'number' }).notNull(),
    notaNo: text('nota_no').notNull(),
    antrianNo: text('antrian_no'),

    // Delivery
    /** iDempiere C_BPartner_ID. */
    supplierId: integer('supplier_id').notNull(),
    supplierName: text('supplier_name').notNull(),
    /** iDempiere M_Warehouse_ID. */
    warehouseId: integer('warehouse_id').notNull(),
    warehouseName: text('warehouse_name').notNull(),
    rombongan: text('rombongan'),
    truckType: text('truck_type'),
    truckPlate: text('truck_plate'),

    // Weights
    /** Default kg per sack chosen on the delivery form. Required, > 0. */
    kgPerSack: kg('kg_per_sack').notNull(),
    totalSacks: integer('total_sacks').notNull().default(0),
    /** Counted total = sum of turus_detail.weight_kg. */
    totalKg: kg('total_kg').notNull().default('0'),
    /** Weighbridge netto from the ERP. Null until weighing is finished. */
    nettoKg: kg('netto_kg'),
    /** Counted total - netto. Null until netto is known. */
    selisihKg: kg('selisih_kg'),
    zakTolak: integer('zak_tolak').notNull().default(0),

    // Workflow
    productType: productType('product_type'),
    status: turusStatus('status').notNull().default('waiting'),
    readyAt: tstz('ready_at'),
    /** iDempiere M_Requisition document number and id. */
    prNo: text('pr_no'),
    prId: integer('pr_id'),
    postedAt: tstz('posted_at'),
    cancelledAt: tstz('cancelled_at'),
    cancelledBy: uuid('cancelled_by').references(() => appUsers.id, { onDelete: 'restrict' }),
    cancelReason: text('cancel_reason'),
    ...timestamps,
  },
  (t) => [
    // ICT-23: one active turus per nota, even when two terminals save at the same moment.
    uniqueIndex('turus_header_active_nota_uq')
      .on(t.siteId, t.notaId)
      .where(sql`${t.status} <> 'cancelled'`),
    index('turus_header_site_status_idx').on(t.siteId, t.status),
    index('turus_header_terminal_created_idx').on(t.terminalId, t.createdAt),
    index('turus_header_created_at_idx').on(t.createdAt),
    check('turus_header_kg_per_sack_positive', sql`${t.kgPerSack} > 0`),
    check('turus_header_total_sacks_nonneg', sql`${t.totalSacks} >= 0`),
    check('turus_header_total_kg_nonneg', sql`${t.totalKg} >= 0`),
    check('turus_header_netto_nonneg', sql`${t.nettoKg} IS NULL OR ${t.nettoKg} >= 0`),
    check('turus_header_zak_tolak_nonneg', sql`${t.zakTolak} >= 0`),
    check(
      'turus_header_ready_has_ready_at',
      sql`${t.status} <> 'ready' OR ${t.readyAt} IS NOT NULL`,
    ),
    check(
      'turus_header_posted_has_pr',
      sql`${t.status} <> 'posted' OR (${t.prNo} IS NOT NULL AND ${t.postedAt} IS NOT NULL)`,
    ),
    // A turus with a PR in the ERP can never be cancelled.
    check(
      'turus_header_cancel_rules',
      sql`${t.status} <> 'cancelled' OR (${t.cancelledAt} IS NOT NULL AND ${t.prNo} IS NULL)`,
    ),
  ],
);

export const turusDetail = pgTable(
  'turus_detail',
  {
    id: pk(),
    turusId: uuid('turus_id')
      .notNull()
      .references(() => turusHeader.id, { onDelete: 'cascade' }),
    lineNo: smallint('line_no').notNull(),
    /** iDempiere M_Product_ID of the sub-grade. */
    productId: integer('product_id').notNull(),
    productName: text('product_name').notNull(),
    /** iDempiere M_Product_ID of the parent product (gabah/beras category item). */
    parentProductId: integer('parent_product_id'),
    parentProductName: text('parent_product_name'),
    sackCount: integer('sack_count').notNull(),
    kgPerSack: kg('kg_per_sack').notNull(),
    weightKg: kg('weight_kg')
      .notNull()
      .generatedAlwaysAs(sql`(sack_count * kg_per_sack)::numeric(12,2)`),
    ...timestamps,
  },
  (t) => [
    unique('turus_detail_line_uq').on(t.turusId, t.lineNo),
    unique('turus_detail_product_uq').on(t.turusId, t.productId),
    check('turus_detail_sack_count_positive', sql`${t.sackCount} > 0`),
    check('turus_detail_kg_per_sack_positive', sql`${t.kgPerSack} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// ERP outbox (ICT-12) and audit (ICT-13)
// ---------------------------------------------------------------------------

export const erpOutbox = pgTable(
  'erp_outbox',
  {
    id: pk(),
    /** One PR per turus (ICT-23). */
    turusId: uuid('turus_id')
      .notNull()
      .unique()
      .references(() => turusHeader.id, { onDelete: 'restrict' }),
    siteId: uuid('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'restrict' }),
    status: outboxStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: tstz('next_attempt_at').notNull().defaultNow(),
    lockedAt: tstz('locked_at'),
    lockedBy: text('locked_by'),
    /** Request sent to createPRBahanBaku, kept for troubleshooting. */
    payload: jsonb('payload'),
    lastError: text('last_error'),
    lastErrorAt: tstz('last_error_at'),
    prNo: text('pr_no'),
    prId: integer('pr_id'),
    postedAt: tstz('posted_at'),
    ...timestamps,
  },
  (t) => [
    index('erp_outbox_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} IN ('pending', 'failed')`),
    index('erp_outbox_site_status_idx').on(t.siteId, t.status),
    check('erp_outbox_attempts_nonneg', sql`${t.attempts} >= 0`),
    check('erp_outbox_posted_has_pr', sql`${t.status} <> 'posted' OR ${t.prNo} IS NOT NULL`),
    check(
      'erp_outbox_lock_consistent',
      sql`${t.status} <> 'processing' OR ${t.lockedAt} IS NOT NULL`,
    ),
  ],
);

/** Append-only (enforced by trigger in migration 0002). Never store passwords here. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: pk(),
    occurredAt: tstz('occurred_at').notNull().defaultNow(),
    actorUserId: uuid('actor_user_id').references(() => appUsers.id, { onDelete: 'set null' }),
    /** Kept even if the app user row is removed. 'system' for jobs. */
    actorClerkId: text('actor_clerk_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    /** { field: { from, to } } or other structured detail. */
    changes: jsonb('changes'),
    ip: inet('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('audit_log_entity_idx').on(t.entityType, t.entityId),
    index('audit_log_occurred_at_idx').on(t.occurredAt),
    index('audit_log_actor_idx').on(t.actorUserId),
  ],
);
