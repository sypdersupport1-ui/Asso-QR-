-- ─── ASSO QR Order — Migration 0030: WS-MOD-01 SP-21 Relational Menu Modifier Engine ───
--
-- Authority: Product Owner Authorization WS-MOD-01 Stage 1 (Design v1.3.2)
-- Binding decisions: 6 original SP-21 decisions + DEC-MOD-CEIL-01 (qty <= 20) + DEC-MOD-CEIL-02 (price <= 1,000,000 paise)
-- Preflight: PostgreSQL 15+ / PGlite. Local artifact only — do NOT execute on persistent/hosted DB without separate approval.
-- Strict anti-drift: NO IF NOT EXISTS and NO duplicate_object exception suppression.
-- Preserves existing constraints: uq_menu_items_tenant_id (0000:73), uq_order_lines_tenant_id (0024:23).
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Reusable Master Modifier Groups (L4)
CREATE TABLE "modifier_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "selection_mode" text NOT NULL,
  "min_selections" integer DEFAULT 0 NOT NULL,
  "max_selections" integer DEFAULT 1 NOT NULL,
  "is_required" boolean DEFAULT false NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_modifier_groups_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fk_modifier_groups_tenant" FOREIGN KEY ("tenant_id")
    REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "chk_modifier_groups_selection_mode" CHECK ("selection_mode" IN ('SINGLE', 'MULTIPLE')),
  CONSTRAINT "chk_modifier_groups_min_non_negative" CHECK ("min_selections" >= 0),
  CONSTRAINT "chk_modifier_groups_max_positive" CHECK ("max_selections" >= 1),
  CONSTRAINT "chk_modifier_groups_bounds_order" CHECK ("min_selections" <= "max_selections"),
  CONSTRAINT "chk_modifier_groups_single_max" CHECK (
    ("selection_mode" = 'SINGLE' AND "max_selections" = 1) OR
    ("selection_mode" = 'MULTIPLE')
  ),
  CONSTRAINT "chk_modifier_groups_required_coherence" CHECK ("is_required" = ("min_selections" >= 1))
);
--> statement-breakpoint

CREATE INDEX "idx_modifier_groups_tenant_active_order"
  ON "modifier_groups" USING btree ("tenant_id", "is_active", "display_order");
--> statement-breakpoint

-- 2. Reusable Modifier Options (L5; tenant-wide pricing, DEC-MOD-CEIL-01 & DEC-MOD-CEIL-02)
CREATE TABLE "modifier_options" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "modifier_group_id" uuid NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "price_paise" integer DEFAULT 0 NOT NULL,
  "max_quantity_per_item" integer DEFAULT 1 NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_modifier_options_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "uq_modifier_options_tenant_group_id" UNIQUE ("tenant_id", "modifier_group_id", "id"),
  CONSTRAINT "fk_modifier_options_group" FOREIGN KEY ("tenant_id", "modifier_group_id")
    REFERENCES "modifier_groups"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_modifier_options_price_bounds" CHECK ("price_paise" >= 0 AND "price_paise" <= 1000000),
  CONSTRAINT "chk_modifier_options_max_qty_bounds" CHECK ("max_quantity_per_item" >= 1 AND "max_quantity_per_item" <= 20)
);
--> statement-breakpoint

CREATE INDEX "idx_modifier_options_tenant_group_active_order"
  ON "modifier_options" USING btree ("tenant_id", "modifier_group_id", "is_active", "display_order");
--> statement-breakpoint

-- 3. Many-to-Many Menu Item <-> Modifier Group Assignments (L3; no rule overrides)
CREATE TABLE "menu_item_modifier_groups" (
  "tenant_id" uuid NOT NULL,
  "menu_item_id" uuid NOT NULL,
  "modifier_group_id" uuid NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "menu_item_modifier_groups_pk" PRIMARY KEY ("tenant_id", "menu_item_id", "modifier_group_id"),
  CONSTRAINT "fk_menu_item_modifiers_item" FOREIGN KEY ("tenant_id", "menu_item_id")
    REFERENCES "menu_items"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_menu_item_modifiers_group" FOREIGN KEY ("tenant_id", "modifier_group_id")
    REFERENCES "modifier_groups"("tenant_id", "id") ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX "idx_menu_item_modifier_groups_item_order"
  ON "menu_item_modifier_groups" USING btree ("tenant_id", "menu_item_id", "display_order");
--> statement-breakpoint

-- 4. Append-Only Release-Time Modifier Ledger
CREATE TABLE "order_line_modifiers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "order_line_id" uuid NOT NULL,
  "modifier_group_id" uuid NOT NULL,
  "modifier_option_id" uuid NOT NULL,
  "group_name_snapshot" text NOT NULL,
  "option_name_snapshot" text NOT NULL,
  "price_paise_snapshot" integer NOT NULL,
  "selected_quantity" integer DEFAULT 1 NOT NULL,
  "line_total_paise_snapshot" integer NOT NULL,
  "group_display_order" integer DEFAULT 0 NOT NULL,
  "option_display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_order_line_modifiers_line_option" UNIQUE ("tenant_id", "order_line_id", "modifier_option_id"),
  CONSTRAINT "fk_order_line_modifiers_line" FOREIGN KEY ("tenant_id", "order_line_id")
    REFERENCES "order_lines"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_order_line_modifiers_group" FOREIGN KEY ("tenant_id", "modifier_group_id")
    REFERENCES "modifier_groups"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_order_line_modifiers_group_option" FOREIGN KEY ("tenant_id", "modifier_group_id", "modifier_option_id")
    REFERENCES "modifier_options"("tenant_id", "modifier_group_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_order_line_modifiers_price_bounds" CHECK ("price_paise_snapshot" >= 0 AND "price_paise_snapshot" <= 1000000),
  CONSTRAINT "chk_order_line_modifiers_qty_bounds" CHECK ("selected_quantity" >= 1 AND "selected_quantity" <= 20),
  CONSTRAINT "chk_order_line_modifiers_total_bounds" CHECK ("line_total_paise_snapshot" >= 0)
);
--> statement-breakpoint

CREATE INDEX "idx_order_line_modifiers_tenant_line"
  ON "order_line_modifiers" USING btree ("tenant_id", "order_line_id");
--> statement-breakpoint

-- 5. Placement-Time Support Columns on order_lines (immutable; table already SELECT, INSERT only from 0001:181)
ALTER TABLE "order_lines"
  ADD COLUMN "modifier_subtotal_paise" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "modifier_selection_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "order_lines"
  ADD CONSTRAINT "chk_order_lines_mod_subtotal_bounds" CHECK ("modifier_subtotal_paise" >= 0),
  ADD CONSTRAINT "chk_order_lines_mod_snapshot_array" CHECK (jsonb_typeof("modifier_selection_snapshot") = 'array');
--> statement-breakpoint

-- 6. KDS Modifier Snapshot Column on kitchen_ticket_items (verified absent in 0000-0029)
ALTER TABLE "kitchen_ticket_items"
  ADD COLUMN "modifiers_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "kitchen_ticket_items"
  ADD CONSTRAINT "chk_kitchen_ticket_items_mod_snapshot_array" CHECK (jsonb_typeof("modifiers_snapshot") = 'array');
--> statement-breakpoint

-- 7. Forced Row-Level Security (4 new tables + defense-in-depth on existing order_lines)
ALTER TABLE "modifier_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "modifier_groups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE "modifier_options" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "modifier_options" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE "menu_item_modifier_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "menu_item_modifier_groups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE "order_line_modifiers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_line_modifiers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE "order_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 8. Explicit Role-Targeted Tenant-Isolation Policies (fail closed when app.current_tenant_id is unset)
CREATE POLICY "tenant_isolation_modifier_groups" ON "modifier_groups"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

CREATE POLICY "tenant_isolation_modifier_options" ON "modifier_options"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

CREATE POLICY "tenant_isolation_menu_item_modifier_groups" ON "menu_item_modifier_groups"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

CREATE POLICY "tenant_isolation_order_line_modifiers" ON "order_line_modifiers"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

-- 9. Mandatory Append-Only Immutability Trigger on order_line_modifiers (SQLSTATE 55000)
CREATE FUNCTION prevent_order_line_modifiers_modification()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: updates and deletions are strictly prohibited', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER "trg_order_line_modifiers_immutable"
  BEFORE UPDATE OR DELETE ON "order_line_modifiers"
  FOR EACH ROW EXECUTE FUNCTION prevent_order_line_modifiers_modification();
--> statement-breakpoint

-- 10. Mandatory Hard-Deletion & Truncation Prevention Triggers on Catalogue Tables (SQLSTATE 55000)
-- Protects pending-order JSONB snapshots and historical ledger references against DELETE/TRUNCATE
-- by normal roles, maintenance roles, and table owners (superuser DDL bypass mitigated operationally).
CREATE FUNCTION prevent_modifier_catalogue_delete()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Hard deletion or truncation on % is strictly prohibited; use soft-deactivation (is_active = false)', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER "trg_modifier_groups_prevent_delete"
  BEFORE DELETE ON "modifier_groups"
  FOR EACH ROW EXECUTE FUNCTION prevent_modifier_catalogue_delete();
--> statement-breakpoint

CREATE TRIGGER "trg_modifier_options_prevent_delete"
  BEFORE DELETE ON "modifier_options"
  FOR EACH ROW EXECUTE FUNCTION prevent_modifier_catalogue_delete();
--> statement-breakpoint

CREATE TRIGGER "trg_modifier_groups_prevent_truncate"
  BEFORE TRUNCATE ON "modifier_groups"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modifier_catalogue_delete();
--> statement-breakpoint

CREATE TRIGGER "trg_modifier_options_prevent_truncate"
  BEFORE TRUNCATE ON "modifier_options"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modifier_catalogue_delete();
--> statement-breakpoint

-- 11. Least-Privilege Grants & Revocations (explicit PUBLIC + asso_app_user lock-down)
REVOKE DELETE, TRUNCATE ON "modifier_groups" FROM PUBLIC;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "modifier_options" FROM PUBLIC;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "order_line_modifiers" FROM PUBLIC;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "order_lines" FROM PUBLIC;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "kitchen_ticket_items" FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    -- Catalogue master tables: soft-deactivate via UPDATE is_active = false only (no DELETE/TRUNCATE)
    REVOKE DELETE, TRUNCATE ON "modifier_groups" FROM asso_app_user;
    REVOKE DELETE, TRUNCATE ON "modifier_options" FROM asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "modifier_groups" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "modifier_options" TO asso_app_user;

    -- M:N bridge table: detachment via DELETE permitted (no FKs from orders/ledger)
    GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_item_modifier_groups" TO asso_app_user;

    -- Append-only ledger: SELECT, INSERT only
    REVOKE UPDATE, DELETE, TRUNCATE ON "order_line_modifiers" FROM asso_app_user;
    GRANT SELECT, INSERT ON "order_line_modifiers" TO asso_app_user;

    -- Existing order_lines: explicitly ensure UPDATE/DELETE remain revoked
    REVOKE UPDATE, DELETE, TRUNCATE ON "order_lines" FROM asso_app_user;

    -- Existing kitchen_ticket_items: replace table-level UPDATE (0024:437) with strict 6-column UPDATE
    -- Protects modifiers_snapshot, item_name, notes, ordered_quantity, order_line_id, ticket_id, tenant_id, id, created_at
    REVOKE UPDATE, DELETE, TRUNCATE ON "kitchen_ticket_items" FROM asso_app_user;
    GRANT UPDATE (
      "status",
      "prepared_quantity",
      "handed_over_quantity",
      "cancelled_quantity",
      "awaiting_fulfillment_quantity",
      "updated_at"
    ) ON "kitchen_ticket_items" TO asso_app_user;
  END IF;
END $$;
