# Phase 2D: Sensitive Business Action Integration Map

## Discovery, Inventory & Architectural Blueprint

**Version:** 1.3 (Phase 2D.2 Final Closure & Phase 2D.2.1 Verification)  
**Status:** Phase 2D.2 & 2D.2.1 Implemented & Verified (Q-081 & Q-083 Open; Finance/CA, Security & Architecture Reviews Preserved)  
**Authority:** Blueprint v0.2 §11; Decision Register v0.7 §7; PRD v1 Draft §14  
**Scope:** Architecture discovery, integration mapping, and authoritative implementation of Phase 2D.1 (`orders.cancel`) and Phase 2D.2 (`menu.price.update` & `menu.price.override` staff business flow integration).

---

## 1. Repository Files & Functions Inspected

The following existing implementations, schemas, and routes were inspected directly to establish actual call chains,
state machines, and transaction boundaries:

### Domain Services & Handlers

- **`services/api/src/domain/order-service.ts`**
  - `submitCustomerOrder(tx, input)`: Customer QR order creation, item lookup, price snapshotting, integer paise
    calculations, and idempotency key caching.
- **`services/api/src/domain/staff-order-service.ts`**
  - `listStaffOrders(tx, principal, outletId, options)`: Read-only listing of outlet orders.
  - `acceptStaffOrderAtomic(tx, principal, orderId, idempotencyKey)`: Atomic transition from `AwaitingStaffAcceptance`
    to `Released`, daily order numbering (`#001`), table session binding, and bill aggregation.
- **`services/api/src/domain/menu-service.ts`**
  - `getPublishedMenuForOutlet(tx, tenantId, outletId)`: Resolves active categories and items merged with
    `menu_item_outlet_overrides` (availability & base price).
- **`services/api/src/domain/approval-service.ts`**
  - `defaultActionHandlerRegistry`: Built-in handlers for `orders.cancel` (lines 267–302) and `menu.price.update` (lines
    304–333).
  - `createApprovalPolicy`: Policy creation with expiry (5m–1440m) and optional threshold.
  - `resolveApprovalPolicy(tx, tenantId, actionType, outletId)`: Outlet-first fallback to tenant-wide policy resolution.
  - `createApprovalRequest(tx, params, notificationService)`: Validates policy, evaluates monetary threshold, enforces
    no-self-approval, captures immutable snapshots, and catches idempotency races.
  - `approveRequest(tx, params, notificationService)`: Enforces approver authority (direct manager or authorized
    delegate) and transitions state to `Approved`.
  - `rejectRequest(tx, params, notificationService)`: Terminal rejection transition.
  - `withdrawApprovalRequest(tx, params, notificationService)`: Initiator-only cancellation before finalization.
  - `executeApprovedAction(tx, params, notificationService)`: Row-locks request, verifies status (`Approved`) and
    execution status (`not_executed`), verifies deep semantic payload equality against `payload_snapshot`, executes
    registered `TypedActionHandler`, updates execution markers, and writes immutable audit log.
  - `processExpiredRequests(tx, tenantId, notificationService)`: Sweeps database-expired requests.
- **`services/api/src/domain/rbac-service.ts`**
  - `authorize(tx, params)`: Evaluates staff session validity, tenant isolation, Business Owner root authority, and
    outlet-scoped role permissions.
  - `PERMISSION_CATALOG`: Standard catalog containing `orders.create`, `orders.accept`, `orders.cancel`,
    `pos.collect_payment`, `pos.discount.apply`, `pos.refund`, `menu.price.update`, `kds.ticket.update`, `staff.manage`,
    `roles.manage`, `reports.view`.
- **`services/api/src/domain/qr-resolver.ts`**
  - `resolveQrContext(db, token)`: Resolves opaque QR tokens to service context and outlet.

### API Routes & Middleware

- **`services/api/src/modules/customer/customer.routes.ts`**
  - `GET /customer/v1/qr/:token`: Resolves QR context (fails closed with 501 pending SP-11 guest session issuance).
  - `GET /customer/v1/menu`: Protected customer menu query (501 pending SP-11).
  - `POST /customer/v1/orders`: Customer order placement (501 pending SP-11).
- **`services/api/src/modules/staff/staff.routes.ts`**
  - `preHandler` hook: Verifies Bearer Supabase JWT via `SupabaseJwtVerifier` and resolves staff identity via
    `withStaffAuthResolutionTransaction`.
  - `GET /staff/v1/orders`: Lists orders under `withStaffTenantTransaction`.
  - `POST /staff/v1/orders/:id/accept`: Accepts and releases orders under `withStaffTenantTransaction`.
  - `GET /staff/v1/sessions`: Device session listing.
  - `POST /staff/v1/sessions/:id/revoke`: Device session revocation.
  - `POST /staff/v1/sessions/revoke-all`: Revoke all sessions.

### Database Infrastructure & Schemas

- **`packages/db/src/infra/transaction-context.ts`**
  - `withStaffTenantTransaction<T>(db, principal, callback, options)`: Sets `app.current_tenant_id` for PostgreSQL RLS
    and validates outlet assignment.
  - `withStaffAuthResolutionTransaction`: Validates Supabase JWT claims, maps staff identity, and checks session
    validity against `staff_sessions`.
- **`packages/db/src/schema/orders.ts`**: `orders`, `orderLines`, `outletOrderCounters`.
- **`packages/db/src/schema/bills.ts`**: `bills`.
- **`packages/db/src/schema/menu.ts`**: `menuCategories`, `menuItems`, `menuItemOutletOverrides`.
- **`packages/db/src/schema/approvals.ts`**: `approvalPolicies`, `approvalRequests`, `approvalDelegations`,
  `approvalAuditLogs`.
- **`packages/db/src/schema/rbac.ts`**: `permissions`, `roleTemplates`, `rolePermissions`, `staffRoleAssignments`,
  `roleAuditLogs`.

---

## 2. Sensitive-Action Integration Inventory

Below is the comprehensive operational inventory across current and planned ASSO QR Order capabilities:

| Action                                 | API Route                          | Domain Service                                         | Database Mutation                                                                                             | Existing Permission Check                                             | Transaction Boundary             | Approval Handler                                     | Integration Point                                              | Risk     | Recommendation                                                                                                                                 |
| -------------------------------------- | ---------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **`orders.create`** (Customer)         | `POST /customer/v1/orders`         | `submitCustomerOrder` (`order-service.ts`)             | `INSERT orders`, `INSERT order_lines`, `INSERT/UPDATE idempotency_keys`                                       | Guest Session validation (Pending SP-11)                              | `tx` (Caller passes transaction) | None                                                 | N/A (Standard customer action)                                 | Low      | **Direct Execution** (No approval required; customer self-service)                                                                             |
| **`orders.accept`** (Staff)            | `POST /staff/v1/orders/:id/accept` | `acceptStaffOrderAtomic` (`staff-order-service.ts`)    | `UPDATE orders`, `INSERT/UPDATE outlet_order_counters`, `INSERT/UPDATE table_sessions`, `INSERT/UPDATE bills` | `staff_outlet_assignments` check (Missing `orders.accept` RBAC check) | `withStaffTenantTransaction`     | None                                                 | Pre-release check                                              | Low/Med  | **Direct Execution** with RBAC permission check; operational flow must not block kitchen release                                               |
| **`orders.cancel`** (Staff)            | `POST /staff/v1/orders/:id/cancel` | `cancelStaffOrderOperation` (`staff-order-service.ts`) | `UPDATE orders SET status = 'Cancelled', terminal_at = now()`, `INSERT role_audit_logs`                       | `orders.cancel` evaluated via `assertAuthorized`                      | `withStaffTenantTransaction`     | `orders.cancel` (`defaultActionHandlerRegistry`)     | Route interception before mutation; threshold-based 200 vs 202 | **High** | **Integrated in Phase 2D.1**: Threshold check triggers 202 approval flow; direct cancellation executes via shared `cancelStaffOrderOperation`. |
| **`orders.complete`** (Staff/POS)      | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | `UPDATE orders SET status = 'Completed'`                                                                      | `orders.complete` (Not yet in catalog)                                | None                             | None                                                 | Post-settlement closure                                        | Low      | **Direct Execution** upon bill settlement; automatic lifecycle event                                                                           |
| **`menu.price.update`** (Master)       | _Not Implemented_ (Route missing)  | Built-in handler only (`approval-service.ts`)          | `UPDATE menu_items SET master_price_paise = ...`                                                              | `menu.price.update` in catalog (Not enforced in handler)              | `tx` in `executeApprovedAction`  | `menu.price.update` (`defaultActionHandlerRegistry`) | Route entrypoint before catalog mutation                       | **High** | **Approval Required** for operational staff; direct execution for Business Owner / General Manager                                             |
| **`menu.price.override`** (Outlet)     | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | `INSERT/UPDATE menu_item_outlet_overrides SET override_price_paise = ...`                                     | `menu.price.update` in catalog                                        | None                             | _Missing_ (No handler exists)                        | Route entrypoint before override mutation                      | **High** | **Approval Required** when outlet price deviates from master beyond policy tolerance                                                           |
| **`menu.availability.toggle`** (86ing) | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | `INSERT/UPDATE menu_item_outlet_overrides SET is_available = ...`                                             | None                                                                  | None                             | None                                                 | Immediate operational action                                   | Low      | **Direct Execution** (Operational 86ing must not be delayed by approval)                                                                       |
| **`pos.collect_payment`**              | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | Derived payment records (Tables not yet implemented)                                                          | `pos.collect_payment` in catalog                                      | None                             | None                                                 | Cashier POS checkout                                           | Medium   | **Direct Execution** (Standard cashier function)                                                                                               |
| **`pos.discount.apply`**               | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | `UPDATE bills SET total_payable_paise = ...`                                                                  | `pos.discount.apply` in catalog                                       | None                             | _Missing_                                            | Pre-bill presentation                                          | **High** | **Approval Required** if discount exceeds cashier discretionary threshold (DEC-058)                                                            |
| **`pos.refund`**                       | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | Refund records (Tables not yet implemented)                                                                   | `pos.refund` in catalog                                               | None                             | _Missing_                                            | Post-payment exception flow                                    | **High** | **Approval Required** for manager authorization; strict ledger reconciliation                                                                  |
| **`pos.bill_write_off`**               | _Not Implemented_ (Route missing)  | _Not Implemented_                                      | `UPDATE bills SET status = 'Closed', closure_kind = 'WrittenOff'`                                             | DEC-058 Manager authorization                                         | None                             | _Missing_                                            | Walkout / irrecoverable loss                                   | **High** | **Approval Required** (Walkout closure must not reduce tax base; requires manager signoff)                                                     |
| **`approvals.delegate`**               | _Not Implemented_ (Route missing)  | `createApprovalDelegation` (`approval-service.ts`)     | `INSERT approval_delegations`, `INSERT role_audit_logs`                                                       | `approvals.delegate` check                                            | `withStaffTenantTransaction`     | N/A (Delegation engine primitive)                    | Pre-delegation creation                                        | Medium   | **Direct Execution** by authorized managers; subject to pre-existing permission invariants                                                     |

---

## 3. Review of Existing Approval Handlers

### 3.1 `orders.cancel` Handler Review

```typescript
// services/api/src/domain/approval-service.ts (lines 267-302)
defaultActionHandlerRegistry.register('orders.cancel', async (tx, { tenantId, outletId, payload }) => {
  const { orderId, reason } = payload || {};
  // ...
  const res: any = await tx.execute(sql`
      UPDATE "orders"
      SET 
        "status" = 'Cancelled',
        "terminal_at" = now()
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" = ${orderId}::uuid
        ${outletId ? sql`AND "outlet_id" = ${outletId}::uuid` : sql``}
        AND "status" IN ('Placed', 'Accepted', 'Released', 'AwaitingStaffAcceptance')
      RETURNING "id", "daily_order_number", "status"
    `);
  // ...
});
```

#### Detailed Findings & Deficiencies

1. **Schema Check-Constraint Status Mismatch**:
   - The query checks `AND "status" IN ('Placed', 'Accepted', 'Released', 'AwaitingStaffAcceptance')`.
   - In `packages/db/src/schema/orders.ts`, the check constraint `chk_orders_status_valid` specifies:
     `status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')`.
   - `'Placed'` and `'Accepted'` are obsolete status strings from legacy PRD drafts and do not exist in the active
     schema.
   - Conversely, `'AwaitingPayment'` (pay-first flow) is a valid active status in the schema, but is **omitted** from
     the cancellable status list in `orders.cancel`.
2. **Financial Liability Decoupling (Critical Gap)**:
   - When an order transitions to `Released`, it is atomically bound to an open bill (`bills.subtotal_paise`,
     `bills.total_payable_paise`).
   - If an approved cancellation executes for a `Released` order, the handler updates `orders.status = 'Cancelled'`, but
     **does not adjust or recalculate the linked bill**.
   - As a result, the customer bill remains liable for items that have been cancelled, violating financial consistency
     invariants (Blueprint §4, Decision Register §5.5).
3. **Table Session Invariant Gaps**:
   - The handler does not inspect whether the order's `table_sessions` row has other active orders, nor does it
     transition or release the table session if this was the sole order.
4. **Order Lifecycle Audit Trail**:
   - The handler writes an entry to `approval_audit_logs`, but does not emit a domain-level order cancellation audit
     event or record `cancelled_by_staff_id` on the order record itself.

### 3.2 `menu.price.update` Handler Review

```typescript
// services/api/src/domain/approval-service.ts (lines 304-333)
defaultActionHandlerRegistry.register('menu.price.update', async (tx, { tenantId, payload }) => {
  const { menuItemId, newPricePaise } = payload || {};
  // ...
  const res: any = await tx.execute(sql`
    UPDATE "menu_items"
    SET 
      "master_price_paise" = ${newPricePaise}
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${menuItemId}::uuid
    RETURNING "id", "name", "master_price_paise"
  `);
  // ...
});
```

#### Detailed Findings & Deficiencies

1. **Scope Confusion: Master Catalog vs. Outlet Overrides**:
   - The handler exclusively mutates `menu_items.master_price_paise` (the brand-wide master catalog).
   - In ASSO QR Order architecture (SP-01B), individual outlets may configure
     `menu_item_outlet_overrides.override_price_paise`.
   - In both `menu-service.ts` (`getPublishedMenuForOutlet`) and `order-service.ts` (`submitCustomerOrder`), pricing
     uses: `COALESCE(o.override_price_paise, m.master_price_paise)`.
   - If an outlet has established an outlet price override, updating `master_price_paise` has **zero effect** on that
     outlet's actual customer-facing price.
   - The handler does not distinguish whether a price update was intended for the master catalog or for a specific
     outlet override.
2. **Integer Precision & Validation**:
   - The handler checks `typeof newPricePaise !== 'number' || newPricePaise < 0`, but does not assert
     `Number.isInteger(newPricePaise)`. A floating-point value (e.g. `299.50`) would truncate or cause rounding
     anomalies when persisted to PostgreSQL `integer`.
3. **Item Status Validation**:
   - Does not verify whether `menu_items.is_active = true`. A price update could be executed against a deleted/inactive
     menu item.

---

## 4. Proposed Integration Architecture: Unified Interception Pattern

To integrate approval workflows into real business operations without code duplication, the system should adopt the
**Unified Interception Pattern**.

```
                   [Staff / Client Request]
                              │
                              ▼
        ┌───────────────────────────────────────────┐
        │ 1. Authentication & Session Resolution    │
        │    (withStaffAuthResolutionTransaction)   │
        └─────────────────────┬─────────────────────┘
                              │
                              ▼
        ┌───────────────────────────────────────────┐
        │ 2. RBAC Permission & Outlet Authorization │
        │    (authorize: checks role & scope)       │
        └─────────────────────┬─────────────────────┘
                              │
                              ▼
        ┌───────────────────────────────────────────┐
        │ 3. Pre-condition & State Validation       │
        │    (Validate target entity, locks, rules) │
        └─────────────────────┬─────────────────────┘
                              │
                              ▼
        ┌───────────────────────────────────────────┐
        │ 4. Policy Resolution & Threshold Check    │
        │    (resolveApprovalPolicy)                │
        └─────────────────────┬─────────────────────┘
                              │
               Is Approval Required for Action?
                     /                  \
             NO (Below threshold       YES (Above threshold
              or policy disabled)       or policy mandatory)
                   /                      \
                  ▼                        ▼
    ┌───────────────────────────┐    ┌───────────────────────────────────┐
    │ 5a. Direct Atomic         │    │ 5b. Approval Request Creation     │
    │     Execution             │    │     (createApprovalRequest)       │
    │  - Call Typed Handler     │    │  - Capture Immutable Snapshots    │
    │  - Mutate target entities │    │  - Set Pending status             │
    │  - Commit business audit  │    │  - Buffer notifications           │
    └─────────────┬─────────────┘    └─────────────────┬─────────────────┘
                  │                                    │
                  ▼                                    ▼
           [200 OK Response]                   [202 Accepted Response]
                                             (Returns approval_request_id)
                                                       │
                                                       ▼
                                     ┌───────────────────────────────────┐
                                     │ 6. Out-of-Band Decision           │
                                     │    (approveRequest / reject)      │
                                     └─────────────────┬─────────────────┘
                                                       │
                                                If Approved:
                                                       │
                                                       ▼
                                     ┌───────────────────────────────────┐
                                     │ 7. Atomic Approved Execution      │
                                     │    (executeApprovedAction)        │
                                     │  - Re-verify target state         │
                                     │  - Call SAME Typed Handler        │
                                     │  - Lock executed status           │
                                     │  - Commit audit atomically        │
                                     └─────────────────┬─────────────────┘
                                                       │
                                                       ▼
                                              [Target Mutation Done]
```

### Key Principles of the Architecture

1. **Single Source of Mutation Logic**: The business mutation lives strictly inside the registered `TypedActionHandler`.
   Neither the direct route nor the approval engine writes ad-hoc UPDATE queries.
2. **Deterministic Interception**: The business endpoint checks `resolveApprovalPolicy`. If the policy is disabled or
   the request is below `threshold_amount_paise`, the handler executes immediately within the current transaction. If
   approval is required, an approval request is created and returned with `202 Accepted`.
3. **No Execution Before Required Approval**: If approval is required, zero mutations occur on the target entity during
   step 5b.
4. **Target State Re-Validation**: At step 7 (`executeApprovedAction`), the handler must re-validate that the target
   entity (e.g. order) has not transitioned to an ineligible state during the pending approval window.

---

## 5. Integration Risks & Mitigation Strategies

| Risk Category                         | Specific Risk Scenario                                                                                                                                    | Impact                                                                                               | Mitigation Strategy                                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **State Drift**                       | An order is submitted for cancellation. While the approval request is `Pending`, the kitchen marks the order `Completed` or the cashier settles the bill. | Approved cancellation attempts to execute against an already completed or settled order.             | Handlers must row-lock the target (`SELECT ... FOR UPDATE`) and verify status before mutation. Fail closed with `409 order_state_drift` if state has advanced. |
| **Price Drift**                       | A price increase request is pending approval. A manager independently updates the price directly.                                                         | Executing approval overwrites subsequent legitimate price changes.                                   | Snapshot comparison: Verify current database price against `policy_snapshot.originalPricePaise` before applying update.                                        |
| **Financial De-synchronization**      | Cancelling a `Released` order removes the order line items from kitchen display, but leaves the bill total unadjusted.                                    | Invariant violation: `total_payable_paise` does not match active line items. Financial audit defect. | Handler for `orders.cancel` must atomically adjust `bills.subtotal_paise` and `bills.total_payable_paise` within the same transaction.                         |
| **Concurrency & Duplicate Execution** | Two approvers approve simultaneously, or an execution request is submitted twice concurrently.                                                            | Double-cancellation, duplicate inventory adjustments, or conflicting audit logs.                     | Row-level locking on `approval_requests FOR UPDATE`. Handled by Phase 2C.1 concurrency controls.                                                               |
| **Scope Incoherence**                 | An approval policy is tenant-wide, but the order is outlet-specific. A manager from Outlet B attempts to approve an Outlet A request.                     | Cross-outlet privilege escalation.                                                                   | Enforced by `verifyApproverAuthority`: approvers must hold the permission at the target outlet or tenant-wide.                                                 |
| **Staff Lifecycle Invalidation**      | Initiator or approver is deactivated, or has their session revoked, while an approval request is in-flight.                                               | Unauthenticated or rogue approvals execute.                                                          | `approveRequest` dynamically queries `staff_users.is_active` and valid active sessions.                                                                        |
| **Policy Modification Race**          | Business Owner changes the approval threshold from 5000 paise to 20000 paise while a 10000 paise request is `Pending`.                                    | Dispute over whether request was governed by original or updated policy.                             | Phase 2C.1 `policy_snapshot` captures the exact policy rules at request initiation time.                                                                       |
| **Notification Reliability**          | External webhook or push notification fails during direct or approved execution.                                                                          | Notification delivery guarantee violated or transaction rolled back due to third-party timeout.      | Notifications buffered in memory via `TransactionalNotificationCollector`; durable delivery kept Open under Q-084.                                             |

---

## 6. Implementation Order & Phased Roadmap

To introduce sensitive-action integrations safely without breaking existing functionality:

### Phase 2D.1: Order Cancellation Integration (`orders.cancel`)

1. Refactor `orders.cancel` handler in `approval-service.ts`:
   - Align status check with schema: `('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released')`.
   - Reject cancellation of `Completed`, `Rejected`, `Expired`, or `Cancelled` orders.
   - Atomically deduct cancelled order amount from linked open bill (`bills.subtotal_paise`,
     `bills.total_payable_paise`).
2. Implement staff cancellation endpoint: `POST /staff/v1/orders/:id/cancel`:
   - Resolves policy for `orders.cancel`.
   - Executes directly if below threshold or policy disabled.
   - Intercepts and returns `202 Accepted` (`approval_request_id`) if approval required.
3. Add full PGlite automated test coverage for direct and approved cancellation flows.

### Phase 2D.2: Menu Price Modification Integration (`menu.price.update` & `menu.price.override`)

1. Refactor `menu.price.update` handler:
   - Enforce `Number.isInteger(newPricePaise)`.
   - Support master catalog updates (`menu_items.master_price_paise`).
2. Introduce typed handler for outlet overrides: `menu.price.override`:
   - Mutates `menu_item_outlet_overrides.override_price_paise`.
   - Scoped strictly by `tenant_id` and `outlet_id`.
3. Implement staff endpoints:
   - `PUT /staff/v1/menu/items/:id/price` (master price).
   - `PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price` (outlet override).
4. Add automated tests verifying threshold gating and override resolution.

### Phase 2D.3: Future Sensitive Actions (Phase 3+ Readiness)

1. Defer payment, refund, write-off, and discount approvals until billing and payment engines (Phases 3/4) are unlocked
   by Product Owner and CA confirmation (B-01, KG-01).

---

## 7. Required Automated Tests for Integration

When implementation begins, the test suite must assert:

1. **Direct Execution Below Threshold**:
   - Staff member with `orders.cancel` permission initiates cancellation for order below policy threshold.
   - Order transitions to `Cancelled` immediately without creating `approval_requests` row.
   - Linked bill is adjusted atomically.
2. **Approval Interception Above Threshold**:
   - Staff member initiates cancellation for order above policy threshold.
   - Request returns `202 Accepted` with `approval_request_id`.
   - Order remains in original status (`AwaitingStaffAcceptance` / `Released`).
   - Target is NOT mutated until explicit approval and execution.
3. **State Drift Rejection**:
   - Order is approved for cancellation, but target order is marked `Completed` before execution.
   - `executeApprovedAction` fails closed with 409 conflict; order remains `Completed`.
4. **Scope & RBAC Verification**:
   - Non-manager staff member attempting direct execution without permission fails closed with 403 `permission_denied`.
   - Manager from unassigned outlet fails closed with 403 `outlet_scope_denied`.
5. **Atomic Bill & Order Mutation Rollback**:
   - Simulated failure during bill adjustment completely rolls back order cancellation.

---

## 8. Decisions Requiring Product Owner Approval

The following decisions remain **OPEN** and must not be unilaterally resolved during Phase 2D:

- **Q-080 (Role-to-Permission Default Catalog)**: Whether `orders.cancel` and `menu.price.update` should be enabled by
  default for the `Manager` role template.
- **Q-081 (Idempotency Expiry & Concurrency Windows)**: Whether approval request idempotency keys should expire or
  remain permanently unique per tenant.
- **Q-082 (Multi-Resource Execution Atomicity)**: Semantics for multi-target actions (e.g. bulk order cancellation or
  bulk menu price updates).
- **Q-083 (Currency & Monetary Threshold Governance)**: Statutory multi-currency rules and default monetary thresholds
  (e.g. default cancellation approval threshold: ₹500 vs. ₹1,000).
- **Q-084 (Transactional Outbox for Notifications)**: Durable external webhook delivery guarantee vs. in-memory buffered
  notification.
- **Q-085 (Delegation Revocation on Staff Role Demotion)**: Automated vs. manual revocation of approval delegations when
  a delegator's role is demoted.
- **DEC-058 / B-01 / KG-01**: Cashier void window, tax document timing, and statutory write-off policies (strictly
  blocked pending CA confirmation).

---

## 9. Explicitly Excluded Work

To adhere strictly to Phase 2D Step 1 boundaries:

- **No public Fastify routes exposed** for approval submission or management.
- **No frontend screens created**.
- **No database migrations created**.
- **No changes to historical migrations (`0000`–`0011`)**.
- **No hosted Supabase access, remote DDL/DML, or external network requests**.
- **No modification of billing, payments, tax, or refund logic**.

---

## 10. Summary & Readiness Assessment

The ASSO QR Order backend contains a battle-hardened approval engine (Phase 2C / 2C.1 / 2C.1.1) with robust concurrency,
snapshot immutability, and transactional notification buffering. However, existing business flows (`order-service.ts`,
`staff-order-service.ts`) currently operate independently of the approval engine.

Integrating sensitive actions requires:

1. Aligning the `orders.cancel` handler with database check constraints and bill aggregation invariants.
2. Introducing the Unified Interception Pattern at the API route layer.
3. Adding outlet-specific price override capabilities to `menu.price.update`.

The repository is fully prepared to implement **Phase 2D.1 (`orders.cancel` Integration)** upon Product Owner sign-off.

---

## 11. Phase 2D.1 Order Cancellation Integration Specification & Verification

### 11.1 Authoritative Endpoint Contract

- **Route:** `POST /staff/v1/orders/:id/cancel`
- **Request Headers:**
  - `Authorization: Bearer <supabase_jwt>` (Mandatory)
  - `Idempotency-Key: <unique_string>` (Optional but recommended)
- **Request Body:**
  ```json
  {
    "reason": "Customer walked out before preparation",
    "idempotencyKey": "optional-key-in-body"
  }
  ```
- **Responses:**
  - `200 OK`: Direct cancellation executed (order total < approval policy threshold).
    ```json
    {
      "status": "cancelled",
      "order_id": "uuid",
      "outlet_id": "uuid",
      "daily_order_number": null,
      "previous_status": "AwaitingStaffAcceptance",
      "terminal_at": "2026-11-03T02:00:00.000Z",
      "reason": "Customer walked out before preparation"
    }
    ```
  - `202 Accepted`: Order requires manager/peer approval (order total >= approval policy threshold).
    ```json
    {
      "status": "approval_required",
      "approval_request_id": "uuid",
      "action_type": "orders.cancel",
      "target_id": "uuid",
      "target_type": "order",
      "expires_at": "2026-11-03T02:15:00.000Z",
      "request": { ... }
    }
    ```
  - `401 Unauthorized`: Missing, expired, or revoked staff session token.
  - `403 Forbidden`: Staff member lacks `orders.cancel` permission or is out of outlet scope (`outlet_scope_denied`).
  - `404 Not Found`: Order does not exist in the authenticated tenant (`order_not_found`).
  - `409 Conflict`:
    - Linked bill or table session: `cancellation_requires_billing_resolution`.
    - Already cancelled: `order_already_cancelled`.
    - Terminal order: `order_already_terminal`.
    - Non-cancellable state: `order_ineligible_for_cancellation`.
    - Differing payload on idempotency retry: `idempotency_conflict`.

### 11.2 Shared Authoritative Mutation: `cancelStaffOrderOperation`

Located in `services/api/src/domain/staff-order-service.ts`:

- **Execution Context:** Invoked directly within a PostgreSQL transaction (`tx`) by both
  `POST /staff/v1/orders/:id/cancel` and the registered `orders.cancel` action handler in `approval-service.ts`.
- **Row-Level Concurrency:** Executes `SELECT ... FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE` to serialize
  concurrent cancellation requests.
- **Financial Safety Enforcement:**
  - Strictly checks:
    `if (order.bill_id !== null || order.session_id !== null) throw new DomainError('cancellation_requires_billing_resolution', ..., 409);`
  - Zero bill totals, tax documents, or table session records are mutated.
- **State Transition:** Updates `orders SET status = 'Cancelled', terminal_at = now()` and preserves daily numbering and
  business date.
- **Audit Logging:** Inserts append-only record into `role_audit_logs` capturing `order_cancelled`, actor ID, previous
  status, and monetary value.

### 11.3 Approval Handler Delegation & Snapshot Immutability

In `services/api/src/domain/approval-service.ts`:

- The registered `orders.cancel` action handler validates that `payload.orderId === targetId`.
- Delegates directly to `cancelStaffOrderOperation(tx, ...)`.
- Re-evaluates target state at approval execution time to reject state drift (e.g. order transitioned to
  Released/Bill-linked while approval was pending).
- If execution fails or rolls back, `execution_status` remains `not_executed` and no side effects persist.

### 11.4 Automated Verification Coverage

- **Isolated PGlite Database Suite (`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`):**
  - **Suite 17 (15 tests, Suite 17.1 - 17.15):** Tested malformed UUID inputs (400), RBAC permission enforcement (403),
    cross-outlet scoping (403), cross-tenant isolation (404), direct cancellation (200), already cancelled/terminal
    rejections (409), financial safety bill-link fail-closed (409), policy threshold approval requirement (202),
    rejected request safety, approved request atomic execution, state drift detection (409), target mismatch guard,
    transaction atomicity and rollback, concurrent race serialization, and fail-closed when no eligible approvers exist.
- **Fastify HTTP Integration Suite (`services/api/src/tests/api-integration.test.mjs`):**
  - **Tests 30 - 39 (10 tests):** End-to-end HTTP tests with real JWT tokens, session verification, RBAC permissions,
    outlet scope, cross-tenant isolation, financial safety fail-closed, direct cancellation 200, identical idempotency
    200 cache, differing payload 409 conflict, approval-required 202, and approval identical idempotency 202 cache.

---

## 12. Phase 2D.2 Menu Price Modification Integration Specification & Verification

### 12.1 Authoritative Endpoint Contracts

#### A. Master Menu Price Modification
- **Route:** `PUT /staff/v1/menu/items/:id/price`
- **Request Headers:**
  - `Authorization: Bearer <supabase_jwt>` (Mandatory)
  - `Idempotency-Key: <unique_string>` (Optional but recommended)
- **Request Body:**
  ```json
  {
    "new_price_paise": 35000
  }
  ```
- **Responses:**
  - `200 OK`: Direct master price update executed (new price < approval policy threshold or no policy configured).
    ```json
    {
      "status": "updated",
      "menu_item_id": "uuid",
      "name": "Paneer Butter Masala",
      "previous_master_price_paise": 25000,
      "new_master_price_paise": 35000,
      "updated_at": "2026-11-03T02:00:00.000Z"
    }
    ```
  - `202 Accepted`: Approval request created (new price >= approval policy threshold).
    ```json
    {
      "status": "approval_required",
      "approval_request_id": "uuid",
      "action_type": "menu.price.update",
      "target_id": "uuid",
      "target_type": "menu_item",
      "expires_at": "2026-11-03T02:15:00.000Z",
      "request": { ... }
    }
    ```

#### B. Outlet Menu Price Override (Create / Update)
- **Route:** `PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price`
- **Request Headers:**
  - `Authorization: Bearer <supabase_jwt>` (Mandatory)
  - `Idempotency-Key: <unique_string>` (Optional but recommended)
- **Request Body:**
  ```json
  {
    "override_price_paise": 42000
  }
  ```
- **Responses:**
  - `200 OK`: Override created or updated directly.
    ```json
    {
      "status": "overridden",
      "menu_item_id": "uuid",
      "outlet_id": "uuid",
      "name": "Paneer Butter Masala",
      "operation": "create",
      "previous_override_price_paise": null,
      "new_override_price_paise": 42000,
      "master_price_paise": 35000,
      "effective_price_paise": 42000,
      "updated_at": "2026-11-03T02:00:00.000Z"
    }
    ```
  - `202 Accepted`: Approval request created (override price >= approval policy threshold).

#### C. Outlet Menu Price Override Removal (Restore Master Price)
- **Route:** `DELETE /staff/v1/outlets/:outletId/menu/items/:id/override-price`
- **Request Headers:**
  - `Authorization: Bearer <supabase_jwt>` (Mandatory)
  - `Idempotency-Key: <unique_string>` (Optional)
- **Responses:**
  - `200 OK`: Override removed; price inheritance restored to `master_price_paise`.
    ```json
    {
      "status": "override_removed",
      "menu_item_id": "uuid",
      "outlet_id": "uuid",
      "name": "Paneer Butter Masala",
      "operation": "remove",
      "previous_override_price_paise": 42000,
      "new_override_price_paise": null,
      "master_price_paise": 35000,
      "effective_price_paise": 35000,
      "updated_at": "2026-11-03T02:00:00.000Z"
    }
    ```

### 12.2 Shared Authoritative Domain Operations

Located in `services/api/src/domain/menu-service.ts`:

1. **`updateMasterMenuItemPriceOperation(tx, input)`**:
   - Strictly enforces integer paise (`Number.isInteger(newPricePaise) && newPricePaise >= 0`).
   - Scoped to tenant via PostgreSQL RLS and tenant condition check.
   - Row-locks target item `SELECT ... FROM menu_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`.
   - Fails closed with 409 `menu_item_inactive` if `is_active = false`.
   - Mutates `master_price_paise = $1, updated_at = now()`.
   - Commits atomic append-only audit record into `role_audit_logs`.

2. **`overrideOutletMenuItemPriceOperation(tx, input)`**:
   - Supports `create`, `update`, and `remove` operations.
   - Scoped strictly by `tenant_id` and `outlet_id`.
   - Row-locks menu item and existing override record `FOR UPDATE`.
   - When removing an override, sets `override_price_paise = NULL` to restore master inheritance while preserving operational availability flags (`is_available`).
   - Calculates effective price dynamically: `COALESCE(override_price_paise, master_price_paise)`.
   - Commits atomic append-only audit record into `role_audit_logs`.

### 12.3 Approval Handler Delegation & Snapshot State-Drift Protection

Located in `services/api/src/domain/approval-service.ts`:

1. **`menu.price.update` Handler**:
   - Extracts `previousMasterPricePaise` and `newPricePaise` from snapshot payload.
   - Compares snapshot `previousMasterPricePaise` against current database price (`item.master_price_paise`).
   - If current DB price differs from snapshot (indicating an out-of-band price update during the approval window), fails closed with 409 `price_state_drift`.
   - Upon verification, delegates directly to `updateMasterMenuItemPriceOperation`.

2. **`menu.price.override` Handler**:
   - Extracts `previousOverridePricePaise`, `overridePricePaise`, and `operation` from snapshot payload.
   - Compares snapshot `previousOverridePricePaise` against current database override price.
   - If current override price differs from snapshot, fails closed with 409 `price_state_drift`.
   - Upon verification, delegates directly to `overrideOutletMenuItemPriceOperation`.

### 12.4 Database Migration & Schema Alterations

- **Migration `0012_menu_price_override_permission.sql`**:
  - Seeds `menu.price.override` permission into `permissions` catalog (`ON CONFLICT ("id") DO NOTHING`).
  - Grants least-privilege `UPDATE` on `menu_items` and `INSERT, UPDATE, DELETE` on `menu_item_outlet_overrides` to runtime role `asso_app_user`.
  - Drops `NOT NULL` constraint on `idempotency_keys.outlet_id` to allow brand-wide tenant operations.
  - Adds partial unique index `uq_idempotency_keys_tenant_scope` on `(tenant_id, scope, idempotency_key)` where `outlet_id IS NULL`.
- **Journal Updated**: `packages/db/migrations/meta/_journal.json` registered entry for migration `0012`.

### 12.5 Automated Verification Coverage

- **Database Test Suite (`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`):**
  - **Suite 18 (20 tests, Suite 18.1 - 18.20):** Verified master price update, negative price rejection, non-integer price rejection, cross-tenant item 404, inactive item 409, override creation, `COALESCE` effective price resolution, override independence from master updates, override updates, override removal restoring master inheritance, duplicate creation 409, cross-tenant override 404, threshold gating 202, price-drift rejection 409, approved duplicate execution prevention, atomic audit failure rollback, outlet override drift detection, runtime role DELETE rejection on overrides (42501), cross-tenant idempotency isolation without data leakage, and tenant-scoped partial unique index enforcement.
  - **Suite Summary:** 230 Passed | 0 Failed | 0 Unsupported.
- **Fastify HTTP Integration Suite (`services/api/src/tests/api-integration.test.mjs`):**
  - **Tests 40 - 48 (9 tests):** Direct master price update 200, invalid price validation 400, approval-required master update 202, override creation 200, override update 200, override removal 200, cross-outlet authorization rejection 403, approval-required override 202, and idempotency key conflict 409.
  - **API Suite Summary:** 79 Passed | 0 Failed | 0 Skipped.

---

## 13. Phase 2D.2.1 Menu Price Policy & Database Privilege Verification

### 13.1 Approval Threshold Semantics & Q-083 Status
- **Code Locations:**
  - `services/api/src/modules/staff/staff.routes.ts` (lines 566–568, 839–841, 1079–1081)
  - `services/api/src/domain/approval-service.ts` (lines 981–985)
- **Current Semantics:** Master-price (`menu.price.update`) and outlet-override (`menu.price.override`) threshold comparisons evaluate against the requested new price (`if (newPricePaise < Number(policy.threshold_amount_paise)) approvalRequired = false`), while override removal evaluates against the previous override price (`if (previousOverridePricePaise < Number(policy.threshold_amount_paise)) approvalRequired = false`).
- **Governance:** This implementation is recorded strictly as technical verification of the active codebase and must NOT be interpreted as final Product Owner approval. Product Owner decision on absolute target price vs. delta-based (`|new - old|`) vs. percentage-based (`|new - old| / old`) vs. directional price-decrease thresholding remains OPEN under **Q-083**.

### 13.2 Runtime Database Privilege Hardening (Migration 0013)
- **Inspection Finding:** All code paths for `menu_item_outlet_overrides` in `services/api/src/domain/menu-service.ts` exclusively utilize `SELECT`, `INSERT`, and `UPDATE` (override removal explicitly updates `override_price_paise = NULL` to retain availability flags). The runtime role `asso_app_user` does not require `DELETE`.
- **Forward-Only Migration:** Created `packages/db/migrations/0013_revoke_menu_override_delete.sql` to revoke `DELETE ON TABLE "menu_item_outlet_overrides"` from `asso_app_user`.
- **Verification:** Verified via PGlite in Suite 18.18 that executing `DELETE FROM "menu_item_outlet_overrides"` as `asso_app_user` is rejected with SQLSTATE `42501` (permission denied).

### 13.3 Idempotency Lifecycle, Provenance & Q-081 Status
- **Historical 24-Hour TTL Provenance:** Predates Phase 2D.2. Originates from PRD §QR-010, Decision Register DEC-039 / SP-04 (Choice 15.5B provisional), Phase 1 customer order placement (`submitCustomerOrder`), and Phase 2D.1 staff order cancellation (`cancelStaffOrderOperation`). In Phase 2D.2, `NOW() + INTERVAL '24 hours'` was inherited consistently.
- **Tenant Isolation:** Enforced via composite indexes (`(tenant_id, outlet_id, scope, idempotency_key)` and `(tenant_id, scope, idempotency_key)` WHERE `outlet_id IS NULL`) and PostgreSQL RLS. Cross-tenant key reuse is isolated without collision or data leakage.
- **Governance:** This 24-hour TTL is recorded as historical technical provenance only without converting it into a final approved policy. Formal approval of key TTL, cleanup frequency, and permanent vs. time-limited retention remains OPEN under **Q-081**.

### 13.4 Outstanding Review Requirements Preserved
- **Finance / Statutory CA:** All requirements under B-01, DEC-028-TAX, KG-01, and KG-04 remain strictly preserved. No statutory GST rates, tax document generation, tax calculation, or cashier self-void window have been implemented.
- **Security & Tenancy:** Cross-tenant RLS isolation and least-privilege role boundaries remain strictly maintained.
- **Architecture & Boundaries:** Phase 2D.2 implementation and targeted verification are concluded. Decision Sprint SP-19 has not been created, and Phase 2D.3 has not started.
