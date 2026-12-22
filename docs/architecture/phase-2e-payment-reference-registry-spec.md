# ASSO QR Order — Phase 2E.2 Payment Reference Registry Technical Specification

**Document Version:** 1.0.0  
**Date:** 06 November 2026  
**Status:** Approved Technical Architecture Specification (Q-023 Option 3)  
**Author:** Antigravity AI Lead System Architect & Security Lead  
**Governing Documents:**
- [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md) §3
- [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) Item 3
- [`docs/decisions/open-questions-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/open-questions-register.md) Q-023
- [`docs/decisions/decision-status-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/decision-status-register.md) DEC-054
- [`packages/db/migrations/0014_core_financial_ledgers.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0014_core_financial_ledgers.sql)

---

## 1. Executive Summary & Architectural Scope

This document provides the canonical technical specification for the **Payment Reference Registry** (`payment_reference_registry`), fulfilling **Q-023 Option 3 (Scope-Bounded Reference Registry)** as formally assigned to Phase 2E.2 by the System Architect.

The registry governs external payment references (bank EDC terminal approval codes, UPI UTR reference IDs), prevents accidental or fraudulent reference recycling, enforces tenant/outlet boundaries, supports cashier typo correction on the same bill after voiding, and preserves an immutable historical registry.

---

## 2. Technical Specification & Governance Requirements

### 2.1 Scope & Boundary
1. **Tenant and Outlet Scoping:**
   - Every entry is explicitly scoped to `(tenant_id, outlet_id)`.
   - Cross-tenant and cross-outlet reference collisions are impossible by design. Two independent outlets or tenants may process transactions with identical bank reference strings without interference.
2. **Payment-Method Scoping:**
   - Registry is enforced strictly for external digital tenders: `'Card'` (EDC terminal authorization codes/RRNs) and `'UPI'` (bank 12-digit UTRs).
   - Cash transactions do not possess external provider references; Cash payments MUST have `reference_id = NULL` and are never recorded in `payment_reference_registry`.

### 2.2 Reference Normalization Engine
To prevent duplicate evasion via formatting discrepancies (e.g. whitespace, lowercase characters, special delimiters):
1. **Transformation Rule:**
   $$\text{normalized\_reference} = \text{TRIM}(\text{UPPER}(\text{reference\_id}))$$
2. Non-printable control characters and leading/trailing whitespace are stripped.
3. The normalized reference is stored in `normalized_reference` and forms part of the unique index.

### 2.3 Uniqueness Key Composition
The primary uniqueness constraint on `payment_reference_registry` is:
```sql
CONSTRAINT uq_payment_reference_registry 
  UNIQUE (tenant_id, outlet_id, payment_method, normalized_reference)
```
This ensures that within an outlet, a specific normalized reference string for a payment method can occupy at most one row in the registry.

### 2.4 Reference Lifecycle & State Machine

The registry uses a two-state lifecycle model:
- `Active`: The reference is currently bound to a valid, non-voided payment.
- `VoidedReleased`: The payment associated with this reference was voided through a recorded `payment_void_events` ledger entry.

```
       [ Intake: New Reference ]
                  │
                  ▼
          ┌───────────────┐
          │    Active     │
          └───────┬───────┘
                  │
                  │ Payment Voided (trg_sync_void_to_reference_registry)
                  ▼
          ┌───────────────┐
          │VoidedReleased │
          └───────┬───────┘
                  │
                  │ Same-Bill Typo Correction (first_bill_id === bill_id)
                  ▼
          ┌───────────────┐
          │    Active     │
          └───────────────┘
```

#### Lifecycle Rules:
1. **Intake of Fresh Reference:**
   - If `(tenant_id, outlet_id, payment_method, normalized_reference)` does not exist:
     - Insert row with `status = 'Active'`, `first_bill_id = $billId`, `current_payment_id = $paymentId`.
2. **Duplicate Active Reference Attempt:**
   - If reference exists with `status = 'Active'`:
     - Reject immediately with `409 Conflict` (`duplicate_payment_reference`).
     - Applies regardless of whether the incoming request is for the same bill or a different bill.
3. **Reuse of Voided Reference (`VoidedReleased`):**
   - If reference exists with `status = 'VoidedReleased'`:
     - **Same-Bill Reuse:** If `first_bill_id === $billId`, allow the reference to be re-recorded on the same bill (accommodates cashier typo correction, such as voiding an accidental wrong-amount entry and immediately re-entering the correct amount with the same terminal slip).
       - Transition status from `'VoidedReleased'` to `'Active'`.
       - Update `current_payment_id = $newPaymentId`.
       - Update `updated_at = NOW()`.
     - **Cross-Bill Recycling:** If `first_bill_id !== $billId`, reject immediately with `409 Conflict` (`reference_already_used_on_different_bill`). External references cannot fund multiple different bills even if the first bill's payment was voided.

### 2.5 Automated Void Synchronization Trigger
To guarantee that the registry remains synchronized with the append-only `payment_void_events` ledger even if service-level operations crash mid-transaction, an engine-level trigger is installed on `payment_void_events`:
```sql
CREATE OR REPLACE FUNCTION fn_sync_void_to_reference_registry()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE "payment_reference_registry"
  SET "status" = 'VoidedReleased',
      "updated_at" = now()
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "current_payment_id" = NEW."payment_id"
    AND "status" = 'Active';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_sync_void_to_reference_registry"
  AFTER INSERT ON "payment_void_events"
  FOR EACH ROW EXECUTE FUNCTION fn_sync_void_to_reference_registry();
```

### 2.6 Immutability & Anti-Tamper Trigger
Core intake attributes in `payment_reference_registry` must never be altered:
- `id`, `tenant_id`, `outlet_id`, `payment_method`, `normalized_reference`, `first_bill_id`, and `created_at` are strictly immutable.
- `DELETE` is completely prohibited (`SQLSTATE 55000`).
- Only `current_payment_id`, `status`, and `updated_at` may be updated via legitimate lifecycle transitions.

### 2.7 Retention & Purging Policy
In strict compliance with Decision Register DEC-073 and B-06:
- All registry records are retained **permanently** in V1.
- Registry rows are compact (<100 bytes per record). A high-volume outlet processing 1,000 digital transactions daily produces ~3 MB of registry data annually, making storage overhead negligible.
- Automated data purging or archival is deferred until statutory legal/counsel data-retention guidelines are finalized.

---

## 3. Relational Database Definition (DDL)

Migration `0015_payment_reference_registry.sql` implements the table structure:

```sql
CREATE TABLE IF NOT EXISTS "payment_reference_registry" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "outlet_id" UUID NOT NULL,
  "payment_method" TEXT NOT NULL,
  "normalized_reference" TEXT NOT NULL,
  "first_bill_id" UUID NOT NULL,
  "current_payment_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'Active',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "uq_payment_reference_registry" 
    UNIQUE ("tenant_id", "outlet_id", "payment_method", "normalized_reference"),
  CONSTRAINT "fk_pay_ref_reg_tenant" 
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_outlet" 
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_bill" 
    FOREIGN KEY ("tenant_id", "outlet_id", "first_bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_payment" 
    FOREIGN KEY ("tenant_id", "outlet_id", "current_payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_pay_ref_reg_method" 
    CHECK ("payment_method" IN ('Card', 'UPI')),
  CONSTRAINT "chk_pay_ref_reg_status" 
    CHECK ("status" IN ('Active', 'VoidedReleased'))
);

CREATE INDEX "idx_pay_ref_reg_tenant_outlet" 
  ON "payment_reference_registry" ("tenant_id", "outlet_id");
CREATE INDEX "idx_pay_ref_reg_bill" 
  ON "payment_reference_registry" ("tenant_id", "outlet_id", "first_bill_id");
```

---

## 4. Security & Least-Privilege Role Grants

In accordance with Phase 2E Security Lead conditions:
```sql
ALTER TABLE "payment_reference_registry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_reference_registry" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_isolation_policy" ON "payment_reference_registry"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

REVOKE ALL ON "payment_reference_registry" FROM PUBLIC;
GRANT SELECT, INSERT ON "payment_reference_registry" TO asso_app_user;
GRANT UPDATE ("current_payment_id", "status", "updated_at") 
  ON "payment_reference_registry" TO asso_app_user;
```

---

## 5. Architectural Approval Verification

- **System Architect Approval:** Formally verified under ARCH-REV-2E-20261104 §3.2.
- **Product Owner Selection:** Option 3 recorded under Q-023.
- **Security Assessment:** Meets least-privilege role boundaries and forced tenant-isolation RLS.

