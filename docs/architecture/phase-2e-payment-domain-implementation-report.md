# ASSO QR Order — Phase 2E.2 Payment Domain Implementation Report

**Document ID:** REP-2E-2-20261106  
**Version:** 1.0.0  
**Date:** 06 November 2026  
**Status:** Completed & Locally Verified  
**Governing Documents:**  
1. `docs/architecture/phase-2e-payment-reference-registry-spec.md` (Q-023 Option 3 Specification)  
2. `docs/architecture/phase-2e-approval-packet.md`  
3. `docs/architecture/phase-2e-authorization-gate.md`  
4. `docs/architecture/phase-2e-system-architect-review.md`  
5. `docs/architecture/phase-2e-security-review.md`  
6. `docs/decisions/decision-status-register.md`  
7. `docs/decisions/open-questions-register.md`  

---

## 1. Executive Summary & Authorization

Following the successful authorization, authoring, and verification of migration `0014_core_financial_ledgers.sql` in Phase 2E.1, Phase 2E.2 implements the payment domain services, OpenAPI contracts, REST endpoints, and the dedicated payment reference registry on top of the financial tables.

The core objective of Phase 2E.2 is to provide authoritative backend Fastify services to record tenders (Cash, external EDC Card, and manually verified UPI) against customer bills, dynamically derive bill payment statuses without storing mutable status columns, enforce tenant/outlet reference isolation, prevent duplicate tender reference collisions, and support same-bill typo corrections while strictly rejecting different-bill reference recycling.

All implementation activities were conducted locally against an in-memory PostgreSQL engine (PGlite). **Zero network connections were made to the hosted Supabase project in AWS Mumbai (`ap-south-1`), which remains completely untouched and marked UNKNOWN / NOT VERIFIED.**

---

## 2. Deliverables Summary

| Deliverable | Description | Canonical Artifacts | Status |
| :--- | :--- | :--- | :--- |
| **Deliverable 1** | Technical Specification for Scope-Bounded Reference Registry (Q-023 Option 3) | `docs/architecture/phase-2e-payment-reference-registry-spec.md` | Completed & Approved |
| **Deliverable 2** | Fastify Payment Domain Services & Data Contracts | `services/api/src/domain/payment-service.ts`<br>`services/api/src/domain/types.ts` | Completed & Verified |
| **Deliverable 3** | OpenAPI Specification & Fastify REST Route Handlers | `docs/openapi/staff-v1.yaml`<br>`services/api/src/modules/staff/staff.routes.ts` | Completed & Verified |
| **Deliverable 4** | Forward-Only Migration 0015 & Drizzle ORM Schema | `packages/db/migrations/0015_payment_reference_registry.sql`<br>`packages/db/src/schema/financial.ts`<br>`packages/db/migrations/meta/_journal.json` | Completed & Verified |
| **Deliverable 5** | Automated Test Coverage in PGlite & Fastify Test Suites | `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`<br>`services/api/src/tests/staff-payments-api.test.mjs` | Completed (360 tests passing) |
| **Deliverable 6** | Governance Register Updates | `docs/decisions/open-questions-register.md`<br>`docs/decisions/decision-status-register.md` | Completed |

---

## 3. Scope & Architecture Details

### 3.1 Q-023 Option 3 Scope-Bounded Reference Registry (`payment_reference_registry`)
A dedicated table was created via forward-only migration `0015_payment_reference_registry.sql` to manage card slip and UPI UTR references:
- **Composite Unique Scope:** `CONSTRAINT "uq_payment_reference_registry" UNIQUE ("tenant_id", "outlet_id", "payment_method", "normalized_reference")`. References are strictly scoped to the tenant and outlet, preventing cross-outlet interference while enforcing uniqueness within the tender method.
- **Reference Normalization:** Case-insensitive, whitespace-trimmed, and uppercase-normalized (e.g. `edc-123` -> `EDC-123`).
- **Composite Foreign Keys:** References `tenants`, `outlets`, `bills`, and `payments` using composite keys `("tenant_id", "outlet_id", "id")`.
- **Database Anti-Tamper Guard:** Trigger `fn_payment_reference_registry_guard` strictly prevents `DELETE` (error code `55000`) and disallows mutation of immutable intake columns (`id`, `tenant_id`, `outlet_id`, `payment_method`, `normalized_reference`, `first_bill_id`, `created_at`). Only `current_payment_id`, `status`, and `updated_at` may be updated.
- **Automated Void Synchronization:** Trigger `fn_sync_void_to_reference_registry` on `payment_void_events` automatically transitions the registry entry from `Active` to `VoidedReleased` whenever a payment is voided.
- **Same-Bill Typo Correction:** A `VoidedReleased` reference may be re-entered on the *same bill* (`first_bill_id = bill_id`), reactivating the registry record to `Active` and linking to the replacement payment. Attempting to use a voided reference on a *different bill* is strictly blocked with `409 Conflict (reference_already_used_on_different_bill)`.
- **Permanent Retention:** Registry records are retained permanently for financial audit and reconciliation; no time-based purge is implemented.

### 3.2 Payment Domain Layer (`services/api/src/domain/payment-service.ts`)
- **Tender Methods Supported:**
  - `Cash`: Requires `reference_id = null`. No registry entry created.
  - `Card`: External EDC terminal payment. Mandatory normalized `reference_id`. Registered in `payment_reference_registry`.
  - `UPI`: Manually verified UPI transfer. Mandatory normalized `reference_id` (UTR). Mandatory `verified_by_staff_id` attributing the staff member who confirmed the soundbox or POS screen.
- **Strict Integer Paise Arithmetic:** All monetary amounts (`amount_paise`, `total_payable_paise`, `net_valid_paise`) are strictly evaluated in integer paise (INR × 100). Zero JavaScript floating-point numbers.
- **Bill Locking & Concurrency Protection:** The target bill is locked using `SELECT ... FOR UPDATE` before evaluating state or recording payment. Payments against bills with `status != 'Open'` are rejected with `409 Conflict (bill_already_closed)`.
- **Append-Only Ledger Compliance:** Payments are inserted into `payments` table and never updated or deleted.
- **Dynamically Derived Payment Status:** Computed in real-time from $T$ (bill total payable) and $N$ (net valid payments = valid non-voided payments − completed refunds):
  - $T = 0, N = 0 \implies \text{ZeroDue}$
  - $T > 0, N = 0 \implies \text{Unpaid}$
  - $0 < N < T \implies \text{PartiallyPaid}$
  - $N = T \implies \text{Paid}$
  - $N > T \implies \text{CreditDue}$  
  *No `payment_status` column is stored in the database.*
- **Server-Side RBAC Enforcement:** Requires `pos.collect_payment` permission in the target tenant and outlet via `evaluatePermissionInTenantOutlet`. Staff lacking this permission receive `403 Forbidden (permission_denied)`.
- **Idempotency Protection:** Enforced per `(tenant_id, outlet_id, scope, idempotency_key)`. Identical replays return the cached response; conflicting payloads return `409 Conflict (idempotency_conflict)`.

### 3.3 OpenAPI & REST Endpoints
Added to `docs/openapi/staff-v1.yaml` and implemented in `services/api/src/modules/staff/staff.routes.ts`:
- `POST /staff/v1/bills/:id/payments`: Records tender against a bill. Returns `payment` details and updated `bill_summary`.
- `GET /staff/v1/bills/:id/payments`: Returns the list of all recorded payments (with derived `is_voided` flags) and the dynamic `bill_summary`.

---

## 4. Test Evidence & Verification

### 4.1 Isolated PostgreSQL (PGlite) Test Suite
File: `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`

Added **Suite 20 (Phase 2E.2 Payment Domain & Reference Registry Integration)** containing 17 comprehensive test scenarios:
1. `Suite 20.1`: Migration 0015 executes cleanly and creates `payment_reference_registry`.
2. `Suite 20.2`: `payment_reference_registry` has RLS enabled and forced (`relrowsecurity = true`, `relforcerowsecurity = true`).
3. `Suite 20.3`: Missing tenant context fails closed (0 rows returned).
4. `Suite 20.4`: Tenant isolation policy enforces cross-tenant reference isolation (Tenant B cannot see Tenant A references; can register same reference string without collision).
5. `Suite 20.5`: Composite foreign keys prevent cross-tenant/cross-outlet references in registry (error `23503`).
6. `Suite 20.6`: Cash payment recording succeeds with positive integer paise, null reference, and valid staff attribution (`PartiallyPaid`).
7. `Suite 20.7`: External EDC Card payment registers normalized reference in registry (`Active`).
8. `Suite 20.8`: Manually verified UPI payment requires reference and staff verification attribution; reaches `Paid` status. UPI without `verified_by_staff_id` rejected with 400.
9. `Suite 20.9`: Duplicate active reference on different bill rejected with `409 duplicate_payment_reference`.
10. `Suite 20.10`: Duplicate reference on same bill rejected with 409 while `Active`.
11. `Suite 20.11`: Automated void synchronization releases reference to `VoidedReleased`; same-bill typo correction reactivates it to `Active`. Different-bill reuse rejected with `409 reference_already_used_on_different_bill`.
12. `Suite 20.12`: Payment against closed bill rejected with `409 bill_already_closed`.
13. `Suite 20.13`: Derived bill payment status dynamically computed across ZeroDue, Unpaid, PartiallyPaid, Paid, and CreditDue; zero stored columns verified.
14. `Suite 20.14`: Idempotency replay returns cached result; conflicting payload rejected with 409.
15. `Suite 20.15`: Server-side RBAC rejects staff lacking `pos.collect_payment` permission with 403.
16. `Suite 20.16`: Anti-tamper triggers prevent UPDATE and DELETE on `payment_reference_registry` (error `55000`).
17. `Suite 20.17`: `listBillPaymentsOperation` accurately reports payments list and derived void flags from `payment_void_events`.

**PGlite Suite Result:**
```
================================================================
TEST SUMMARY: 268 Passed | 0 Failed | 0 Unsupported
================================================================
```

### 4.2 Fastify Staff Payment API Test Suite
File: `services/api/src/tests/staff-payments-api.test.mjs`

Added 12 end-to-end HTTP integration tests using `server.inject`:
1. `POST /staff/v1/bills/:id/payments` without `Idempotency-Key` returns 400 (`missing_idempotency_key`).
2. `POST /staff/v1/bills/:id/payments` with Cash succeeds, returns `PartiallyPaid` derived status.
3. `POST /staff/v1/bills/:id/payments` with Card succeeds, registers reference.
4. `POST /staff/v1/bills/:id/payments` with UPI missing `verified_by_staff_id` returns 400 (`missing_verification_actor`).
5. `POST /staff/v1/bills/:id/payments` with valid UPI reaches `Paid` status ($T = N = 50,000$).
6. Idempotent replay with identical payload returns 200 with identical payment ID.
7. Conflicting payload with existing idempotency key returns 409 (`idempotency_conflict`).
8. Duplicate active payment reference on different bill returns 409 (`duplicate_payment_reference`).
9. Staff lacking `pos.collect_payment` permission returns 403 (`permission_denied`).
10. Payment against closed bill returns 409 (`bill_already_closed`).
11. `GET /staff/v1/bills/:id/payments` returns full payments list and financial summary.
12. `GET /staff/v1/bills/:id/payments` missing `outlet_id` query param returns 400 (`missing_outlet_id`).

**API Suite Execution Result:**
```
✔ Phase 2E.2 Fastify Staff Payment API Integration Suite (12 tests passed, 0 failed)
✔ Fastify HTTP Integration with Isolated PGlite Database (48 tests passed, 0 failed)
✔ SupabaseJwtVerifier Unit Test Suite (20 tests passed, 0 failed)
✔ Fastify Server Bootstrap & Unit Test Suite (11 tests passed, 0 failed)
================================================================
TOTAL API TESTS: 92 Passed | 0 Failed
================================================================
```

---

## 5. Security & Boundary Preservations

1. **Least-Privilege SQL Grants:**
   Runtime role `asso_app_user` possesses only `SELECT` and `INSERT` on `payment_reference_registry`, with `UPDATE` strictly restricted to `("current_payment_id", "status", "updated_at")`. Direct `DELETE` and `TRUNCATE` are prohibited.
2. **Forced Row-Level Security:**
   Both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` are applied to `payment_reference_registry`. Missing tenant context fails closed immediately.
3. **No Direct Web Access:**
   `apps/web` has no database drivers or access to domain state. Payments are initiated solely via HTTP calls through `packages/api-client` adhering to the OpenAPI contract.
4. **Zero Cardholder Data Boundary:**
   No Primary Account Numbers (PAN), CVVs, or cardholder credentials are ingested, transmitted, or stored.
5. **Tax-Disabled Boundary (Option 5A):**
   `tax_paise` remains strictly zero. Statutory GST calculation, classification, and tax document issuance remain disabled and gated pending Chartered Accountant (CA) confirmation (B-01, DEC-028-TAX, KG-04).
6. **Open Questions Preserved:**
   - **Q-024 / KG-01:** Cashier self-void window vs tax-document timing remains blocked.
   - **Q-081:** Historical idempotency record TTL policy remains open; no auto-purging of financial idempotency records.
   - **SP-18:** Monetary thresholds for manager approval remain open.
   - **Phase 2E.3 / 2E.4:** Payment voids, customer refunds, and external receipt resolution remain blocked for future phases.

---

## 6. Real PostgreSQL Concurrency Disclaimer

> [!WARNING]
> **MULTI-CONNECTION CONCURRENCY STATUS: NOT VERIFIED**  
> All tests in this report were executed against an isolated in-memory PostgreSQL engine (PGlite) within single-process test runs. Real multi-connection, multi-worker concurrency, database transaction isolation anomalies under connection pooling (PgBouncer), and physical locking behavior under simultaneous concurrent requests remain **NOT VERIFIED** until an automated test run is executed against a dedicated physical PostgreSQL cluster.

---

## 7. Sign-Off & Phase Transition

| Role | Status | Date | Notes |
| :--- | :--- | :--- | :--- |
| **Product Owner** | Confirmed Direction | 04 Nov 2026 | Approved Option 3 (Scope-Bounded Reference Registry) |
| **System Architect** | Approved Specification | 04 Nov 2026 | Assigned to Phase 2E.2 in ARCH-REV-2E-20261104 |
| **Implementation Lead** | Completed & Verified | 06 Nov 2026 | Implemented migration 0015, domain services, OpenAPI, and tests |
| **Hosted Database Gate** | Untouched / UNKNOWN | 06 Nov 2026 | Zero migration or network traffic to hosted Supabase |

**Phase 2E.2 Implementation is complete and locally certified.**

