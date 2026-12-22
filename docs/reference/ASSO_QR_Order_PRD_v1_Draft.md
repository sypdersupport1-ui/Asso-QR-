# ASSO QR Order — Product Requirements Document (PRD)

**Version:** 1.1-draft (reconciled with SP-11, DEC-025, SP-18 PO approvals)  
**Date:** 01 November 2026  
**Status:** Draft for review; partially approved by Product Owner (SP-01, SP-03, SP-02 Decision A, SP-04A, SP-11,
DEC-025, SP-18 confirmed)  
**Product:** ASSO QR Order  
**Document owner:** Product owner, with independent review from Claude and implementation review through Antigravity  
**Source basis:** Initial ASSO QR Order review brief, Claude's independent review, and the user's latest decisions.

> **Important:** This document captures current product intent and identifies open decisions. It is not a finalized
> technical architecture. Requirements marked **TBD**, **proposed**, or **needs approval** must not be silently
> converted into implementation assumptions.

---

## 1. Executive summary

ASSO QR Order is a new, standalone, multi-business food-ordering and operations product. Customers will scan a QR code
and place orders through a mobile-friendly web experience. Staff will manage orders through a POS/order-management
interface, and preparation teams will receive eligible work through a Kitchen Display System (KDS). QR orders and
staff-created POS orders must use the same authoritative backend order and pricing rules.

The initial product direction is **restaurant-first**, with the core service-context model designed so cinema concession
workflows can be added without replacing the order engine. Food-court operation is not committed to the first release.
The product will include both manual business onboarding and self-service registration in v1, although the precise
self-service setup and verification process is still to be defined.

Counter payment is required for the first release. Online payment must be anticipated in the design, but live online
checkout must remain disabled until a provider has been selected, integrated, tested, and approved. For unpaid QR
orders, an outlet-level policy will determine whether staff acceptance or recording counter payment is the gate before
an order is released to preparation. The exact policy options and transition rules require confirmation.

The application must protect business data, prevent duplicate order operations, calculate money amounts on trusted
server-side logic, handle real-time delivery failure without losing orders, and be tested against measurable performance
and recovery targets. A pilot venue and traffic estimate have not yet been identified, so numerical capacity and
reliability targets remain open for approval.

## 2. Product principles

1. **One canonical order engine.** Customer QR and staff POS use the same pricing, validation, authorization, and
   order-transition rules.
2. **The server is authoritative.** Browser-submitted prices, totals, availability, tenant/outlet identifiers, QR
   context, permissions, and payment state are never trusted as final.
3. **Separate business concepts.** Order lifecycle, bill, payment, refund, and item/station fulfillment must not be
   collapsed into one status field.
4. **Durable truth before live updates.** The database is the source of truth. Real-time notifications help screens
   refresh but do not replace persisted state or recovery reads.
5. **Safe retries.** Double-clicks, timeouts, refreshes, reconnects, and webhook retries must not produce duplicate
   financial or order operations.
6. **Least privilege and auditability.** Staff can only access permitted businesses/outlets and perform actions allowed
   by their role. Sensitive actions are recorded.
7. **Simple architecture first.** Start with clear modules and a small operational footprint. Add Redis, brokers, or
   separately deployed services only where justified by measured requirements.
8. **Explicit product decisions.** Unresolved policy questions stay visible and are not silently decided by
   implementation agents.
9. **Resilience rather than a “zero-crash” promise.** Define service expectations, failure behavior, monitoring, and
   recovery procedures, then validate them through tests.

## 3. Decision status

### 3.1 Current decisions from the product discussion

| ID      | Decision                                                                                                                                                                           | Status / consequence                                                           |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| DEC-001 | The project is a new standalone application with a fresh codebase, schema, and deployment design. No earlier application code or database is to be reused or migrated.             | Confirmed                                                                      |
| DEC-002 | Hotel management and hotel folio functionality are excluded.                                                                                                                       | Confirmed exclusion                                                            |
| DEC-003 | PostgreSQL is the preferred database technology.                                                                                                                                   | Preferred; hosting/platform not decided                                        |
| DEC-004 | Customer QR ordering, staff POS/order management, and KDS are core product capabilities.                                                                                           | Confirmed                                                                      |
| DEC-005 | QR and POS orders share the canonical backend order engine.                                                                                                                        | Confirmed product rule                                                         |
| DEC-006 | Counter payments are required in the first release.                                                                                                                                | Confirmed                                                                      |
| DEC-007 | The system should anticipate online payments, but online checkout remains disabled until a provider integration is selected, verified, tested, and approved.                       | Confirmed                                                                      |
| DEC-008 | Both manual business onboarding and self-service business registration are required in v1.                                                                                         | Confirmed; detailed onboarding workflow remains open                           |
| DEC-009 | For unpaid QR orders, an outlet-level policy determines whether staff acceptance or recording payment is the prerequisite to release for preparation.                              | Direction confirmed; exact policy variants and state transitions need approval |
| DEC-010 | Antigravity will be the primary implementation environment. The user expects to learn and review TypeScript/Next.js while using Antigravity for most implementation.               | Confirmed workflow preference; not a final backend architecture decision       |
| DEC-011 | There is no confirmed pilot venue or workload estimate yet.                                                                                                                        | Confirmed unknown; numerical capacity targets cannot yet be approved           |
| DEC-012 | Claude will provide independent review and learning-oriented challenge. The main project discussion is where recommendations are evaluated and decisions are accepted or rejected. | Confirmed workflow                                                             |

### 3.2 Current architecture direction — proposals, not approvals

| Area                           | Current proposal                                                                                                                                                                             | What remains undecided                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Web interface                  | Next.js + TypeScript; initially one web application with role-specific routes/layouts for customer, POS, KDS, and business management (Business Owner/Admin).                                | Route/deployment boundaries and frontend implementation details                                                         |
| Backend API                    | A TypeScript modular backend service is the leading candidate following Claude's review. NestJS or a lighter framework may be evaluated.                                                     | Framework and deployment are not approved. Go remains possible if justified by team capability or measured workload.    |
| Database platform              | Managed PostgreSQL; Supabase is a candidate.                                                                                                                                                 | Provider, plan, connection pooling, backup tier, and platform feature boundaries                                        |
| Authentication / authorization | Managed auth may be considered for staff; application backend remains responsible for business permissions. RLS may serve as an additional database safety layer where correctly configured. | Exact auth provider, RLS usage, and access model                                                                        |
| Real-time delivery             | Real-time updates primarily for staff POS/KDS screens, with durable reads/catch-up and polling fallback. Customer tracking may use periodic reads initially.                                 | Exact technology, connection assumptions, and event contracts                                                           |
| Background work                | Begin with a durable database-backed outbox and a worker in the same codebase/process family if the chosen hosting model supports it.                                                        | Exact worker mechanism and deployment model                                                                             |
| Redis / message broker         | Do not include by default at launch. Introduce only when an identified requirement or measurement justifies it.                                                                              | Trigger thresholds and later technology selection                                                                       |
| Tenancy model                  | Product must support multiple businesses and outlets.                                                                                                                                        | Shared database/tenant-key/RLS strategy versus alternative isolation models; decide through an ADR before schema design |

### 3.3 Explicitly undecided items

- Final backend framework and hosting provider.
- Supabase adoption and which of its services, if any, are used.
- Tenant isolation and database topology.
- Launch workload, concurrent users/devices, expected orders per minute/second, and service-level targets.
- Online payment provider, merchant onboarding, and settlement requirements.
- Customer name/phone requirements and whether OTP verification is required.
- Whether a walk-in POS order can be created without customer details.
- Exact unpaid-order release policy and who can override it.
- Business verification, approval, and self-service onboarding steps.
- Exact scope of platform Super Admin tools and the approval/suspension workflow.
- Country/jurisdiction, currency, tax treatment, receipts/invoices, and rounding rules.
- Whether an outlet can have multiple orders per table/session and how bills are grouped or split.
- Stock/inventory tracking versus a manual availability/sold-out toggle.
- Printer models, shared-device behavior, and offline requirements.
- Food court launch scope; food court is not committed to v1.
- Cinema concession release timing and exact scope.
- SaaS subscription billing for business customers, if any.

## 4. Product goals and success criteria

### 4.1 Goals

- Enable customers to order from a QR code without installing a native application.
- Give staff one operational view for eligible orders from QR and POS channels.
- Route accepted/eligible items to appropriate KDS preparation stations and reflect item progress reliably.
- Support counter-payment workflows with clear separation between order acceptance, payment recording, and fulfillment.
- Support both manually provisioned businesses and self-service registration in v1.
- Establish a secure multi-business foundation while keeping first-release workflows focused.
- Provide a clear path to a future online payment integration without allowing disabled payment flows to be used.
- Demonstrate correctness, recoverability, security, and acceptable performance through automated and operational tests.

### 4.2 Success measures to define and approve

Success should be measured using actual pilot behavior and approved targets. Metrics to establish include:

- QR menu load and checkout completion rates.
- Time from customer order submission to visible staff order and KDS ticket.
- Order submission and KDS propagation latency percentiles (p95/p99).
- Duplicate orders and duplicate payment records under retries and concurrency tests.
- Correctness of tax, price snapshots, discounts, rounding, and receipts.
- Authorization and tenant-isolation test results.
- Availability during declared operating hours and recovery time after failures.
- Age of oldest pending background job, error rate, and failed order/payment operations.
- Onboarding completion and support workload for manual versus self-service setup.
- Monthly infrastructure and platform operating cost at the measured traffic level.

No numerical target in this section is approved yet. Section 12 lists proposed starting targets for discussion.

## 5. Scope

### 5.1 Intended v1 scope

**Customer QR experience**

- Open in a mobile web browser from a physical QR code.
- Securely resolve the QR token to the appropriate business, outlet, and service context.
- Display the correct published menu, item details, options/modifiers, and availability indicators.
- Build and submit a cart with quantities, modifiers, add-ons, combos, and instructions where configured.
- Show order acknowledgement and order status/instructions after submission.
- Avoid a native-app install requirement and avoid dependence on precise GPS.

**Staff POS and order operations**

- Staff authentication and role/outlet-based access.
- Create walk-in/staff-assisted orders using the same canonical order engine.
- View incoming orders from supported channels.
- Apply configured order acceptance/payment gate before preparation.
- Record counter payments with the correct staff identity and audit event.
- Perform permitted order actions such as acceptance, cancellation, and configured discounts; sensitive actions require
  explicit permissions and audit records.

**KDS**

- Display eligible order tickets for assigned outlets/stations.
- Show item details, quantities, modifiers/instructions, destination, elapsed time, and preparation state.
- Support authorized item/station status changes.
- Reflect partial item readiness and order readiness without treating payment as fulfillment.
- Recover from lost real-time notifications by reading persisted state again.

**Business administration**

- Configure business/outlet basics.
- Manage menus, categories, items, prices, modifiers, availability, and station routing as approved for v1.
- Manage staff invitations/accounts, roles, and outlet access.
- Configure QR/service contexts and the outlet's order release policy.
- Access relevant operational reports and audit history.
- View online payment configuration as disabled until the integration is approved; do not offer a working checkout flow
  while disabled.

**Business onboarding and tenant operations**

- Support both manual provisioning by authorized platform operations and self-service registration by a business
  representative.
- Create a business workspace and at least one initial outlet through a controlled onboarding flow.
- Keep separate business data and permissions between tenants.
- Provide a minimum secure way to administer, support, suspend, or recover a tenant. Whether this is a dedicated Super
  Admin interface or limited internal tooling is open.

**Platform foundations**

- Server-side pricing and state transitions.
- Safe retries and idempotent order submission.
- Permission checks and audit of sensitive actions.
- Persistent status history or equivalent traceability for important transitions.
- Monitoring, logs, database backup/restore planning, and failure behavior as part of the production readiness process.

### 5.2 Designed for later, not enabled in initial release

- Online payment execution, until a provider is integrated and approved.
- Cinema-specific seat selection/seat-context UX beyond the generic service-context model required for future
  adaptation; exact initial cinema scope remains open.
- Food-court multi-vendor cart/payment/settlement workflows.
- Advanced inventory, stock deduction, procurement, or warehouse functions unless separately approved.
- Dedicated microservices, external message brokers, and Redis unless triggered by validated needs.
- Sophisticated CRM, loyalty, promotions, customer accounts, subscriptions, or advanced analytics unless added through
  approved scope change.

### 5.3 Out of scope

- Hotel management, hotel guest services, and hotel folio workflows.
- Reusing/migrating the previous application codebase, schema, or deployment.
- Assuming a payment gateway or merchant account is already selected.
- Guaranteeing zero downtime or unlimited scale without measurable requirements and testing.

## 6. Users and access roles

The staff hierarchy and role template model were approved by the Product Owner on 01 November 2026 (SP-18, DEC-025). The
top tenant authority is canonicalized as **Business Owner** (the duplicate `Business Admin` label is retired).
Operational roles are flexible templates that can be customized, enabled, or disabled per tenant:

```
Platform Super Admin (platform-level, outside tenant hierarchy)
       ↓
Business Owner (full tenant authority; mandatory MFA)
       ↓
Regional / Cluster Manager (optional delegated management; mandatory MFA)
       ↓
Outlet Manager (optional assigned outlet management; mandatory MFA)
       ↓
Operational Role Templates:
  - Cashier (MFA optional initially)
  - Waiter / Order Staff (MFA optional initially)
  - Kitchen / Concession Staff (MFA optional initially)
  - Runner / Pickup Staff (MFA optional initially)
  - Menu Manager (MFA optional initially)
```

| Role                                      | Primary needs                                                                                                                             | Access & Authority principles                                                                                                                                                                                                                                                                                         | Approved MFA Policy                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **Customer ordering by QR**               | Browse menu, customize items, submit orders with mandatory name & mobile, view tracking and e-bills.                                      | No staff/admin access. QR token provides service-context binding. Stateful opaque guest session (2h idle / 6h absolute, HttpOnly cookie) invalidated on table Ready. Separate 24h post-terminal tracking token. OTP verification is a paid tenant entitlement. Anonymous ordering assumptions are superseded (SP-11). | N/A (Customer OTP is paid tenant entitlement, not staff MFA) |
| **Cashier / POS staff**                   | Create walk-in orders, process counter payments, record tender details, perform permitted operations.                                     | Restricted to assigned tenant/outlet and explicit POS capabilities (`pos.collect_payment`, etc.). Sensitive actions (refunds, voids, large discounts) require in-app approval request (SP-18).                                                                                                                        | Optional initially                                           |
| **Waiter / Order Staff**                  | Take table orders, assist guests, request table status changes.                                                                           | Scoped to assigned outlet; order creation and modification permissions. Cannot access payment administration or tender recording unless explicitly assigned.                                                                                                                                                          | Optional initially                                           |
| **Kitchen / Concession Staff**            | View station-specific preparation queue and tickets; update ticket/item preparation states.                                               | Scoped to assigned outlet and station(s); no financial, billing, or tenant configuration access (`kds.ticket.update`).                                                                                                                                                                                                | Optional initially                                           |
| **Runner / Pickup Staff**                 | Coordinate food delivery from pass to table or counter callout.                                                                           | Scoped to assigned outlet; fulfillment and handover status updates.                                                                                                                                                                                                                                                   | Optional initially                                           |
| **Menu Manager**                          | Manage catalog items, categories, options, modifiers, and master prices.                                                                  | Tenant-scoped or outlet-scoped menu management (`menu.price.update`). Cannot access financial ledgers or staff management.                                                                                                                                                                                            | Optional initially                                           |
| **Outlet Manager** (Optional)             | Oversee daily outlet operations, manage assigned staff, configure pause-ordering, approve operational exceptions within delegated limits. | Scoped to assigned outlet(s); can manage outlet staff within delegated scope; cannot grant permissions not personally possessed; cannot self-approve sensitive actions (SP-18).                                                                                                                                       | **Mandatory** (Authenticator App primary / SMS backup)       |
| **Regional / Cluster Manager** (Optional) | Manage operations, staff, and reporting across a cluster of delegated outlets.                                                            | Delegated scope across assigned outlets of the same tenant; cannot access other tenants; permission delegation strictly bounded (SP-18).                                                                                                                                                                              | **Mandatory** (Authenticator App primary / SMS backup)       |
| **Business Owner**                        | Complete administrative, operational, financial, and configuration authority over the tenant business and all constituent outlets.        | Top tenant authority (replaces deprecated Business Admin). Can customize role templates, configure sensitive-action approval policies and thresholds, designate approver delegations. Single-business membership in V1 (SP-01A); zero cross-tenant access.                                                            | **Mandatory** (Authenticator App primary / SMS backup)       |
| **Platform Super Admin**                  | Platform-level operations, tenant provisioning, system health, and global template policy.                                                | Operates outside tenant hierarchy. Strictly audited. Cannot directly modify tenant business transactions without formal break-glass audit trail.                                                                                                                                                                      | **Mandatory** (Authenticator App primary / SMS backup)       |

### Staff Authentication & Session Governance (DEC-025 Approved Baseline)

- **Authentication Provider:** Supabase Auth handles identity verification and credential storage. Fastify verifies
  Supabase-issued JWTs. ASSO's own PostgreSQL database remains the sole authority for tenant membership, roles,
  permissions, and outlet scope.
- **Login Methods:** Email + password and Mobile + password. If both are registered, both must be verified before either
  is active. One staff account belongs to exactly one tenant in V1.
- **Session Limits:** 1-hour idle timeout, 12-hour absolute session lifetime. Staff can view and revoke active sessions
  across multiple devices.
- **Immediate Revocation on Deactivation:** Deactivating a staff account immediately revokes all active sessions/refresh
  tokens. Fastify validates token revocation server-side, rejecting in-flight JWTs even prior to expiration.
- **Customer OTP vs Staff MFA:** Customer OTP is a paid tenant feature for order phone verification; Staff MFA is
  mandatory security policy for administrative roles. They share no infrastructure or policies.

### Customer Identity & Privacy Boundaries (SP-11 Approved Baseline)

- **Mandatory Customer Identity:** Every order in V1 requires customer name and mobile number. Anonymous ordering
  proposals are explicitly superseded.
- **E-Bills & Notifications:** E-bills and transactional order notifications are sent to the supplied mobile number.
  Marketing messaging requires explicit separate opt-in consent.
- **Customer OTP Entitlement:** Customer phone OTP verification is a paid Super Admin tenant entitlement. When enabled,
  each new order submission requires fresh OTP verification (idempotent retries excluded). Successful verification links
  to a tenant-scoped verified customer CRM profile without auto-merging historical unverified orders.
- **Guest Sessions & Tracking:** Stateful opaque token (2h idle / 6h absolute lifetime) stored as cryptographic hash and
  transported via Secure HttpOnly cookie; invalidated when staff marks table Ready upon departure and cleaning. Separate
  24h post-terminal order tracking token.
- **Legal/DPDP Boundary:** DPDP compliance, statutory retention, and data deletion workflows remain subject to formal
  legal/privacy review (Blocker B-06).

## 7. Core user journeys

### 7.1 Customer QR order

1. Customer scans a QR code and opens the mobile web experience.
2. The server validates an opaque QR token and resolves it to the correct tenant, outlet, and service context.
3. The customer views the correct published menu and selects items/modifiers.
4. The client requests submission with a unique idempotency key.
5. The server rechecks current item availability, pricing, taxes/fees/discount rules, and service context; it calculates
   totals and records a price snapshot.
6. The order is committed with its items, initial state/history, and a durable event record. If the same request is
   retried with the same key, the existing result is returned rather than creating another order.
7. The order remains pending until the configured outlet release gate is satisfied. The exact gate may be staff
   acceptance or recording the counter payment, subject to the final approved policy matrix.
8. Once eligible for preparation, the order is routed to the appropriate KDS station(s). Customer tracking reads
   persisted status; live updates may accelerate refresh but are not the source of truth.
9. The customer receives relevant status and collection/service instructions.

### 7.2 Staff-created POS order

1. Staff signs in and selects a permitted outlet and service context.
2. Staff selects items/options and submits the order through the same backend pricing/order rules as QR orders.
3. The backend validates permissions, current prices/availability, and the service context.
4. The order is recorded once, with staff attribution and an audit trail where relevant.
5. The order enters the appropriate operational flow, with payment and fulfillment recorded separately.

Whether all walk-in orders require customer details is TBD. Offline POS behavior is also TBD; until explicitly designed,
the application must not claim it can safely accept orders while disconnected.

### 7.3 Staff acceptance and counter payment

The outlet configuration determines the gate that must be passed before the order can be released to preparation. The
draft policy choices are:

- **Acceptance-gated:** authorized staff explicitly accept the order before it is sent to KDS.
- **Payment-gated:** authorized staff record the counter payment before it is sent to KDS.

The product owner must confirm whether these are mutually exclusive per-outlet policies, whether any flow requires both,
which statuses are visible to customer/staff, and what override/timeout/cancellation behavior applies. Regardless of the
policy, payment state remains distinct from order and preparation state.

### 7.4 KDS preparation

1. The KDS client requests the persisted set of tickets for its assigned outlet/station.
2. The backend exposes only orders eligible for preparation and appropriate to that station.
3. Authorized kitchen staff update item/station states.
4. The backend validates each transition and records the change.
5. POS and customer tracking display the latest persisted state. Real-time notifications prompt refresh;
   polling/reconnect catch-up repairs missed notifications.
6. Order readiness is derived from item/station progress according to rules approved for the first release.

### 7.5 Business onboarding

**Manual route:** authorized platform operations creates a business workspace/outlet, invites an owner/admin, and
records the onboarding/audit event.

**Self-service route:** a business representative submits a registration form, verifies the chosen contact method if
required, creates an initial workspace/outlet, and is guided through required setup steps. Verification, approval,
duplicate-business handling, abuse protection, suspension, and whether a new tenant can immediately accept real orders
remain open decisions.

Both routes must converge on the same tenant/outlet model and permission rules. A self-service business registration
flow is separate from online payment merchant onboarding and separate from any future subscription billing.

### 7.6 Future online payment integration

The payment interface and disabled configuration state may be represented in the admin design, but no live online
checkout is available until a gateway is selected and the end-to-end integration is approved. Future payment execution
must verify server-side provider results/webhooks, protect against event replay and duplicates, reconcile uncertain
outcomes, and define late payment success after cancellation/expiry.

## 8. Functional requirements

Priority definitions: **Must** = required for the first production release; **Should** = desirable for v1 if effort is
reasonable; **Later** = not part of initial release unless scope is approved. IDs are intended to be stable for future
test cases and Antigravity tasks.

### 8.1 QR context and customer ordering

| ID     | Priority | Requirement                                                                                                           | Acceptance condition                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | -------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QR-001 | Must     | Resolve a QR code to an authorized service context for the correct business/outlet.                                   | A valid token resolves to its configured context; altered, expired, disabled, or unknown tokens fail safely.                                                                                                                                                                                                                                                                                        |
| QR-002 | Must     | Use opaque, hard-to-guess QR tokens rather than exposing trusted internal identifiers as the only protection.         | Requests cannot choose another table/outlet merely by editing client parameters. Detailed token design is an ADR.                                                                                                                                                                                                                                                                                   |
| QR-003 | Must     | Display the correct outlet menu and configured item options.                                                          | Items/options are scoped to the resolved context and current published menu.                                                                                                                                                                                                                                                                                                                        |
| QR-004 | Must     | Build a cart with quantities and configured modifiers/add-ons.                                                        | Submitted cart data is validated against the current menu; invalid combinations are rejected clearly.                                                                                                                                                                                                                                                                                               |
| QR-005 | Must     | Calculate price, tax, fees, discounts, and total on the server.                                                       | Client-modified prices/totals do not change the server-calculated order total. Tax and rounding rules remain TBD.                                                                                                                                                                                                                                                                                   |
| QR-006 | Must     | Create an order safely under retry and timeout conditions.                                                            | Repeated submission with the same idempotency key returns the same outcome; conflicting payload reuse is rejected.                                                                                                                                                                                                                                                                                  |
| QR-007 | Must     | Show acknowledgement and current order status/instructions.                                                           | Customer can fetch current status after refresh or reconnect without relying on a single transient event.                                                                                                                                                                                                                                                                                           |
| QR-008 | Must     | Avoid GPS as a prerequisite for ordering.                                                                             | Order context is resolved from the QR and server rules; GPS accuracy/availability does not block ordering.                                                                                                                                                                                                                                                                                          |
| QR-009 | Must     | Mandatory customer name and mobile number on every order; deliver e-bill to mobile; support customer OTP entitlement. | Customer name and mobile are required for submission (SP-11). E-bill is sent to the mobile number. If customer OTP is enabled (paid Super Admin tenant entitlement), each new order requires fresh phone verification before acceptance. CRM profile is tenant-scoped with immutable order snapshots. Anonymous ordering is superseded.                                                             |
| QR-010 | Must     | Enforce stateful opaque guest session tokens and separate order tracking tokens.                                      | Guest session uses stateful opaque token (hash stored in DB, 2h idle / 6h absolute lifetime, Secure HttpOnly cookie) validated against tenant, outlet, context generation, and table status. Invalidated when table is marked Ready after customer departure and cleaning. Separate tracking token per order remains accessible for 24 hours post-terminal state, then permanently expires (SP-11). |
| QR-011 | Must     | Provide outlet-level Pause Ordering control and burst-tolerant order submission.                                      | Technical thresholds handle burst-tolerant submission without a fixed 3-order cap. When an authorized manager activates Pause Ordering, customers can browse menus, but new submissions are rejected with a paused notification. Existing pending orders continue processing (SP-11).                                                                                                               |

### 8.2 POS and orders

| ID      | Priority | Requirement                                                                                         | Acceptance condition                                                                                                                                                                                                                                                                                                                                                                                              |
| ------- | -------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POS-001 | Must     | Permit authorized staff to create orders through the canonical backend order engine.                | POS and QR orders follow the same pricing and validation rules.                                                                                                                                                                                                                                                                                                                                                   |
| POS-002 | Must     | Restrict staff access to assigned tenant/outlet and role permissions.                               | Automated negative tests show cross-tenant/outlet access is denied. Single tenant per staff account in V1 (SP-01A, DEC-025).                                                                                                                                                                                                                                                                                      |
| POS-003 | Must     | Display the order queue relevant to the selected outlet and permitted role.                         | A user cannot view unrelated business/outlet orders by changing request parameters.                                                                                                                                                                                                                                                                                                                               |
| POS-004 | Must     | Record counter payments as distinct payment records linked to the correct bill/order.               | Payment record contains amount, method, timestamp, staff attribution, and the required audit fields once payment rules are approved.                                                                                                                                                                                                                                                                              |
| POS-005 | Must     | Enforce the configured unpaid-order release policy.                                                 | A QR order cannot reach the preparation queue before the required acceptance/payment gate is satisfied.                                                                                                                                                                                                                                                                                                           |
| POS-006 | Must     | Enforce in-app approval workflow for sensitive operations (refunds, voids, discounts, adjustments). | Sensitive operations initiate a pending approval request (`Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`). Action executes only upon approval. Decisions are immutable; default 15m expiry (configurable 5m-24h); initiator withdrawal supported; time-bounded delegated approval without re-delegation; fail-closed behavior when no eligible approver is available. Audited comprehensively (SP-18). |
| POS-007 | Must     | Collect customer name and mobile for walk-in POS orders.                                            | Walk-in orders capture customer identity for e-bill delivery and receipting; aligns with SP-11 mandatory customer identity baseline.                                                                                                                                                                                                                                                                              |
| POS-008 | TBD      | Support offline POS operation during internet loss.                                                 | Not promised in v1 without an explicit offline design and reconciliation policy.                                                                                                                                                                                                                                                                                                                                  |

### 8.3 KDS and fulfillment

| ID      | Priority | Requirement                                                                                 | Acceptance condition                                                                                                         |
| ------- | -------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| KDS-001 | Must     | Show preparation-eligible tickets for the KDS user's outlet/station.                        | Ineligible or out-of-scope orders are not exposed to the station.                                                            |
| KDS-002 | Must     | Show item details, quantity, modifiers/instructions, destination, elapsed time, and status. | Ticket contains the minimum fields required to prepare and deliver the order correctly.                                      |
| KDS-003 | Must     | Support authorized item/station status transitions.                                         | Invalid transitions are rejected by the server and not merely hidden in the UI.                                              |
| KDS-004 | Must     | Persist state before treating a transition as successful.                                   | Refreshing/reopening the KDS shows the persisted state.                                                                      |
| KDS-005 | Must     | Recover after real-time disconnection or missed events.                                     | On reconnect or periodic refresh, the KDS fetches changes since its last known state and does not permanently lose a ticket. |
| KDS-006 | Should   | Support sound/visual alert and screen-awake behavior on target devices.                     | Device/browser support and accessibility behavior are validated on selected hardware.                                        |
| KDS-007 | TBD      | Support kitchen/receipt printers.                                                           | Hardware models, print routing, retries, and duplicate-print behavior require discovery.                                     |

### 8.4 Menu and business administration

| ID      | Priority | Requirement                                                                                       | Acceptance condition                                                                                                                                                                                                                                                       |
| ------- | -------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADM-001 | Must     | Allow authorized admins to configure business and outlet basics.                                  | Configuration is tenant-scoped and permission-checked. Business Owner is the top tenant authority (SP-18).                                                                                                                                                                 |
| ADM-002 | Must     | Manage categories, items, prices, modifiers/options, publication, and manual availability status. | Only authorized changes affect the customer-visible menu; changes are auditable where required.                                                                                                                                                                            |
| ADM-003 | Must     | Configure service contexts and associate them with safe QR tokens.                                | Disabled/replaced contexts do not continue to accept new orders.                                                                                                                                                                                                           |
| ADM-004 | Must     | Configure the outlet's pre-preparation release policy from approved choices.                      | Policy is explicit, validated server-side, auditable, and has a documented default. The default is TBD.                                                                                                                                                                    |
| ADM-005 | Must     | Manage staff invitation/access, role templates, and least-privilege delegation.                   | Business Owner can customize role templates, enable/disable optional roles, and assign outlet scopes orthogonally. Managers cannot grant permissions they do not possess, nor grant permissions to themselves. Deactivation immediately revokes sessions (SP-18, DEC-025). |
| ADM-006 | Should   | Provide basic operational reports.                                                                | The first-release report list and definitions are approved before implementation.                                                                                                                                                                                          |
| ADM-007 | Must     | Show online payment configuration as disabled until a provider integration is approved.           | No client path can initiate live online payment while the feature flag/configuration is disabled.                                                                                                                                                                          |
| ADM-008 | TBD      | Support inventory quantities and automatic stock deduction.                                       | V1 is assumed to use manual availability unless inventory scope is separately approved.                                                                                                                                                                                    |
| ADM-009 | Must     | Configure tenant and outlet sensitive-action approval policies and backup approvers.              | Business Owner can configure which actions require approval, monetary thresholds, designated approvers, expiry limits (5m-24h), and time-bounded delegated backup approvers (SP-18).                                                                                       |

### 8.5 Onboarding and tenant operations

| ID      | Priority  | Requirement                                                                                   | Acceptance condition                                                                                                                             |
| ------- | --------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| TEN-001 | Must      | Support manual provisioning by authorized platform operations.                                | The operator can create a business/outlet and securely invite an owner/admin; actions are audited.                                               |
| TEN-002 | Must      | Support self-service business registration in v1.                                             | A business representative can complete the approved registration path and create or request a workspace/outlet. Exact approval gates remain TBD. |
| TEN-003 | Must      | Apply the same tenant/outlet data model and permissions to both onboarding routes.            | Records created by either route obey the same authorization and isolation rules.                                                                 |
| TEN-004 | Must      | Prevent cross-tenant data access.                                                             | Automated tests attempt cross-tenant reads and writes across API endpoints and relevant database policies.                                       |
| TEN-005 | Must      | Provide a minimum secure operational mechanism for support, suspension, and account recovery. | Exact platform UI versus internal tooling is decided before implementation; sensitive actions are permissioned and audited.                      |
| TEN-006 | TBD       | Verify business identity/contact and moderate suspicious registration.                        | Requirements for email/phone verification, business verification, approval, abuse controls, and suspension need approval.                        |
| TEN-007 | Later/TBD | Collect SaaS subscription fees from businesses.                                               | Not implied by self-service registration; scope, plans, trials, invoicing, and payment integration remain unapproved.                            |

### 8.6 Payment, audit, privacy, and security

| ID      | Priority | Requirement                                                                                                                                        | Acceptance condition                                                                                                                        |
| ------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PAY-001 | Must     | Keep order, bill, payment, refund, and fulfillment as distinct concepts.                                                                           | State model and database constraints prevent unrelated states being collapsed into one field.                                               |
| PAY-002 | Must     | Support staff-recorded counter payments.                                                                                                           | Only authorized staff can record/void/correct a payment under approved policy; changes are audited.                                         |
| PAY-003 | Must     | Keep online payment disabled until integration acceptance gates pass.                                                                              | A disabled feature cannot create a live provider transaction or mark an order paid.                                                         |
| PAY-004 | Later    | Verify online provider outcomes server-side and handle signed webhooks, idempotency, replay protection, retries, reconciliation, and late success. | This becomes a must-have before any online gateway is enabled. Provider-specific specification is deferred until selection.                 |
| SEC-001 | Must     | Enforce authorization on the server for every protected operation.                                                                                 | Access checks cannot be bypassed by modifying frontend controls or request fields.                                                          |
| SEC-002 | Must     | Never trust browser-supplied tenant/outlet identity, price, total, payment state, or permissions.                                                  | Negative/tampering tests pass.                                                                                                              |
| SEC-003 | Must     | Audit sensitive operational and administrative actions.                                                                                            | Audit records identify actor, action, target, timestamp, and relevant context; exact fields/retention are defined in the security design.   |
| SEC-004 | Must     | Protect secrets and personal data.                                                                                                                 | Secret credentials are server-side only; data collection and retention follow an approved policy.                                           |
| SEC-005 | Must     | Rate-limit and monitor abusive order/registration behavior.                                                                                        | Limits and alerts are configured based on abuse scenarios and tested; exact thresholds are TBD.                                             |
| SEC-006 | Must     | Define backup, restore, retention, and recovery controls before production launch.                                                                 | A restore drill and documented recovery procedure pass the agreed release gate.                                                             |
| SEC-007 | Must     | Enforce staff session timeouts, multi-device view/logout, and immediate revocation on deactivation.                                                | Idle timeout 1h, absolute lifetime 12h. Server-side session verification in Fastify rejects deactivated staff tokens immediately (DEC-025). |

## 9. Business rules and domain constraints

These rules are product-level constraints. Detailed state machines, schema, indexes, transactions, and API contracts
will be defined in the relevant design documents after blocking questions are answered.

### 9.1 Orders, bills, payments, and fulfillment are separate

- An order may be pending review, accepted, in preparation, ready/partially ready, fulfilled, or cancelled according to
  the approved order state machine.
- A bill represents the amount due and related billing rules; whether bills are one-per-order, one-per-table session, or
  split is not yet decided.
- A payment record represents money collection or a payment attempt and must not be inferred solely from an order
  status.
- Refunds are separate records/operations with explicit authorization and audit requirements.
- Fulfillment tracks preparation/delivery progress, preferably at item/station level where needed.
- The final allowed statuses and transitions must be reviewed as a state diagram before schema/API implementation.

### 9.2 Server-authoritative price snapshots

At order submission, the server revalidates the selected items/options against current menu configuration and calculates
amounts using the then-current approved pricing/tax rules. The order must retain a snapshot of the item descriptions,
options, prices, and amounts needed to explain what the customer ordered, even if the menu changes later. Tax
jurisdiction, inclusive/exclusive tax, rounding, service fees, and receipt requirements are TBD.

### 9.3 Idempotency and concurrency

- The client includes an idempotency key for order submission; the server/database provides the authoritative
  duplicate-operation guard.
- Reusing a key with the same logical request returns the original result; reusing it with a conflicting payload is
  rejected.
- Order creation and related persistent records must be committed consistently; downstream event publication must not
  create a gap where an order commits but a necessary event is permanently lost.
- Concurrent staff actions must be checked against current state so cancellation, acceptance, readiness, and payment
  changes cannot silently overwrite one another.
- The same principles will apply to any future payment creation, provider webhook, and refund operation.

### 9.4 QR context, guest sessions, and abuse prevention

- A QR code is a service-context entry point, not proof of a customer's identity or permission to change data.
- Tokens are opaque and cryptographically random; context can be disabled/rotated when a table, seat, or outlet is
  retired.
- Static QR codes can be photographed and used from elsewhere. Under the approved PO baseline (SP-11):
  - Guest sessions use stateful opaque tokens (cryptographic hash stored in DB, 2-hour idle timeout, 6-hour absolute
    lifetime, transported via Secure HttpOnly cookie).
  - Sessions are bound to tenant, outlet, service context, and context generation.
  - When staff marks a table Ready following payment, departure, and turnover cleaning, prior guest sessions are
    immediately invalidated. Payment alone does not release a table.
  - Outlet managers have an explicit `Pause Ordering` switch that blocks new submissions while permitting menu browsing.
  - Technical submission rate limiting is burst-tolerant without an arbitrary 3-order cap.
  - Anonymous ordering proposals are superseded: every order requires customer name and mobile number.
  - Order tracking tokens are separate per order and expire permanently 24 hours after terminal state.

### 9.5 Tenant boundaries and business onboarding

- Each business is an isolated tenant containing its outlets and associated data.
- Every protected read/write must derive tenant scope from trusted server-side identity/context, not from a client claim
  alone.
- Self-service registration and manual provisioning create the same logical business/outlet entities.
- Self-service onboarding does not automatically approve a business for live service; activation gates must be
  explicitly decided.
- Platform support privileges are highly restricted and audited.

## 10. UX and information architecture requirements

Initial page groups are expected to include the following. Exact routes, visual design, navigation, and detailed
wireframes will be produced separately.

| Experience                                     | Expected pages / capabilities                                                                                                                                                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer QR                                    | Menu, item/customization view, cart, order submission/confirmation (mandatory name & mobile, optional phone OTP), order tracking, unavailable/context-invalid/error states                                                       |
| POS / operations                               | Sign-in/session (email/mobile + password, MFA), outlet selection, POS cart/order creation, incoming order queue, order detail/actions, sensitive-action approval requests, counter-payment recording, shift handling if included |
| KDS                                            | Station selection/configuration as permitted, ticket queue, ticket detail/item status, connection/recovery indicator, alert behavior                                                                                             |
| Business management (Business Owner / Manager) | Dashboard, menu/categories/modifiers, QR and service contexts, outlets, staff and role templates, approval policy configuration, outlet release policy, reports/audit, business settings and disabled payment configuration      |
| Platform operations                            | Manual tenant/outlet provisioning, business owner invitation, approved support/suspension/recovery actions; exact console scope TBD                                                                                              |
| Self-service onboarding                        | Registration, contact verification if required, business/outlet setup, setup progress, pending/approved/rejected states if review is required                                                                                    |

UX principles:

- Customer QR screens must be mobile-first, lightweight, and resilient to weak networks.
- POS and KDS should be optimized for shared tablets/desktop displays as well as selected devices; target hardware is
  TBD.
- Show clear pending/failed/retry states and avoid telling customers an order was placed unless the server confirms the
  durable result.
- For KDS/POS, show connection status and recover automatically from reconnects without silently losing pending work.
- Provide a clear distinction between unpaid, accepted, preparing, ready, cancelled, and fulfilled states once the state
  labels are approved.
- Locales, language support, accessibility, and device/browser support matrices require approval.

## 11. Non-functional requirements (NFRs)

### 11.1 Categories requiring approved targets

| Category        | Requirement                                                                                                                                | Status                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Workload        | Concurrent QR browsers, active POS/KDS clients, businesses/outlets, average and peak orders per minute, short burst rate, operating hours. | TBD: no pilot or forecast yet                                          |
| Latency         | p95/p99 for menu load, order submission, POS queue visibility, KDS propagation, reconnect recovery.                                        | Targets proposed, not approved                                         |
| Correctness     | Duplicate prevention, totals/tax correctness, valid state transitions, no unauthorized cross-tenant access.                                | Correctness principles confirmed; test definitions/coverage to approve |
| Availability    | Target availability during operating hours and acceptable degraded behavior.                                                               | TBD                                                                    |
| Recovery        | Recovery Point Objective (RPO) and Recovery Time Objective (RTO); backup frequency and restore-drill schedule.                             | TBD                                                                    |
| Security        | Threat model, permissions, QR abuse controls, tenant isolation, personal data retention, audit, secret protection.                         | Principles confirmed; detailed controls to approve                     |
| Observability   | Structured logs, error reporting, metrics, correlation IDs across order/payment events, actionable alerts.                                 | Required before pilot; exact solution TBD                              |
| Cost            | Monthly platform budget and cost per outlet/order at measured workload.                                                                    | TBD                                                                    |
| Compatibility   | Mobile browser, staff device, printer, KDS display, and accessibility requirements.                                                        | TBD                                                                    |
| Maintainability | TypeScript/Next.js learning and review is a user preference; code boundaries, tests, and agent rules must support review.                  | Requirement for development workflow                                   |

### 11.2 Candidate targets for discussion only

Claude suggested the following starting targets. They are **not approved requirements** and must be evaluated against
the actual pilot, budget, platform, and tests.

| Metric                     | Candidate starting target                                                             | Approval needed                                   |
| -------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Customer menu load         | p95 under 2 seconds on a mid-range phone over 4G                                      | Yes                                               |
| Order submission           | p95 under 1 second; p99 under 2.5 seconds at expected peak                            | Yes; define start/end points and workload         |
| KDS propagation            | p95 under 2 seconds; p99 under 5 seconds                                              | Yes; define event and display measurement         |
| Reconnect catch-up         | Recover current ticket state within 5 seconds after reconnect under tested conditions | Yes                                               |
| Duplicate order operations | Zero duplicate orders for the same idempotency key in defined concurrency tests       | Define test matrix; expected acceptance principle |
| Availability               | 99.5% per month during operating hours at launch                                      | Yes; define exclusions and measurement window     |
| RPO                        | 5 minutes or better                                                                   | Yes; has hosting/storage cost implications        |
| RTO                        | 2–4 hours                                                                             | Yes; validate with a restore drill                |
| Tenant isolation           | Zero cross-tenant reads/writes in automated negative tests                            | Acceptance principle; define coverage             |

### 11.3 Preliminary load-test approach

Because no pilot venue or traffic estimate is known, the workload model cannot yet be finalized. Once venue assumptions
are available, build scenarios for:

- Normal operating traffic.
- Expected meal-rush peak.
- Short bursts above peak, including a cinema-shaped intermission pattern before cinema-specific features are launched.
- A sustained soak test during a representative operating period.
- Failure/recovery tests involving realtime disconnect, worker stop, database connection pressure, API restart, and
  retry storms.
- Concurrency tests against a real PostgreSQL database: simultaneous identical idempotency keys, conflicting state
  changes, and competing payment operations.

The test report must record the environment, dataset, concurrency, order rate, percentiles, error rate, bottlenecks, and
pass/fail against approved targets. Do not declare production readiness based only on local unit tests or a successful
build.

## 12. Risks and mitigations

| Risk                                                          | Why it matters                                                                             | Required mitigation / decision                                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| QR abuse or no-show orders reach preparation                  | Static QR codes can be shared; unauthenticated orders may consume staff time/stock.        | Approved release gate, rate limits/caps, staff policy, abuse monitoring, and clear customer confirmation.                                        |
| Unknown workload leads to incorrect sizing                    | May overbuild or fail at rush hour.                                                        | Choose a pilot or document a conservative workload assumption; approve measurable targets and load test.                                         |
| Self-service onboarding creates unsafe or low-quality tenants | Spam, duplicate businesses, unverified contacts, or unsupported outlets can enter.         | Define verification/approval, activation, rate limits, audit, suspension, and recovery rules.                                                    |
| Tenant isolation failure                                      | Exposes one business's menu, orders, payments, or personal data to another.                | Threat model, server authorization, database policy review, and cross-tenant negative tests.                                                     |
| Duplicate orders/payment operations                           | Retries and timeouts make client outcomes ambiguous.                                       | Idempotency records, database constraints, transactional writes, webhook event deduplication for future payments.                                |
| Realtime is treated as the source of truth                    | Dropped events could hide kitchen tickets.                                                 | Persist state first; notifications trigger reads; reconnect catch-up and polling fallback.                                                       |
| Order, payment, and fulfillment states are conflated          | Creates ambiguous workflows and reconciliation errors.                                     | Separate domain concepts and approve state machines before schema implementation.                                                                |
| Scope grows too early                                         | Food court, inventory, and advanced platform billing may delay a reliable restaurant flow. | Scope gates; food court and advanced inventory require separate approval.                                                                        |
| Backup/recovery is untested                                   | Data loss may exceed business tolerance.                                                   | Select an appropriate backup/RPO tier, document restore process, and pass a restore drill before live rollout.                                   |
| Agent-generated code diverges from requirements               | Code can compile while violating business rules.                                           | Repository specs are authoritative; requirement IDs in tasks/tests; small diffs; independent review; acceptance tests written from requirements. |
| Offline/hardware assumptions emerge late                      | Printers, shared tablets, or internet outages can disrupt real service.                    | Select pilot hardware and explicitly decide offline/printer requirements before a production promise.                                            |

## 13. Release phases and completion gates

### Phase 0 — Requirements and architecture decisions

**Goal:** resolve the product decisions that change the domain model, security model, or scope.

Deliverables:

- Approved PRD scope and requirement IDs.
- Initial ADRs for backend stack, tenancy, onboarding/activation, QR token/security model, release-gate policy,
  realtime/catch-up, and deployment boundaries.
- Initial order/payment/fulfillment state diagrams in business terms.
- Approved target jurisdiction or an explicit decision to defer tax/invoice implementation until jurisdiction is
  confirmed.
- Initial test strategy and candidate NFR review.

**Exit gate:** blocking questions are resolved or explicitly parked with accepted risk; Antigravity is instructed not to
invent answers.

### Phase 1 — Foundation and smallest vertical slice

**Goal:** prove a deployed, observable path from one valid QR context through backend/order persistence to a staff
view/KDS and customer status.

Candidate slice:

- One tenant, one outlet, one service context/QR.
- Published menu with simple items.
- One idempotent order submission path.
- Server-calculated total with only the approved initial tax/price rules.
- Staff-visible pending order and approved release gate.
- KDS ticket retrieval and status update.
- Durable state, logs, basic metrics, database migrations, CI/deploy/rollback and recovery checks.

**Exit gate:** end-to-end acceptance tests pass, repeated requests do not duplicate orders, cross-tenant access is
denied, realtime loss does not permanently lose tickets, and deployed staging can be diagnosed.

### Phase 2 — Complete restaurant operating journey

**Goal:** support a realistic shift for the first restaurant scope.

Candidate deliverables:

- Business/outlet setup and approved onboarding paths.
- Menu administration/modifiers/availability.
- POS orders and counter-payment recording.
- KDS stations and item-level state flow.
- Staff roles, sensitive action audits, minimum reports, QR lifecycle controls.
- Agreed bill rules, receipt behavior, tax and rounding.

**Exit gate:** a simulated shift can be completed end to end with documented order, payment, cancellation, and
fulfillment behavior.

### Phase 3 — Hardening and pilot readiness

**Goal:** prove security, performance, recovery, and operational readiness.

Deliverables:

- Approved load, soak, concurrency, and failure-injection tests.
- Security/tenant-isolation tests.
- Backup and restore drill.
- Monitoring, alerts, runbook, rollback plan, and support workflow.
- Pilot hardware/browser checks.

**Exit gate:** all approved release targets pass, high-severity issues are resolved or explicitly accepted, and support
staff know how to respond to failures.

### Phase 4 — Controlled pilot

**Goal:** validate assumptions under real operating conditions before broad rollout.

Deliverables:

- Pilot feedback and real traffic measurements.
- Actual latency, error rate, order burst, support load, and cost data.
- Updated NFRs and risk register.

**Exit gate:** product owner decides whether to expand based on measured results.

### Phase 5 — Online payments

**Goal:** enable one selected online payment provider safely.

Starts only after provider selection, commercial/merchant onboarding, and a dedicated integration specification. Must
pass signature verification, replay protection, retries, reconciliation, late-success, refund/cancellation, and
disabled-feature tests before activation.

### Phase 6 — Cinema concessions

**Goal:** adapt the same order engine to approved cinema seat, counter, pickup, concession-menu, and combo requirements.

A cinema-shaped burst test should occur during Phase 3 even before cinema UX is shipped, since concentrated demand is a
known concern. Cinema feature details and launch date remain TBD.

### Phase 7 — Food court / additional operating modes

Food court is not part of committed v1 scope. Multi-vendor cart, split routing, payment allocation, settlement, and
vendor-specific service levels would need a separate product decision and requirements review.

## 14. Documentation and governance

The repository should become the single implementation source of truth. Conversations with ChatGPT and Claude are
review/workshop spaces; a decision is binding only after it is recorded in the approved PRD or an ADR.

### Minimum documents before implementation of the first vertical slice

1. **PRD v1:** this document, after decisions are approved.
2. **ADRs:** short records of the architecture-shaping choices and alternatives.
3. **Technical architecture:** modules, trust boundaries, request/event flows, deployment, and failure behavior.
4. **Domain model/state diagrams:** order, bill, payment, refund, KDS/item fulfillment, tenant/outlet, and service
   context.
5. **Security/threat model:** QR abuse, tenant isolation, role matrix, onboarding controls, and audit requirements.
6. **Agent rules file for Antigravity:** read the relevant spec before editing; do not decide ambiguous requirements;
   reference requirement IDs; add tests and update docs with changes.
7. **Initial test strategy and release gates:** define acceptance tests before implementation of the corresponding
   slice.

API/event contracts should be prepared before implementing each relevant endpoint/event. Detailed payment-provider
specifications wait until a provider is selected. Operations runbooks, complete load plan, and backup/restore drills are
expanded before the pilot, though basic observability and CI/deployment should start with the foundation.

### Implementation agent rules — required intent

- Read the PRD, relevant ADRs, and technical design before starting a task.
- Do not silently make product or architecture decisions. Add ambiguity to an open-questions log and stop when it blocks
  safe work.
- Include requirement IDs in implementation tasks and acceptance tests.
- Keep business logic in the designated domain/service layer rather than duplicating critical rules in multiple
  frontends.
- Make small reviewable changes and show changed files, tests, known limitations, and spec alignment.
- Test money calculation, authorization, status transitions, idempotency, and concurrency against realistic persistence
  behavior; do not rely only on mocks.
- Update the authoritative docs when an approved change alters behavior.
- A passing build or AI-written test suite is not by itself evidence of production readiness.

## 15. Priority open questions

These questions are intentionally preserved; answers should be recorded in the decision log and, where needed, an ADR.

### Architecture- and data-model-blocking

1. **Onboarding activation:** Can a self-registered business immediately publish a menu and accept live orders, or must
   the business be verified/approved first? Which contact verification and abuse controls are required?
2. **Order release policy:** Is each outlet configured for acceptance-gated OR payment-gated release, can any policy
   require both, what is the default, and who may override it?
3. **Bills and table sessions:** Is there one bill per order, or can multiple orders share a table/session bill? Are
   split bills or partial payments required in v1?
4. **Pricing and jurisdiction:** Which country/countries, currency, tax rules, rounding, receipt/invoice requirements,
   and service fees apply at launch?
5. **Customer identity (Resolved 01 Nov 2026 under SP-11):** Customer name and mobile number are mandatory on every
   order in V1. E-bill sent to mobile. Customer phone OTP verification is a paid Super Admin tenant entitlement (fresh
   per order). Anonymous ordering proposals are superseded. Legal/privacy DPDP compliance remains open under B-06.
   Walk-in POS orders also capture customer identity.
6. **Menu availability:** Is manual sold-out status sufficient, or is inventory count/stock deduction needed? Are
   time-based menus, combos, or scheduled prices required in v1?
7. **Service-context launch scope:** Is v1 restaurant-table plus takeaway/pickup, or are counter/seat contexts also
   needed from launch? Cinema features remain a separate release unless approved.
8. **Platform administration:** What is the minimum Super Admin/support capability needed for onboarding, approvals,
   suspension, tenant recovery, and abuse handling?

### Operations and non-functional

9. **Pilot and traffic:** Which venue is expected to pilot the product, how many outlets/seats/screens/devices does it
   involve, and what peak orders-per-minute/second are plausible? If no pilot is available, who will approve a temporary
   synthetic workload model?
10. **Budget and availability:** What monthly infrastructure budget is acceptable, how much service downtime can a venue
    tolerate, and is manual paper fallback acceptable?
11. **Hardware/offline:** Which tablets, browsers, kitchen/receipt printers, and display sizes are expected? Must
    POS/KDS continue operating if internet is lost?
12. **Business SaaS billing:** Will v1 charge businesses subscription fees, use trials/plans, or defer billing and
    onboard businesses commercially outside the product?
13. **Languages and privacy:** Which customer/staff languages are required, what personal data is retained, for how
    long, and how can it be corrected/deleted?
14. **Payments:** Which provider(s) are under consideration, who owns merchant onboarding, and what cash/UPI/card
    counter payment methods must be supported? A provider decision is not required to build the provider-neutral seam.
15. **Reports and shift controls:** Which minimum reports are necessary for the owner, and are cashier shift open/close,
    cash reconciliation, and manager cash variance workflows required in v1?

## 16. Glossary

| Term              | Working meaning                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Tenant / business | A customer business account and its isolated data/settings.                                                                 |
| Outlet            | A location or operating unit belonging to a business.                                                                       |
| Service context   | The context where the order is served/collected, such as a table, pickup point, counter, or future cinema seat.             |
| QR token          | An opaque token that resolves to an approved service context; not a trusted client-supplied database ID.                    |
| Order             | The request to prepare/provide selected items. It has its own lifecycle.                                                    |
| Bill              | The amount owed under the approved billing rules; grouping and split behavior remain TBD.                                   |
| Payment           | A recorded collection or online payment attempt/result, separate from order status.                                         |
| Refund            | A separately authorized reversal/return of previously collected money.                                                      |
| Fulfillment       | The preparation/ready/delivered state of items or the order.                                                                |
| KDS               | Kitchen Display System used by preparation staff/stations.                                                                  |
| Idempotency key   | A request identifier used to ensure a retry of the same operation does not create a second operation.                       |
| Outbox            | A durable record written with a business transaction so downstream processing can safely discover committed work.           |
| ADR               | Architecture Decision Record: a concise record of a decision, its context, alternatives, consequences, and revisit trigger. |
| RPO / RTO         | Recovery Point Objective (acceptable data-loss window) / Recovery Time Objective (acceptable restoration time).             |

---

## Approval checklist

Before calling this PRD approved for implementation, confirm that:

- [ ] The v1 scope and exclusions are approved.
- [ ] Self-service onboarding activation/verification policy is defined.
- [ ] The order release-gate policy and default are defined.
- [ ] Billing, table/session, pricing, tax, and receipt rules needed for the first slice are defined.
- [ ] Customer identity and walk-in POS data requirements are defined.
- [ ] Launch service contexts and required device/hardware behavior are defined.
- [ ] A pilot/workload model and initial budget/NFR targets are approved, or consciously deferred with documented risk.
- [ ] Required ADRs and the first-slice test gates are approved.

**Current status: Not yet approved for implementation.** No code generation, scaffolding, or production architecture
commitment is authorized by this draft alone.
