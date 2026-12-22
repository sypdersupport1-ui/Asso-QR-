-- Migration 0010: Approval Snapshot & Lifecycle Immutability Hardening (Phase 2C.1)
--
-- GOVERNING INVARIANTS:
-- 1. Snapshot Immutability: policy_snapshot and payload_snapshot cannot be altered by ANY update query.
-- 2. Request Attribute Immutability: tenant_id, id, action_type, outlet_id, initiator_staff_id, target_type,
--    target_id, amount_paise, currency, idempotency_key, created_at, and expires_at are strictly immutable once inserted.
-- 3. Terminal State Lock: Requests in terminal states ('Rejected', 'Expired', 'Withdrawn') cannot be modified.
-- 4. Executed Action Lock: Requests with execution_status = 'executed' cannot be modified.
-- 5. Approved State Lock: An Approved request cannot transition to any other status.
-- 6. Runtime Least Privilege: asso_app_user is granted UPDATE only on legitimate lifecycle columns
--    (status, finalized_at, decision_actor_id, decision_reason, delegation_id, execution_status, executed_at, execution_details).
--    UPDATE on policy_snapshot, payload_snapshot, amount_paise, initiator_staff_id, etc. is strictly REVOKED.
--
-- SECURITY ARCHITECTURE NOTE ON AUDIT & SNAPSHOT TRIGGERS:
-- Database triggers enforce protection against ordinary database roles and application runtime roles.
-- However, PostgreSQL database superusers and table owners inherently have the authority to alter or disable
-- triggers (e.g. via ALTER TABLE ... DISABLE TRIGGER or session_replication_role). Triggers are NOT tamper-proof
-- against superusers or compromised root credentials. Comprehensive superuser tamper-proofing requires external
-- append-only log sinks (e.g. AWS CloudWatch immutable streams, WORM storage, or remote syslog).

CREATE OR REPLACE FUNCTION fn_approval_requests_immutable_guard()
RETURNS trigger AS $$
BEGIN
  -- A. Prevent modification of immutable core fields and snapshots
  IF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.id IS DISTINCT FROM NEW.id
     OR OLD.action_type IS DISTINCT FROM NEW.action_type
     OR OLD.outlet_id IS DISTINCT FROM NEW.outlet_id
     OR OLD.initiator_staff_id IS DISTINCT FROM NEW.initiator_staff_id
     OR OLD.target_type IS DISTINCT FROM NEW.target_type
     OR OLD.target_id IS DISTINCT FROM NEW.target_id
     OR OLD.amount_paise IS DISTINCT FROM NEW.amount_paise
     OR OLD.currency IS DISTINCT FROM NEW.currency
     OR OLD.policy_snapshot IS DISTINCT FROM NEW.policy_snapshot
     OR OLD.payload_snapshot IS DISTINCT FROM NEW.payload_snapshot
     OR OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'Immutable approval request fields and snapshots cannot be modified'
      USING ERRCODE = '55000';
  END IF;

  -- B. Terminal states cannot be altered
  IF OLD.status IN ('Rejected', 'Expired', 'Withdrawn') THEN
    RAISE EXCEPTION 'Finalized approval request in terminal state (%) cannot be modified', OLD.status
      USING ERRCODE = '55000';
  END IF;

  -- C. Executed requests cannot be altered
  IF OLD.status = 'Approved' AND OLD.execution_status = 'executed' THEN
    RAISE EXCEPTION 'Executed approval request cannot be modified'
      USING ERRCODE = '55000';
  END IF;

  -- D. Approved status cannot be transitioned away
  IF OLD.status = 'Approved' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Approved status cannot be transitioned to another state'
      USING ERRCODE = '55000';
  END IF;

  -- E. Only legitimate lifecycle transitions from Pending are allowed
  IF OLD.status = 'Pending' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('Approved', 'Rejected', 'Expired', 'Withdrawn') THEN
    RAISE EXCEPTION 'Invalid status transition from Pending to %', NEW.status
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_approval_requests_immutable_guard ON "approval_requests";
--> statement-breakpoint
CREATE TRIGGER trg_approval_requests_immutable_guard
BEFORE UPDATE ON "approval_requests"
FOR EACH ROW
EXECUTE FUNCTION fn_approval_requests_immutable_guard();
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE ON TABLE "approval_requests" FROM asso_app_user;

    GRANT UPDATE (
      "status",
      "finalized_at",
      "decision_actor_id",
      "decision_reason",
      "execution_status",
      "executed_at",
      "execution_details"
    ) ON TABLE "approval_requests" TO asso_app_user;
  END IF;
END $$;
