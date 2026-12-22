# ASSO QR Order — Phase 2F Implementation Progress Report

**Authority:** Product Owner Directive `PO-DIR-2F-IMPLEMENTATION-01`  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Previous Phase:** Phase 2E.5 — CLOSED AND FROZEN  
**Starting Test Baseline:** 626 passing tests (371 DB + 227 API + 28 Frontend)  
**Final Phase 2F Baseline:** 668 passing tests (383 DB + 249 API + 36 Frontend; 0 failures)  
**Git Status:** Workspace verified non-git; zero git invocations.

---

## 1. Executive Summary & Stage Matrix

All seven stages authorized under `PO-DIR-2F-IMPLEMENTATION-01` are **100% COMPLETED AND VERIFIED**.

| Stage | Scope | Status | Test Coverage |
|---|---|---|---|
| Stage 1 | Database Foundation & Station Configuration (Migration 0024, Drizzle schema, RLS, indexes) | **COMPLETED & VERIFIED** | 11 new tests (Suite 29 in PGlite harness; 383 DB tests total) |
| Stage 2 | Hierarchical Station Routing & Ticket Generation (precedence engine, release integration, Rank 7/8 ticket creation) | **COMPLETED & VERIFIED** | Integrated across Staff Acceptance, Pay-First Release, and Late Receipt Resolution |
| Stage 3 | Device Pairing & Operator Authentication (SHA-256 tokens, Argon2id PIN, 5-attempt/15m lockout, HTTP 429) | **COMPLETED & VERIFIED** | Verified under Fastify subtests 4 & 5 (10 regression subtests) |
| Stage 4 | Kitchen Preparation, Cancellation & Waste (Six-Stage Waste Matrix, commercial conservation, Q-091 bill adjustment) | **COMPLETED & VERIFIED** | Verified under Fastify subtests 6, 7 & 8 |
| Stage 5 | Handover & Derived Order Completion (EXPEDITER_CONTROLLED vs STATION_DIRECT, derived order status) | **COMPLETED & VERIFIED** | Verified under Fastify subtests 9 & 10 |
| Stage 6 | Transactional SSE Events & Recovery (authenticated fetch headers, commit-ordered cursors, 5s polling fallback) | **COMPLETED & VERIFIED** | Verified under Fastify subtest 11 |
| Stage 7 | Next.js KDS Interface & Monorepo Verification (staff KDS views, full test suites, non-git audit) | **COMPLETED & VERIFIED** | 8 new frontend tests (36 web tests total); Next.js 14 production build succeeds |

---

## 2. Stage-by-Stage Implementation Summary

### 2.1 Stage 1: Database Foundation & Station Configuration
- **Forward-Only Migration 0024:** `packages/db/migrations/0024_kitchen_fulfillment_foundation.sql`.
- **Ten Dedicated Tables:** `kitchen_stations`, `menu_item_station_routes`, `menu_category_station_routes`, `kitchen_tickets`, `kitchen_ticket_items`, `kitchen_station_event_cursors`, `kitchen_ticket_events`, `kitchen_waste_records`, `kds_device_tokens`, `staff_operator_credentials`.
- **Row-Level Security:** Enforced RLS (`FORCE ROW LEVEL SECURITY`) across all kitchen tables for `asso_app_user`.
- **Immutability Triggers:** Append-only triggers on `kitchen_ticket_events` and `kitchen_waste_records` enforcing SQLSTATE 55000.
- **Q-091 Schema Foundation:** Extended `bill_adjustments` with typed columns `target_order_line_id` and `unserved_quantity` with strict check constraints.

### 2.2 Stage 2: Hierarchical Station Routing & Release Integration
- **Precedence Hierarchy Engine:** `resolveItemStation`:
  1. Menu Item Override (`menu_item_station_routes`)
  2. Menu Category Fallback (`menu_category_station_routes`)
  3. Outlet Primary Kitchen Station (`outlets.primary_kitchen_station_id`)
- **Fail-Closed Protection:** Throws HTTP 422 `unroutable_kitchen_item` if any item cannot resolve an active station. Modifiers strictly inherit parent item station routing.
- **Atomic Ticket Generation:** `generateKitchenTicketsForOrderAtomic` creates multi-station tickets atomically inside the release transaction following monotonic lock hierarchy:
  - Rank 4: Order
  - Rank 7: Kitchen Ticket
  - Rank 8: Kitchen Ticket Items
  - Rank 9: Station Event Cursor

### 2.3 Stage 3: Device Pairing & Line Operator Authentication
- **Display Device Tokens:** Hardware displays enrolled with `POST /outlets/:outletId/kds/devices`. The server stores only the SHA-256 hash (`kds_device_tokens.token_hash`), presenting the raw high-entropy bearer token (`kds_dev_...`) once upon creation.
- **Fast Individual Operator PINs:** Argon2id-hashed PINs stored in `staff_operator_credentials` using OWASP minimum recommended parameters (memoryCost: 19456 KiB, timeCost: 2, parallelism: 1, outputLen: 32) via `@node-rs/argon2`. Dual verification provides transparent in-place Scrypt-to-Argon2id upgrade upon successful verification.
- **Brute-Force Lockout:** Tracks `failed_attempts` in committed transactions. Upon 5 consecutive failed PIN entries, enforces a strict 15-minute lockout (`locked_until = clock_timestamp() + interval '15 minutes'`) with HTTP 429 `operator_locked_out`. Active lockout immediately rejects authentication attempts even with valid PINs. Zero secret leakage across all credentials responses.

### 2.4 Stage 4: Kitchen Preparation, Bump Transitions & Food Waste
- **Bump Transitions:** Linear state machine: `New` -> `Preparing` -> `Ready`.
- **Six-Stage Cancellation & Waste Recording:**
  - `Pre-Preparation` (New): Zero food waste logged. Commercial quantity reduced ($Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting\_fulfillment}}$).
  - `In-Preparation` / `Ready`: Automatic culinary waste record logged in `kitchen_waste_records` with mandatory reason code (`CUSTOMER_CANCELLED`, `MISTAKE`, `DROPPED`, `SPOILED`, `WRONG_ORDER`).
- **Culinary Re-Cooks:** Independent physical waste logging (`logKitchenWasteOperation`) permits logging culinary waste ($Q_{\text{wasted}} \ge Q_{\text{ordered}}$) without mutating commercial customer quantities.
- **Q-091 Option B Explicit Staff Bill Adjustment:** Kitchen operations never mutate financial bills or cash ledgers. Unserved quantities are explicitly adjusted via `applyBillAdjustmentOperation` referencing `target_order_line_id` and `unserved_quantity`.

### 2.5 Stage 5: Handover Authority & Derived Order Completion
- **Configurable Handover Authority:**
  - `EXPEDITER_CONTROLLED` (Default): Line cooks attempting handover receive HTTP 403 `expediter_handover_required`. Only Expediter or Restaurant Manager roles may confirm handover.
  - `STATION_DIRECT`: Preparation station line cooks may hand over directly.
- **Derived Terminal States:**
  - When $\sum Q_{\text{handed\_over}} > 0$ and $\sum Q_{\text{awaiting}} = 0$: Order derives `status = 'Completed'`, setting `terminal_at = NOW()`.
  - When $\sum Q_{\text{handed\_over}} == 0$ and $\sum Q_{\text{cancelled}} == \sum Q_{\text{ordered}}$: Order derives `status = 'Cancelled'`, setting `terminal_at = NOW()`. Never marked Completed!
  - Handed-over items reject cancellation with HTTP 409 `item_already_handed_over`.

### 2.6 Stage 6: Real-Time Event Streaming & Monotonic Polling
- **SSE Stream:** `GET /outlets/:outletId/kds/stations/:stationId/events` supports authenticated streaming with headers `x-device-token` or staff JWT.
- **Monotonic Cursors:** Station event cursors increment monotonically per station, written synchronously within each mutation transaction.
- **Symmetrical Polling Fallback:** `GET /outlets/:outletId/kds/stations/:stationId/poll` provides gapless cursor recovery matching the SSE payload schema.

### 2.7 Stage 7: Next.js KDS Interface & Monorepo Verification
- **App Router Pages:**
  - `/staff/kds` (Station switchboard)
  - `/staff/kds/[stationId]` (Full-screen kitchen display)
  - `/staff/kds/devices` (Hardware tablet enrollment & token management)
- **Reusable Staff KDS Components:**
  - `OperatorPinPad.tsx` (Masked PIN pad with 5-attempt lockout feedback)
  - `KdsItemActionModal.tsx` (Bumping, partial handover, 6-stage cancellation, re-cook waste)
  - `KdsDisplayView.tsx` (Station tickets grid, elapsed timers, rush toggles, quick bumps)
  - `StationSelectionView.tsx` (Station list, primary station configuration, add station modal)
  - `DevicePairingView.tsx` (Hardware tablet pairing with one-time raw token presentation)
- **Boundary Invariants:** AGENTS.md §2.1 verified: Zero direct database imports in `apps/web`. All operations interact exclusively through `@asso/api-client`.
- **Production Build:** Next.js 14 production build (`npm run build`) succeeded with 87.3 kB shared First Load JS.

---

## 3. Verification Test Evidence

- **Database Migration & RLS Suite:** 383 passing tests across 29 suites.
- **Fastify API Suite:** 249 passing integration tests (including 22 in `staff-kds-api.test.mjs` across 10 SP-20.4 regression subtests).
- **Frontend Web Suite:** 36 passing tests (including 8 in `frontend-kds-contracts.test.mjs`).
- **Total Passing Baseline:** **668 passing tests (0 failures)**.
