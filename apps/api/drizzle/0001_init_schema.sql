CREATE TYPE "public"."erp_environment" AS ENUM('staging', 'production');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('pending', 'processing', 'posted', 'failed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."product_type" AS ENUM('gabah', 'non_gabah');--> statement-breakpoint
CREATE TYPE "public"."turus_status" AS ENUM('waiting', 'ready', 'posted', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'operator');--> statement-breakpoint
CREATE TABLE "app_users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"clerk_user_id" text NOT NULL,
	"nik" text,
	"name" text NOT NULL,
	"email" text,
	"role" "user_role" DEFAULT 'operator' NOT NULL,
	"home_site_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_users_clerk_user_id_unique" UNIQUE("clerk_user_id"),
	CONSTRAINT "app_users_nik_unique" UNIQUE("nik")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" uuid,
	"actor_clerk_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"site_id" uuid,
	"changes" jsonb,
	"ip" "inet",
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "erp_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"site_id" uuid NOT NULL,
	"environment" "erp_environment" NOT NULL,
	"erp_username" text NOT NULL,
	"erp_password_enc" "bytea",
	"erp_password_iv" "bytea",
	"erp_password_tag" "bytea",
	"key_version" smallint DEFAULT 1 NOT NULL,
	"client_id" integer NOT NULL,
	"role_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"warehouse_id" integer,
	"lang" text DEFAULT 'en_US' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_verified_at" timestamp with time zone,
	"last_verify_result" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erp_accounts_site_env_uq" UNIQUE("site_id","environment"),
	CONSTRAINT "erp_accounts_password_parts" CHECK (("erp_accounts"."erp_password_enc" IS NULL AND "erp_accounts"."erp_password_iv" IS NULL AND "erp_accounts"."erp_password_tag" IS NULL)
       OR ("erp_accounts"."erp_password_enc" IS NOT NULL AND "erp_accounts"."erp_password_iv" IS NOT NULL AND "erp_accounts"."erp_password_tag" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "erp_outbox" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"turus_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"status" "outbox_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"payload" jsonb,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"pr_no" text,
	"pr_id" integer,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erp_outbox_turus_id_unique" UNIQUE("turus_id"),
	CONSTRAINT "erp_outbox_attempts_nonneg" CHECK ("erp_outbox"."attempts" >= 0),
	CONSTRAINT "erp_outbox_posted_has_pr" CHECK ("erp_outbox"."status" <> 'posted' OR "erp_outbox"."pr_no" IS NOT NULL),
	CONSTRAINT "erp_outbox_lock_consistent" CHECK ("erp_outbox"."status" <> 'processing' OR "erp_outbox"."locked_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "product_category_cache" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"product_id" integer NOT NULL,
	"product_value" text,
	"product_name" text NOT NULL,
	"category_id" integer NOT NULL,
	"category_name" text NOT NULL,
	"is_gabah" boolean GENERATED ALWAYS AS (upper(category_name) LIKE '%GABAH%') STORED NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_category_cache_product_id_unique" UNIQUE("product_id")
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"erp_org_id" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sites_code_unique" UNIQUE("code"),
	CONSTRAINT "sites_erp_org_id_unique" UNIQUE("erp_org_id"),
	CONSTRAINT "sites_code_format" CHECK ("sites"."code" ~ '^[A-Z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "terminals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"site_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"assigned_user_id" uuid,
	"assigned_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminals_site_code_uq" UNIQUE("site_id","code"),
	CONSTRAINT "terminals_assignment_consistent" CHECK (("terminals"."assigned_user_id" IS NULL) = ("terminals"."assigned_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "turus_detail" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"turus_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"product_id" integer NOT NULL,
	"product_name" text NOT NULL,
	"parent_product_id" integer,
	"parent_product_name" text,
	"sack_count" integer NOT NULL,
	"kg_per_sack" numeric(12, 2) NOT NULL,
	"weight_kg" numeric(12, 2) GENERATED ALWAYS AS ((sack_count * kg_per_sack)::numeric(12,2)) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turus_detail_line_uq" UNIQUE("turus_id","line_no"),
	CONSTRAINT "turus_detail_product_uq" UNIQUE("turus_id","product_id"),
	CONSTRAINT "turus_detail_sack_count_positive" CHECK ("turus_detail"."sack_count" > 0),
	CONSTRAINT "turus_detail_kg_per_sack_positive" CHECK ("turus_detail"."kg_per_sack" > 0)
);
--> statement-breakpoint
CREATE TABLE "turus_header" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text DEFAULT next_turus_code() NOT NULL,
	"site_id" uuid NOT NULL,
	"terminal_id" uuid,
	"created_by" uuid NOT NULL,
	"nota_id" bigint NOT NULL,
	"nota_no" text NOT NULL,
	"antrian_no" text,
	"supplier_id" integer NOT NULL,
	"supplier_name" text NOT NULL,
	"warehouse_id" integer NOT NULL,
	"warehouse_name" text NOT NULL,
	"rombongan" text,
	"truck_type" text,
	"truck_plate" text,
	"kg_per_sack" numeric(12, 2) NOT NULL,
	"total_sacks" integer DEFAULT 0 NOT NULL,
	"total_kg" numeric(12, 2) DEFAULT '0' NOT NULL,
	"netto_kg" numeric(12, 2),
	"selisih_kg" numeric(12, 2),
	"zak_tolak" integer DEFAULT 0 NOT NULL,
	"product_type" "product_type",
	"status" "turus_status" DEFAULT 'waiting' NOT NULL,
	"ready_at" timestamp with time zone,
	"pr_no" text,
	"pr_id" integer,
	"posted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turus_header_code_unique" UNIQUE("code"),
	CONSTRAINT "turus_header_kg_per_sack_positive" CHECK ("turus_header"."kg_per_sack" > 0),
	CONSTRAINT "turus_header_total_sacks_nonneg" CHECK ("turus_header"."total_sacks" >= 0),
	CONSTRAINT "turus_header_total_kg_nonneg" CHECK ("turus_header"."total_kg" >= 0),
	CONSTRAINT "turus_header_netto_nonneg" CHECK ("turus_header"."netto_kg" IS NULL OR "turus_header"."netto_kg" >= 0),
	CONSTRAINT "turus_header_zak_tolak_nonneg" CHECK ("turus_header"."zak_tolak" >= 0),
	CONSTRAINT "turus_header_ready_has_ready_at" CHECK ("turus_header"."status" <> 'ready' OR "turus_header"."ready_at" IS NOT NULL),
	CONSTRAINT "turus_header_posted_has_pr" CHECK ("turus_header"."status" <> 'posted' OR ("turus_header"."pr_no" IS NOT NULL AND "turus_header"."posted_at" IS NOT NULL)),
	CONSTRAINT "turus_header_cancel_rules" CHECK ("turus_header"."status" <> 'cancelled' OR ("turus_header"."cancelled_at" IS NOT NULL AND "turus_header"."pr_no" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "app_users" ADD CONSTRAINT "app_users_home_site_id_sites_id_fk" FOREIGN KEY ("home_site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_user_id_app_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erp_accounts" ADD CONSTRAINT "erp_accounts_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erp_accounts" ADD CONSTRAINT "erp_accounts_updated_by_app_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erp_outbox" ADD CONSTRAINT "erp_outbox_turus_id_turus_header_id_fk" FOREIGN KEY ("turus_id") REFERENCES "public"."turus_header"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "erp_outbox" ADD CONSTRAINT "erp_outbox_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_assigned_user_id_app_users_id_fk" FOREIGN KEY ("assigned_user_id") REFERENCES "public"."app_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turus_detail" ADD CONSTRAINT "turus_detail_turus_id_turus_header_id_fk" FOREIGN KEY ("turus_id") REFERENCES "public"."turus_header"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turus_header" ADD CONSTRAINT "turus_header_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turus_header" ADD CONSTRAINT "turus_header_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turus_header" ADD CONSTRAINT "turus_header_created_by_app_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turus_header" ADD CONSTRAINT "turus_header_cancelled_by_app_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."app_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_users_home_site_idx" ON "app_users" USING btree ("home_site_id");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_log_occurred_at_idx" ON "audit_log" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "audit_log_actor_idx" ON "audit_log" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "erp_outbox_due_idx" ON "erp_outbox" USING btree ("next_attempt_at") WHERE "erp_outbox"."status" IN ('pending', 'failed');--> statement-breakpoint
CREATE INDEX "erp_outbox_site_status_idx" ON "erp_outbox" USING btree ("site_id","status");--> statement-breakpoint
CREATE INDEX "product_category_cache_category_idx" ON "product_category_cache" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "terminals_assigned_user_idx" ON "terminals" USING btree ("assigned_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "turus_header_active_nota_uq" ON "turus_header" USING btree ("site_id","nota_id") WHERE "turus_header"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "turus_header_site_status_idx" ON "turus_header" USING btree ("site_id","status");--> statement-breakpoint
CREATE INDEX "turus_header_terminal_created_idx" ON "turus_header" USING btree ("terminal_id","created_at");--> statement-breakpoint
CREATE INDEX "turus_header_created_at_idx" ON "turus_header" USING btree ("created_at");