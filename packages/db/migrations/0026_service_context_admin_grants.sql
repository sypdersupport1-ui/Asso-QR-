-- Migration 0026: Service Contexts & QR Token Security Enhancement
-- Authority: Product Owner Authorization under ADM-003, KG-03 Option C, DEC-PO-1, DEC-PO-2, DEC-PO-3
-- Preflight: PostgreSQL 15+ / PGlite. Staged zero-downtime rollout.

-- 1. Add cryptographic storage columns to qr_contexts
ALTER TABLE qr_contexts
  ADD COLUMN IF NOT EXISTS token_hash text,
  ADD COLUMN IF NOT EXISTS encrypted_token text,
  ADD COLUMN IF NOT EXISTS iv text,
  ADD COLUMN IF NOT EXISTS auth_tag text,
  ADD COLUMN IF NOT EXISTS key_version integer DEFAULT 1 NOT NULL;
--> statement-breakpoint

-- 2. Backfill SHA-256 token_hash for all existing plaintext tokens
UPDATE qr_contexts
SET token_hash = encode(sha256(token::bytea), 'hex')
WHERE token_hash IS NULL AND token IS NOT NULL;
--> statement-breakpoint

-- 3. Enforce NOT NULL and UNIQUE constraint on token_hash
ALTER TABLE qr_contexts
  ALTER COLUMN token_hash SET NOT NULL,
  ADD CONSTRAINT uq_qr_contexts_token_hash UNIQUE (token_hash);
--> statement-breakpoint

-- 4. Enforce exactly one active unrevoked QR token per physical service context
CREATE UNIQUE INDEX IF NOT EXISTS uq_qr_contexts_single_active_per_context
  ON qr_contexts (tenant_id, outlet_id, context_id)
  WHERE is_revoked = false;
--> statement-breakpoint

-- 5. Enforce case-insensitive, whitespace-trimmed label uniqueness per outlet
CREATE UNIQUE INDEX IF NOT EXISTS uq_service_contexts_tenant_outlet_label_lower
  ON service_contexts (tenant_id, outlet_id, lower(trim(label)));
--> statement-breakpoint

-- 6. Make legacy plaintext token column nullable (Required for new encrypted inserts)
ALTER TABLE qr_contexts ALTER COLUMN token DROP NOT NULL;
--> statement-breakpoint

-- 7. Database CHECK constraint ensuring encrypted-storage integrity
ALTER TABLE qr_contexts ADD CONSTRAINT chk_qr_contexts_encrypted_storage_integrity CHECK (
  (
    -- Legacy transitional state (pre-backfill): plaintext token present, crypto fields all NULL
    token IS NOT NULL
    AND encrypted_token IS NULL
    AND iv IS NULL
    AND auth_tag IS NULL
  )
  OR
  (
    -- Encrypted state: all cryptographic components present, key_version valid
    encrypted_token IS NOT NULL
    AND iv IS NOT NULL
    AND auth_tag IS NOT NULL
    AND key_version >= 1
  )
);
--> statement-breakpoint

-- 8. Create append-only administrative audit log table with composite foreign keys
CREATE TABLE IF NOT EXISTS service_context_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  tenant_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  context_id uuid NOT NULL,
  action text NOT NULL,
  actor_id uuid NOT NULL,
  reason text,
  previous_generation integer,
  new_generation integer,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT chk_service_context_audit_action CHECK (
    action IN ('context_created', 'qr_token_retrieved', 'qr_bulk_exported', 'qr_token_rotated')
  ),
  CONSTRAINT fk_service_context_audit_context FOREIGN KEY (tenant_id, outlet_id, context_id)
    REFERENCES service_contexts (tenant_id, outlet_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_service_context_audit_actor FOREIGN KEY (tenant_id, actor_id)
    REFERENCES staff_users (tenant_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

-- 9. Create engine-level immutability trigger for audit records
CREATE OR REPLACE FUNCTION fn_prevent_service_context_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Audit records are append-only. UPDATE and DELETE operations are strictly forbidden.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_service_context_audit_immutability ON service_context_audit_logs;
--> statement-breakpoint

CREATE TRIGGER trg_service_context_audit_immutability
  BEFORE UPDATE OR DELETE ON service_context_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION fn_prevent_service_context_audit_mutation();
--> statement-breakpoint

-- 10. Enable Row-Level Security on audit logs
ALTER TABLE service_context_audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation_policy ON service_context_audit_logs
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

-- 11. Hash-based QR bootstrap RLS policy with STRICT ANONYMOUS ISOLATION
CREATE POLICY qr_contexts_bootstrap_hash_lookup_policy ON qr_contexts
  AS PERMISSIVE FOR SELECT TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND token_hash = NULLIF(current_setting('app.current_qr_token_hash', true), '')
    AND is_revoked = false
  );
--> statement-breakpoint

-- 12. Grant runtime privileges to asso_app_user adhering strictly to Least Privilege
GRANT SELECT, INSERT, UPDATE (label, is_active, context_generation) ON service_contexts TO asso_app_user;
--> statement-breakpoint

GRANT SELECT ON qr_contexts TO asso_app_user;
--> statement-breakpoint

-- STRICT: Exclude plaintext 'token' from INSERT grant. Only cryptographic fields permitted.
GRANT INSERT (
  id,
  tenant_id,
  outlet_id,
  context_id,
  token_hash,
  encrypted_token,
  iv,
  auth_tag,
  key_version,
  is_revoked
) ON qr_contexts TO asso_app_user;
--> statement-breakpoint

-- Restrict UPDATE grant to revocation flags only
GRANT UPDATE (is_revoked) ON qr_contexts TO asso_app_user;
--> statement-breakpoint

-- Grant append-only access to audit logs (UPDATE and DELETE withheld)
GRANT SELECT, INSERT ON service_context_audit_logs TO asso_app_user;
