-- Phase 2C.1.1: Approved Decision Immutability & Lifecycle Guard Hardening
-- Enforces that once an approval request transitions to 'Approved', its decision metadata
-- (decision_actor_id, decision_reason, finalized_at) cannot be altered by any role.
-- Only execution lifecycle fields (execution_status, executed_at, execution_details)
-- may be updated by authorized execution handlers.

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

  -- E. Decision metadata is locked once Approved (actor, reason, finalized_at)
  IF OLD.status = 'Approved' THEN
    IF OLD.decision_actor_id IS DISTINCT FROM NEW.decision_actor_id
       OR OLD.decision_reason IS DISTINCT FROM NEW.decision_reason
       OR OLD.finalized_at IS DISTINCT FROM NEW.finalized_at THEN
      RAISE EXCEPTION 'Approved decision metadata (actor, reason, finalized_at) cannot be modified'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- F. Only legitimate lifecycle transitions from Pending are allowed
  IF OLD.status = 'Pending' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('Approved', 'Rejected', 'Expired', 'Withdrawn') THEN
    RAISE EXCEPTION 'Invalid status transition from Pending to %', NEW.status
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
