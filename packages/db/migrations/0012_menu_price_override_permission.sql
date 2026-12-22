-- Seed menu.price.override permission in permissions catalog (Phase 2D.2)
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('menu.price.override', 'Override Menu Prices', 'menu', 'Create, update, or remove outlet-specific menu price overrides')
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

-- Grant least-privilege price modification permissions to asso_app_user (Phase 2D.2)
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT UPDATE ON "menu_items" TO asso_app_user;
    GRANT INSERT, UPDATE, DELETE ON "menu_item_outlet_overrides" TO asso_app_user;
  END IF;
END $$;--> statement-breakpoint

-- Support tenant-scoped idempotency keys (outlet_id NULL for brand-wide operations)
ALTER TABLE "idempotency_keys" ALTER COLUMN "outlet_id" DROP NOT NULL;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "uq_idempotency_keys_tenant_scope"
ON "idempotency_keys" ("tenant_id", "scope", "idempotency_key")
WHERE "outlet_id" IS NULL;
