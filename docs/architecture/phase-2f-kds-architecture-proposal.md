# Phase 2F — Kitchen Display System (KDS): Technical Architecture Proposal

**Document ID:** `PHASE-2F-ARCH-PROPOSAL`  
**Directive Authority:** `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01` (Baseline: `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — ARCHITECTURAL SPECIFICATION (Implementation Gated)**  
**Implementation Authorization:** NOT YET GRANTED (Zero physical code, DDL, or database schema modifications)  

---

## 1. Architectural Scope & Purpose

This proposal defines the technical architecture for the ASSO QR Order **Kitchen Display System (KDS), Station Routing & Fulfillment subsystem (Phase 2F)**.

The architecture connects accepted and released customer orders from Phase 2B, Phase 2D, and Phase 2E to physical kitchen execution, real-time ticket display, station-level preparation state transitions, expediter coordination, food handover, and derived order completion.

### Architecture Principles:
1. **One Authoritative Order Engine:** KDS does not create parallel order state. It manages fulfillment tickets derived directly from released orders.
2. **PostgreSQL as Sole Source of Truth:** All ticket states, preparation milestones, waste records, and timestamps persist in PostgreSQL before UI confirmation. Real-time messages are notifications to refetch state, never the source of truth (Blueprint §4 Rule 9).
3. **Decoupled Financial & Fulfillment Boundaries:** KDS state transitions derive order completion, unlocking bill settlement. However, KDS never directly mutates bills, payments, refunds, or tax ledgers.
4. **Monotonic Lock Ordering:** Extends the approved global lock hierarchy to eliminate transactional deadlocks (`SQLSTATE 40P01`).
5. **Strict Client Boundary:** Next.js presentation components consume the Fastify REST/SSE API exclusively via `@asso/api-client` over HTTP, preserving zero database imports in `apps/web`.

---

## 2. System Architecture & Component Interaction

```mermaid
flowchart TD
    subgraph ClientLayer ["Client Presentation Layer (apps/web)"]
        KDS_Station["KDS Station View\n(/staff/kds/:stationId)"]
        KDS_Expediter["KDS Expediter View\n(/staff/kds/expediter)"]
        KDS_Admin["KDS Station Admin\n(/staff/kds/settings)"]
    end

    subgraph APILayer ["Fastify Modular API (services/api)"]
        StaffRoutes["Staff Routes Adapter\n(services/api/src/modules/staff/kitchen.routes.ts)"]
        SSERoutes["Kitchen Event Stream\n(GET /staff/v1/kitchen/events)"]
        KitchenService["Kitchen Domain Engine\n(services/api/src/domain/kitchen-service.ts)"]
        OrderService["Order Release Engine\n(services/api/src/domain/staff-order-service.ts)"]
        SettlementService["Settlement Engine\n(services/api/src/domain/settlement-service.ts)"]
    end

    subgraph DatabaseLayer ["Authoritative PostgreSQL Database"]
        OrdersTable[("orders & order_lines\n(Rank 4 Locks)")]
        CashDrawerTable[("cash_drawer_shifts\n(Rank 5 Locks)")]
        DayCloseTable[("business_day_close_records\n(Rank 6 Locks)")]
        TicketsTable[("kitchen_tickets\n(Rank 7 Locks, UUID ASC)")]
        TicketItemsTable[("kitchen_ticket_items\n(Rank 8 Locks, UUID ASC)")]
        StationCursorsTable[("kitchen_station_event_cursors\n(Rank 9 Locks, UUID ASC)")]
        EventsTable[("kitchen_ticket_events &\nkitchen_waste_records\n(SQLSTATE 55000)")]
        BillsTable[("bills & payments\n(Rank 3 & 3.5 Locks)")]
        CredsTable[("staff_operator_credentials &\nkds_device_tokens")]
    end

    KDS_Station -->|HTTP REST & SSE| StaffRoutes
    KDS_Expediter -->|HTTP REST & SSE| StaffRoutes
    KDS_Admin -->|HTTP REST| StaffRoutes

    StaffRoutes --> KitchenService
    SSERoutes --> KitchenService
    OrderService -->|Release Trigger| KitchenService
    KitchenService -->|Derive Completion| SettlementService

    KitchenService --> TicketsTable
    KitchenService --> TicketItemsTable
    KitchenService --> StationCursorsTable
    KitchenService --> EventsTable
    KitchenService --> CredsTable
    OrderService --> OrdersTable
    SettlementService --> BillsTable
```

---

## 3. Database Schema Design (Forward-Only Migration 0024)

Phase 2F introduces eight (8) forward-only relational tables and one outlet schema extension in `packages/db/migrations/0024_kitchen_stations_and_tickets.sql`:

### 3.1 Kitchen Stations (`kitchen_stations`)
Defines physical or logical preparation areas within an outlet:
```sql
CREATE TABLE "kitchen_stations" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "station_code" TEXT NOT NULL, -- e.g. 'GRILL', 'BAR', 'PANTRY', 'HOT_KITCHEN', 'EXPEDITER'
    "station_name" TEXT NOT NULL, -- e.g. 'Main Grill & Tandoor', 'Cocktail Bar'
    "station_type" TEXT NOT NULL DEFAULT 'PREPARATION', -- 'PREPARATION' | 'EXPEDITER'
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "uq_kitchen_stations_outlet_code" UNIQUE ("tenant_id", "outlet_id", "station_code"),
    CONSTRAINT "fk_kitchen_stations_outlet" FOREIGN KEY ("tenant_id", "outlet_id") 
        REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "chk_kitchen_stations_type" CHECK ("station_type" IN ('PREPARATION', 'EXPEDITER'))
);
```

### 3.2 Outlet Default Primary Station Extension (`outlets.primary_kitchen_station_id`)
Ensures that unmapped items have a guaranteed fallback station. If unmapped and no primary station exists, order release fails closed with HTTP 422 `unroutable_kitchen_item`:
```sql
ALTER TABLE "outlets" 
    ADD COLUMN "primary_kitchen_station_id" UUID;

ALTER TABLE "outlets"
    ADD CONSTRAINT "fk_outlets_primary_kitchen_station" 
    FOREIGN KEY ("tenant_id", "id", "primary_kitchen_station_id") 
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") 
    ON DELETE RESTRICT;
```

### 3.3 Station Routing Rules (`menu_item_station_routes` & `menu_category_station_routes`)
Hierarchical routing mappings with Category fallback (SP-20.1 Option A):
```sql
-- Explicit Item Routing Override (Highest Priority)
CREATE TABLE "menu_item_station_routes" (
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "menu_item_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY ("tenant_id", "outlet_id", "menu_item_id"),
    CONSTRAINT "fk_item_route_outlet" FOREIGN KEY ("tenant_id", "outlet_id") 
        REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "fk_item_route_item" FOREIGN KEY ("tenant_id", "menu_item_id") 
        REFERENCES "menu_items"("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "fk_item_route_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id") 
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);

-- Category Fallback Routing (Secondary Priority)
CREATE TABLE "menu_category_station_routes" (
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY ("tenant_id", "outlet_id", "category_id"),
    CONSTRAINT "fk_cat_route_outlet" FOREIGN KEY ("tenant_id", "outlet_id") 
        REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "fk_cat_route_category" FOREIGN KEY ("tenant_id", "category_id") 
        REFERENCES "menu_categories"("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "fk_cat_route_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id") 
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);
```

### 3.4 Kitchen Tickets (`kitchen_tickets`) — Rank 7 Locks
Generated atomically upon order release. One ticket per distinct station assigned to the order's items:
```sql
CREATE TABLE "kitchen_tickets" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "ticket_sequence" INTEGER NOT NULL, -- Daily sequence number copied from order
    "business_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'New', -- 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled'
    "prep_started_at" TIMESTAMPTZ,
    "ready_at" TIMESTAMPTZ,
    "handed_over_at" TIMESTAMPTZ,
    "terminal_at" TIMESTAMPTZ,
    "last_actor_staff_id" UUID,
    "is_rush" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "uq_kitchen_tickets_order_station" UNIQUE ("tenant_id", "outlet_id", "order_id", "station_id"),
    CONSTRAINT "fk_kitchen_tickets_order" FOREIGN KEY ("tenant_id", "outlet_id", "order_id") 
        REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "fk_kitchen_tickets_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id") 
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "chk_kitchen_tickets_status" CHECK ("status" IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled'))
);
```

### 3.5 Kitchen Ticket Items (`kitchen_ticket_items`) — Rank 8 Locks
Line items bound to a specific station ticket with commercial quantity conservation.
Per `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`, commercial order quantities and physical waste are strictly decoupled:
Enforces the **Commercial Quantity Conservation Law**:
$$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting\_fulfillment}}$$
```sql
CREATE TABLE "kitchen_ticket_items" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "item_name" TEXT NOT NULL,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'New', -- 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled'
    
    -- Commercial Quantity Conservation Fields
    "ordered_quantity" INTEGER NOT NULL, -- Preserved original commercial order quantity (immutable)
    "prepared_quantity" INTEGER NOT NULL DEFAULT 0, -- Physical units currently prepared / ready on pass
    "handed_over_quantity" INTEGER NOT NULL DEFAULT 0, -- Commercial units successfully delivered to guest/server
    "cancelled_quantity" INTEGER NOT NULL DEFAULT 0, -- Commercial units cancelled by customer/staff
    "awaiting_fulfillment_quantity" INTEGER NOT NULL, -- Commercial units remaining to be prepared/handed over
    
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "uq_kitchen_ticket_items_line" UNIQUE ("tenant_id", "ticket_id", "order_line_id"),
    CONSTRAINT "fk_ticket_items_ticket" FOREIGN KEY ("ticket_id") 
        REFERENCES "kitchen_tickets"("id") ON DELETE CASCADE,
    CONSTRAINT "fk_ticket_items_line" FOREIGN KEY ("tenant_id", "order_line_id") 
        REFERENCES "order_lines"("tenant_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "chk_ticket_items_status" CHECK ("status" IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled')),
    CONSTRAINT "chk_ticket_items_ordered_qty_positive" CHECK ("ordered_quantity" > 0),
    CONSTRAINT "chk_ticket_items_quantities_non_negative" CHECK (
        "prepared_quantity" >= 0 AND
        "handed_over_quantity" >= 0 AND
        "cancelled_quantity" >= 0 AND
        "awaiting_fulfillment_quantity" >= 0
    ),
    CONSTRAINT "chk_ticket_items_prepared_bound" CHECK (
        "prepared_quantity" <= "awaiting_fulfillment_quantity"
    ),
    CONSTRAINT "chk_ticket_items_quantity_conservation" CHECK (
        "ordered_quantity" = (
            "handed_over_quantity" + 
            "cancelled_quantity" + 
            "awaiting_fulfillment_quantity"
        )
    )
);
```

### 3.6 Per-Station Transactional Event Cursors (`kitchen_station_event_cursors`) — Rank 9 Locks
Maintains an authoritative, gapless, transaction-commit-ordered sequence counter for each station stream.
Eliminates the `BIGSERIAL` sequence-commit inversion hazard under high concurrency:
```sql
CREATE TABLE "kitchen_station_event_cursors" (
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "last_sequence" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "pk_kitchen_station_event_cursors" PRIMARY KEY ("tenant_id", "outlet_id", "station_id"),
    CONSTRAINT "fk_station_cursors_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
        REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "fk_station_cursors_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);
```

### 3.7 Immutable Ticket Audit Ledger (`kitchen_ticket_events`)
Guarded by SQLSTATE `55000` append-only trigger. Emits per-station commit-ordered events with strictly contiguous sequence numbers assigned under station cursor lock:
```sql
CREATE TABLE "kitchen_ticket_events" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "station_sequence" BIGINT NOT NULL, -- Monotonic commit-ordered per-station sequence
    "event_type" TEXT NOT NULL, -- 'TICKET_CREATED' | 'STATUS_CHANGED' | 'ITEM_CANCELLED' | 'RUSH_TOGGLED' | 'RECALL'
    "from_status" TEXT NOT NULL,
    "to_status" TEXT NOT NULL,
    "actor_staff_id" UUID NOT NULL,
    "notes" TEXT,
    "payload" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "uq_ticket_events_station_seq" UNIQUE ("tenant_id", "outlet_id", "station_id", "station_sequence"),
    CONSTRAINT "fk_ticket_events_ticket" FOREIGN KEY ("ticket_id") 
        REFERENCES "kitchen_tickets"("id") ON DELETE RESTRICT,
    CONSTRAINT "fk_ticket_events_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);
```

### 3.8 Kitchen Operational Waste Records (`kitchen_waste_records`)
Tracks physical food shrinkage and ingredient loss incurred by failed preparation attempts or late cancellations (SP-20.3 / Q-031).
Per `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`, physical kitchen waste is tracked completely independently from commercial order quantities:
- **Multiple Preparation Attempts:** One ordered commercial unit may undergo multiple physical preparation attempts.
- **Shrinkage Logging:** A failed attempt logs physical waste in this table without cancelling the customer's awaiting commercial unit.
- **Re-cook / Replacements:** Station cooks can re-fire a replacement attempt to fulfill the commercial unit.
- **Waste May Lawfully Exceed Ordered:** Cumulative physical waste ($Q_{\text{wasted}}$) across attempts may lawfully exceed the commercial ordered quantity ($Q_{\text{ordered}}$) without violating commercial conservation.
- **Decoupled from Customer Bills:** No physical preparation attempt or waste record alters customer bills, payments, or drawer shifts.
```sql
CREATE TABLE "kitchen_waste_records" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "order_line_id" UUID NOT NULL,
    "ticket_item_id" UUID,
    "wasted_quantity" INTEGER NOT NULL,
    "waste_stage" TEXT NOT NULL, -- 'PREPARING' | 'READY'
    "waste_reason_code" TEXT NOT NULL, -- 'CUSTOMER_CANCELLED', 'SPOILED', 'MISTAKE', 'ALLERGY_ALERT', 'DROPPED_FLOOR'
    "reported_by_staff_id" UUID NOT NULL,
    "approved_by_staff_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "chk_waste_quantity_positive" CHECK ("wasted_quantity" > 0),
    CONSTRAINT "chk_waste_stage_valid" CHECK ("waste_stage" IN ('PREPARING', 'READY')),
    CONSTRAINT "fk_waste_records_order" FOREIGN KEY ("tenant_id", "outlet_id", "order_id")
        REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
    CONSTRAINT "fk_waste_records_ticket" FOREIGN KEY ("ticket_id")
        REFERENCES "kitchen_tickets"("id") ON DELETE RESTRICT
);
```

### 3.9 KDS Device Tokens (`kds_device_tokens`)
Manages paired kitchen tablets and station display devices (SP-20.4 Option C):
```sql
CREATE TABLE "kds_device_tokens" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "station_id" UUID, -- Nullable: Expediter or all-station monitoring tablet
    "device_name" TEXT NOT NULL, -- e.g. 'Grill Station iPad 1'
    "device_token_hash" TEXT NOT NULL, -- SHA-256 hash of high-entropy device secret
    "revoked_at" TIMESTAMPTZ,
    "last_seen_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "uq_kds_device_token_hash" UNIQUE ("device_token_hash"),
    CONSTRAINT "fk_kds_device_tokens_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
        REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
    CONSTRAINT "fk_kds_device_tokens_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
        REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE SET NULL
);
```

### 3.10 Staff Operator Credentials (`staff_operator_credentials`)
Stores Argon2id PIN hashes for fast touch-screen operator authentication (SP-20.4 Option C). Resolves documented finding: `staff_users` in migrations 0000–0023 does NOT contain PIN hash columns:
```sql
CREATE TABLE "staff_operator_credentials" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "pin_hash" TEXT NOT NULL, -- Argon2id hash of 4-6 digit numeric PIN
    "pin_salt" TEXT NOT NULL,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "uq_staff_operator_credentials_user" UNIQUE ("tenant_id", "staff_user_id"),
    CONSTRAINT "fk_staff_operator_credentials_user" FOREIGN KEY ("tenant_id", "staff_user_id")
        REFERENCES "staff_users"("tenant_id", "id") ON DELETE CASCADE
);
```

---

## 4. Extension of Canonical Global Lock Order & Acquisition Proofs

In ASSO QR Order, transactional operations must acquire row-level locks strictly top-down to mathematically prevent deadlocks (`SQLSTATE 40P01`).

### 4.1 The Complete 10-Rank Monotonic Global Lock Hierarchy

The canonical hierarchy (established across Phase 2B, 2C, 2D, and frozen Phase 2E.5) is extended by appending kitchen fulfillment and event cursor entities at Ranks 7, 8, and 9:

| Rank | Database Entity | Acquisition Order | Rationale |
| :---: | :--- | :--- | :--- |
| **Rank 0** | `external_money_receipts` | Deterministic `id ASC` | External money intake idempotency |
| **Rank 1** | `service_contexts` | Target context `id` | Table or counter service boundary |
| **Rank 2** | `table_sessions` | Target session `id` | Active dining party boundary |
| **Rank 3** | `bills` | Target bill `id` | Commercial settlement ledger |
| **Rank 3.5** | `payments` | Target payment `id ASC` | Individual tender mutations |
| **Rank 4** | `orders` | Deterministic `id ASC` | Authoritative customer order agreements |
| **Rank 5** | `cash_drawer_shifts` | Target shift `id` | Cash drawer physical accountability (Phase 2E.5) |
| **Rank 6** | `business_day_close_records` | Target close record `id` | Daily outlet fiscal boundary (Phase 2E.5) |
| **Rank 7** | `kitchen_tickets` | Deterministic `id ASC` | Operational station fulfillment tickets |
| **Rank 8** | `kitchen_ticket_items` | Deterministic `id ASC` | Line item state within station tickets |
| **Rank 9** | `kitchen_station_event_cursors` | Deterministic `station_id ASC` | Per-station monotonic commit-ordered event stream cursors |

$$\text{Rank 0} \longrightarrow \text{Rank 1} \longrightarrow \text{Rank 2} \longrightarrow \text{Rank 3} \longrightarrow \text{Rank 3.5} \longrightarrow \mathbf{Rank\ 4\ (orders)} \longrightarrow \text{Rank 5} \longrightarrow \text{Rank 6} \longrightarrow \mathbf{Rank\ 7\ (tickets)} \longrightarrow \mathbf{Rank\ 8\ (ticket\ items)} \longrightarrow \mathbf{Rank\ 9\ (cursors)}$$

> [!IMPORTANT]
> **Strict Monotonic Lock Hierarchy Rules (PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01):**
> 1. **Bills & Payments Acquired Before Orders:** Any operation requiring access to bills (Rank 3) or payments (Rank 3.5) alongside orders (Rank 4) MUST acquire the bill and payment locks **before** acquiring Rank 4 order locks.
> 2. **Explicit Prohibitions on Reverse Acquisition (Zero Out-of-Order Locks):**
>    - **NO operation may acquire Rank 3 (`bills`) after Rank 4 (`orders`).**
>    - **NO operation may acquire Rank 3.5 (`payments`) after Rank 4 (`orders`).**
>    - **NO operation may acquire Rank 4 (`orders`) after Rank 7 (`kitchen_tickets`).**
>    - **NO operation may acquire Rank 7 (`kitchen_tickets`) after Rank 8 (`kitchen_ticket_items`).**
>    - **NO operation may acquire Rank 8 (`kitchen_ticket_items`) after Rank 9 (`kitchen_station_event_cursors`).**
> 3. **Deterministic Multi-Row Ordering:** When locking multiple rows at any single rank (e.g. multiple orders at Rank 4, multiple tickets at Rank 7, multiple ticket items at Rank 8, or multiple station cursors at Rank 9), all target IDs must be sorted and locked in **strictly ascending lexicographical primary key order (`UUID ASC`)**. Reverse or unsorted multi-row locking is strictly prohibited.

### 4.2 Mandatory KDS Mutation Lock Acquisition Sequence

A critical failure mode identified in the Phase 2F discovery correction (`PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`) is **lock inversion**: acquiring a ticket lock at Rank 7 and subsequently attempting to lock parent `orders` at Rank 4. This produces deadlocks when order release or cancellation operations simultaneously acquire Rank 4 before Rank 7.

To guarantee zero deadlocks, **all KDS state mutations must follow the 5-step acquisition sequence**:

```mermaid
flowchart TD
    Step1["Step 1: Non-Locking Pre-Lookup\nSELECT order_id, station_id FROM kitchen_tickets WHERE id = $ticketId"]
    Step2["Step 2: Lock Parent Order (Rank 4)\nSELECT id, status FROM orders WHERE id = $orderId FOR UPDATE"]
    Step3["Step 3: Lock Kitchen Tickets (Rank 7)\nSELECT id, status FROM kitchen_tickets\nWHERE order_id = $orderId FOR UPDATE ORDER BY id ASC"]
    Step4["Step 4: Lock Ticket Items (Rank 8)\nSELECT id, status FROM kitchen_ticket_items\nWHERE ticket_id = $ticketId FOR UPDATE ORDER BY id ASC"]
    Step5["Step 5: Lock Station Cursors (Rank 9) & Mutate\nUPDATE kitchen_station_event_cursors SET last_sequence = last_sequence + 1\nWHERE station_id = $stationId FOR UPDATE (ordered UUID ASC);\nInsert kitchen_ticket_events & derive order completion"]

    Step1 --> Step2 --> Step3 --> Step4 --> Step5
```

**Rule:** **NEVER acquire an order lock after a kitchen ticket lock.** Even if a KDS bump is only updating a single ticket, it must lock the parent order at Rank 4 first whenever peer tickets might be evaluated or order completion might be derived.

### 4.3 Monotonic Lock Acquisition Matrix

| Operation | Locks Required (In Acquisition Order) | Rank Sequence | Lock Mode |
| :--- | :--- | :---: | :--- |
| **Order Release** (`acceptStaffOrderAtomic` / `payFirstOrderOperation`) | 1. `service_contexts`<br>2. `table_sessions`<br>3. `bills`<br>4. `orders` (UUID ASC)<br>5. Insert `kitchen_tickets`<br>6. Insert `kitchen_ticket_items`<br>7. `kitchen_station_event_cursors` (sorted `station_id ASC`) | Rank 1 $\rightarrow$ 2 $\rightarrow$ 3 $\rightarrow$ 4 $\rightarrow$ (insert 7/8) $\rightarrow$ Rank 9 (UUID ASC) | `FOR UPDATE` on Ranks 1–4, 9; fresh inserts at 7/8 |
| **KDS Bump** (`bumpKitchenTicketOperation`: `New` $\rightarrow$ `Prep` $\rightarrow$ `Ready`) | 1. Pre-lookup `order_id`, `station_id`<br>2. `orders` (parent)<br>3. `kitchen_tickets` (target ticket)<br>4. `kitchen_ticket_items` (items)<br>5. `kitchen_station_event_cursors` (station) | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ Rank 9 | `FOR UPDATE` |
| **Expediter Handover** (`handoverAllExpediterTickets`) | 1. `orders` (parent)<br>2. `kitchen_tickets` (all tickets, UUID ASC)<br>3. `kitchen_ticket_items` (all items, UUID ASC)<br>4. `kitchen_station_event_cursors` (all affected stations, UUID ASC) | Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ Rank 9 (UUID ASC) | `FOR UPDATE` |
| **Station Direct Handover** (`handoverKitchenTicketOperation`) | 1. Pre-lookup `order_id`, `station_id`<br>2. `orders` (parent)<br>3. `kitchen_tickets` (all tickets on order, UUID ASC)<br>4. `kitchen_ticket_items` (UUID ASC)<br>5. `kitchen_station_event_cursors` (station) | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ Rank 9 | `FOR UPDATE` |
| **Order Cancellation** (`cancelStaffOrderOperation`) | 1. `orders` (UUID ASC)<br>2. `kitchen_tickets` (UUID ASC)<br>3. `kitchen_ticket_items` (UUID ASC)<br>4. Insert `kitchen_waste_records`<br>5. `kitchen_station_event_cursors` (all affected stations, UUID ASC) | Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ (insert waste) $\rightarrow$ Rank 9 (UUID ASC) | `FOR UPDATE` on Ranks 4, 7, 8, 9 |
| **Line-Level Waste Recording** (`recordKitchenWasteOperation`) | 1. Pre-lookup `order_id`, `station_id`<br>2. `orders`<br>3. `kitchen_tickets`<br>4. `kitchen_ticket_items`<br>5. Insert `kitchen_waste_records`<br>6. `kitchen_station_event_cursors` (station) | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ (insert waste) $\rightarrow$ Rank 9 | `FOR UPDATE` on Ranks 4, 7, 8, 9 |

### 4.4 Rigorous Concurrency Analysis & Deadlock Proofs

#### Proof 1: Order Release vs Concurrent KDS Bump
- **Transaction A (Order Release):** Holds Rank 1 $\rightarrow$ 2 $\rightarrow$ 3 $\rightarrow$ 4 (`orders` row lock). It then inserts new rows into `kitchen_tickets` (Rank 7) and `kitchen_ticket_items` (Rank 8), then locks `kitchen_station_event_cursors` at Rank 9. It never attempts to lock any existing Rank 7 or Rank 8 rows.
- **Transaction B (KDS Bump):** Executes pre-lookup, then attempts to acquire Rank 4 row lock on `orders` `FOR UPDATE`.
- **Interleaving Analysis:**
  - If A acquires Rank 4 `orders` first: B blocks on Rank 4 until A commits. When B wakes, tickets are already inserted and committed. B acquires Rank 4, then Rank 7, Rank 8, and Rank 9, proceeding cleanly.
  - If B attempts to lock an order that is not yet released: B's pre-lookup returns nothing (ticket does not exist yet) or B aborts because the order is not in `Released` status.
  - Zero circular wait: Transaction A holds Rank 4 and waits on no locks. Transaction B waits on Rank 4. The wait-for graph has no cycles.

#### Proof 2: Concurrent Multi-Station Completion
- **Context:** An order has two tickets: Ticket 1 at Station A (Grill) and Ticket 2 at Station B (Bar). Both line cooks press "Handover" simultaneously.
- **Transaction A (Grill Handover):** Pre-looks up `order_id`. Issues `SELECT FOR UPDATE` on `orders` for `order_id`.
- **Transaction B (Bar Handover):** Pre-looks up `order_id` (identical UUID). Issues `SELECT FOR UPDATE` on `orders` for `order_id`.
- **Interleaving Analysis:**
  - Both transactions target the **exact same row lock at Rank 4**.
  - PostgreSQL's row-level lock arbiter grants the Rank 4 lock to either A or B (e.g., A wins).
  - B enters `LockWait` on the Rank 4 row.
  - A proceeds: locks all tickets on order at Rank 7 (sorted UUID ASC), updates Ticket 1 to `HandedOver`, locks Station A cursor at Rank 9, inspects Ticket 2 (still `Ready`), determines order is NOT yet complete, commits, and releases all locks.
  - B immediately wakes and acquires the Rank 4 lock. B acquires all tickets at Rank 7 (sorted UUID ASC). B updates Ticket 2 to `HandedOver`, locks Station B cursor at Rank 9, inspects Ticket 1 (now `HandedOver`), derives $100\%$ handover ($Q_{\text{awaiting}} = 0$), transitions `orders.status` to `Completed`, commits, and releases all locks.
  - Zero deadlocks occur because both transactions serialized on the Rank 4 parent lock before acquiring Rank 7 ticket locks and Rank 9 station cursor locks.

#### Proof 3: Order Cancellation vs Handover
- **Transaction A (Customer cancels order from POS/QR):** Acquires Rank 4 `orders` `FOR UPDATE`.
- **Transaction B (Expediter bumps Handover):** Pre-looks up `order_id`, attempts to acquire Rank 4 `orders` `FOR UPDATE`.
- **Interleaving Analysis:**
  - Both compete for Rank 4 `orders` `FOR UPDATE` first.
  - Whichever acquires Rank 4 first runs to completion while the other waits.
  - If Cancellation wins: Order transitions to `Cancelled`, tickets transition to `Cancelled`, waste is recorded, station cursors advance at Rank 9. When Handover wakes, it revalidates state, sees order is `Cancelled`, and rejects the handover with HTTP 409 `ticket_already_terminal`.
  - If Handover wins: Tickets transition to `HandedOver`, order transitions to `Completed`. When Cancellation wakes, it sees order is `Completed` (or items are `HandedOver`), and rejects the cancellation with HTTP 409 `item_already_handed_over`.
  - Zero circular wait: Monotonic ordering on Rank 4 prevents interleaving.

$$\forall T_i, T_j,\ \text{Locks}(T_i) \cap \text{Locks}(T_j) \neq \emptyset \implies \text{first\_lock}(T_i) = \text{first\_lock}(T_j) = \text{Rank 4 (orders)} \implies \text{No Deadlock}$$

#### Proof 4: Multi-Station Cursor Lock Ordering
- **Context:** An order release or multi-station cancellation touches multiple stations (e.g. Station Grill: `UUID_G` and Station Bar: `UUID_B`).
- **Rule:** Whenever a transaction must advance or lock cursors for more than one station, it **MUST sort the target `station_id` values in ascending lexicographical UUID order**:
  $$\text{station\_id}_{(1)} < \text{station\_id}_{(2)} < \dots < \text{station\_id}_{(k)}$$
- Even if two concurrent order releases route items to the same set of stations, both transactions acquire the station cursor row locks in the exact same order (Grill then Bar). A circular wait between station cursor locks is mathematically impossible.

### 4.5 Implicit Foreign-Key and Trigger Lock Analysis

A subtle hazard in PostgreSQL transaction concurrency is **implicit lock escalation** caused by foreign key constraints and triggers:
1. **Foreign Key Enforcement (`kitchen_tickets` $\rightarrow$ `orders`):**
   - When a row is inserted into `kitchen_tickets`, PostgreSQL executes an internal check against `orders` to verify the foreign key constraint `fk_kitchen_tickets_order`.
   - In PostgreSQL, foreign-key validation takes a `FOR KEY SHARE` lock on the referenced `orders` row.
   - If a transaction were to insert `kitchen_tickets` before locking `orders`, and another concurrent transaction held a lock on `orders`, a race or lock inversion could occur.
   - **Resolution:** In our 5-step KDS mutation protocol and order release hook, the transaction **ALREADY holds an exclusive row lock (`FOR UPDATE`) on `orders` (Rank 4)** prior to inserting or locking `kitchen_tickets` (Rank 7). Because PostgreSQL recognizes that the current transaction already holds `FOR UPDATE`, the implicit `FOR KEY SHARE` check completes instantaneously on the self-owned lock without re-requesting or blocking.
2. **Cascading and Child Triggers:**
   - Triggers on `kitchen_ticket_events` (SQLSTATE `55000`) and `kitchen_waste_records` are purely append-only and operate strictly on child tables at Rank 8+. They never execute queries or acquire locks on parent or higher-ranked tables (Ranks 0–6).
   - Hence, trigger execution does not introduce out-of-order lock acquisition.

---

## 5. Real-Time Delivery & Event Recovery Strategy

Per Blueprint §4 Rule 9: *Realtime messages, if introduced, are notifications to refetch state; they are never the sole source of truth.*

### 5.1 Architecture Decision: Authenticated Fetch-Based Streaming with Incremental Polling Fallback

#### 1. Why Browser `EventSource` is Rejected for Authenticated KDS Displays:
- Standard browser Web API `EventSource` **does not support custom HTTP request headers**.
- In typical web implementations, developers are forced to transmit authentication tokens as URL query parameters (e.g. `/events?token=secret`).
- Passing device credentials or bearer tokens in query parameters violates core security rules: tokens appear in access logs, proxy logs, browser history, and HTTP referrer headers.
- **Approved Solution:** The Next.js staff KDS client consumes the Server-Sent Events stream using **authenticated `fetch()` streaming** with `ReadableStream` (`response.body.getReader()`).
- This permits secure transmission of required headers:
  - `Authorization: Bearer <staff_jwt>`
  - `X-KDS-Device-Token: <kds_device_secret>`
  - `Accept: text/event-stream`

#### 2. Critical Flaw of Non-Transactional Sequences (`BIGSERIAL`) & The Per-Station Cursor Solution:
- **The PostgreSQL Sequence Hazard:**
  PostgreSQL sequences (`BIGSERIAL`, `nextval()`) allocate numbers outside the transaction's isolation snapshot to maximize concurrency.
  If Transaction 1 allocates sequence 100, and Transaction 2 allocates sequence 101, Transaction 2 may commit *before* Transaction 1 commits.
  If a client fetches events at that moment, it observes sequence 101 and advances its local cursor to `last_sequence = 101`.
  When Transaction 1 subsequently commits with sequence 100, the client resuming with `since_sequence = 101` will **permanently miss event 100**.
  **Rule:** Ordinary sequence allocation (`BIGSERIAL` / `nextval()`) must NEVER be represented as a guarantee of transaction commit ordering.
- **The Approved Solution: Per-Station Transactional Event Cursors (`kitchen_station_event_cursors`):**
  1. Each station stream maintains exactly one cursor row in `kitchen_station_event_cursors`.
  2. The cursor is advanced using an atomic `UPDATE` with row locking (`FOR UPDATE` at Rank 9) in the exact same database transaction that inserts the event into `kitchen_ticket_events`.
  3. The exclusive row lock is held until the transaction commits or rolls back.
  4. Any concurrent transaction attempting to emit an event for the same station must wait on the cursor row lock.
  5. As a result, sequence allocation is **strictly identical to commit ordering**.
  6. Sequences per station are strictly contiguous: $1, 2, 3, \dots, N$. Gaps, missing events, and out-of-order commits are mathematically eliminated.

#### 3. Formal Concurrency & Recovery Proofs Across Six Critical Scenarios:

##### Scenario 1: Concurrent Events for One Station
- **Setup:** Two line cooks at the same Grill station bump different tickets simultaneously (Tx1: Ticket A to `Ready`, Tx2: Ticket B to `Ready`).
- **Mechanism:** Both transactions acquire their respective Rank 4 order locks and Rank 7 ticket locks. When attempting to advance the station cursor, both issue `UPDATE kitchen_station_event_cursors ... WHERE station_id = $stationId RETURNING last_sequence`.
- **Resolution:** PostgreSQL row-level lock arbiter grants the Rank 9 cursor lock to Tx1. Tx2 enters `LockWait` on the cursor row. Tx1 increments `last_sequence` to $K$, inserts into `kitchen_ticket_events` with `station_sequence = K`, and commits. Tx2 immediately wakes, sees the committed row at $K$, increments `last_sequence` to $K+1$, inserts with `station_sequence = K+1`, and commits. Sequences are strictly commit-ordered and gapless ($K, K+1$).

##### Scenario 2: One Order Generating Events for Multiple Stations
- **Setup:** Order release or whole-order cancellation touches Station Grill (`UUID_G`) and Station Bar (`UUID_B`).
- **Mechanism:** To prevent deadlock with other multi-station transactions, all target stations are sorted and locked in **strictly ascending lexicographical order**: `station_id` sorted by `UUID ASC`.
- **Resolution:** If Tx1 and Tx2 both affect Grill and Bar, both acquire `UUID_B` (Bar) first, then `UUID_G` (Grill). Circular wait between station cursors is mathematically impossible.

##### Scenario 3: Concurrent Cancellation and Handover
- **Setup:** Table cancels an order at POS while the expediter marks the order `HandedOver` at the pass.
- **Mechanism:** Both operations acquire the parent `orders` row lock at Rank 4 before touching tickets (Rank 7) or cursors (Rank 9).
- **Resolution:** Whichever transaction acquires Rank 4 first runs to completion and emits its event under its Rank 9 cursor lock. When the second transaction acquires Rank 4, it revalidates order state:
  - If cancellation committed first, handover revalidates, detects terminal state, and fails with HTTP 409 `ticket_already_terminal`.
  - If handover committed first, cancellation revalidates, detects items are handed over, and fails with HTTP 409 `item_already_handed_over`.
  - Exactly one outcome commits; the rejected transaction aborts without emitting an event or advancing the cursor.

##### Scenario 4: Transaction Rollback
- **Setup:** A transaction advances the station cursor and attempts to insert an event, but encounters a downstream error or constraint violation (or client abort).
- **Mechanism:** The transaction triggers a database `ROLLBACK`.
- **Resolution:** Because cursor advancement and event insertion occur within the same transactional boundary, PostgreSQL rolls back all mutations. The row lock on `kitchen_station_event_cursors` is released, and the sequence counter reverts to its prior committed value. No phantom sequence numbers are consumed, and no uncommitted events leak to SSE clients.

##### Scenario 5: Client Reconnect and Replay
- **Setup:** KDS tablet experiences a temporary Wi-Fi glitch, loses connection, and reconnects sending `GET /staff/v1/kitchen/events?station_id=:id&since_sequence=104`.
- **Mechanism:** The server queries `kitchen_ticket_events` where `tenant_id = :tenantId AND outlet_id = :outletId AND station_id = :stationId AND station_sequence > 104 ORDER BY station_sequence ASC`.
- **Resolution:** Because sequence numbers are strictly commit-ordered without gaps, the server streams every missed event ($105, 106, \dots, N$) in exact chronological order. The client catches up seamlessly without data loss or duplicate state application.

##### Scenario 6: Five-Second Polling Fallback
- **Setup:** KDS tablet operates in an environment where intermediate proxies or firewalls drop long-lived HTTP streaming connections.
- **Mechanism:** Upon streaming failure, the web client switches automatically to polling `GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:lastSeq` every 5 seconds.
- **Resolution:** The polling endpoint uses the exact same `since_sequence` parameter evaluated against `kitchen_ticket_events.station_sequence`. Polling and streaming are 100% symmetric; when the network stabilizes, the client resumes streaming without state reset.

#### 4. Lightweight Signal Contract:
When tickets change, Fastify broadcasts a lightweight ping:
```json
{
  "event": "TICKET_MUTATED",
  "sequence": 48202,
  "station_id": "8a32b6e1-95cd-449e-b2d2-8b4d81234567",
  "ticket_id": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
  "order_id": "4b9210aa-789a-4c22-b5e1-889812345678",
  "status": "Ready",
  "timestamp": "2026-11-10T14:30:00.123Z"
}
```

#### 4. Symmetric Resilient Catch-Up Polling:
Upon receiving the event (or when waking from network disconnection), the KDS queries `GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:seq` to fetch mutated persisted state from PostgreSQL. If the SSE stream disconnects, the KDS client automatically falls back to polling using the exact same cursor query every **5 seconds** until the stream is reestablished.

---

## 6. Integration with Bill Settlement & Derived Order Completion

### 6.1 The Settlement Integrity Gate
In `settlement-service.ts` (lines 600–615), `settleBillOperation` enforces:
```typescript
const activeOrdersRes = await tx.execute(sql`
  SELECT "id", "status" FROM "orders"
  WHERE "tenant_id" = ${principal.tenantId}::uuid
    AND "bill_id" = ${billId}::uuid
    AND "status" NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')
`);
if (activeOrdersRes.rows.length > 0) {
  throw new DomainError('active_orders_remain', 'All orders on bill must be Completed or Cancelled before settlement', 409);
}
```

### 6.2 Atomic Commercial Quantity Derivation Engine & Independent Physical Waste

Per `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`, commercial fulfillment and physical kitchen waste are decoupled:

1. **Commercial Quantity Aggregation:**
   The domain service holds the Rank 4 lock on parent `orders` (`FOR UPDATE`) and aggregates constituent commercial line quantities across all tickets on order $O$:
   - $Q_{\text{ordered}} = \sum \text{ordered\_quantity}$
   - $Q_{\text{handed\_over}} = \sum \text{handed\_over\_quantity}$
   - $Q_{\text{cancelled}} = \sum \text{cancelled\_quantity}$
   - $Q_{\text{awaiting}} = \sum \text{awaiting\_fulfillment\_quantity}$
2. **Commercial Quantity Conservation Invariant:**
   $$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting}}$$
3. **Independent Physical Preparation & Waste Ledger:**
   - Physical kitchen preparation attempts and wasted ingredients are tracked in `kitchen_waste_records` independently from commercial line quantities.
   - One commercial order unit may have multiple physical preparation attempts.
   - A failed attempt generates a physical waste record without decrementing or cancelling the customer's awaiting commercial unit.
   - Cumulative physical waste ($Q_{\text{wasted}}$) may lawfully exceed commercial ordered quantity ($Q_{\text{ordered}}$) across multiple attempts (e.g. re-firing burned or dropped food).
   - No physical preparation attempt may cause the customer to be billed for a duplicate commercial unit.
4. **Authoritative Derived Completion Rules:**
   $$\mathbf{orders.status} = \begin{cases}
   \mathbf{Completed} & \text{if } Q_{\text{handed\_over}} > 0 \land Q_{\text{awaiting}} = 0 \\
   \mathbf{Cancelled} & \text{if } Q_{\text{handed\_over}} = 0 \land Q_{\text{awaiting}} = 0 \land Q_{\text{cancelled}} = Q_{\text{ordered}} \\
   \mathbf{Released} & \text{if } Q_{\text{awaiting}} > 0
   \end{cases}$$
5. **All-Waste Cancellation Rule:** If all items in an order are cancelled due to physical kitchen waste / spoilage without any portion being served ($Q_{\text{handed\_over}} = 0$ and $Q_{\text{cancelled}} = Q_{\text{ordered}}$), the order derives **`Cancelled`**, NEVER `Completed`.
6. **Modifier & Add-on Double-Counting Guard:** Modifiers and customized instructions inherit their parent order line's station routing and are nested under the parent ticket item. They do **not** contribute independent units to $Q_{\text{ordered}}$ unless explicitly defined as independent commercial order lines.
7. **Concrete Operational Scenarios:**
   - *Scenario A (Partial Preparation):* Table orders 3 Pizzas ($Q_{\text{ordered}} = 3$). Oven station finishes 1 Pizza ($Q_{\text{prepared}} = 1$), while 2 remain baking ($Q_{\text{awaiting}} = 2$). The order remains in status `Released`.
   - *Scenario B (Partial Handover):* Runner delivers the 1 hot Pizza to the table ($Q_{\text{handed\_over}} = 1$). $Q_{\text{awaiting}} = 2$. Status remains `Released`.
   - *Scenario C (In-Prep Physical Spoilage with Re-cook):* 1 Smash Burger ordered ($Q_{\text{ordered}} = 1$). Cook drops patty on floor. A physical waste record is logged to `kitchen_waste_records` (`wasted_quantity = 1`, `DROPPED_FLOOR`). Commercial quantity is NOT cancelled ($Q_{\text{cancelled}} = 0, Q_{\text{awaiting}} = 1$). Cook re-fires a replacement patty. Replacement is cooked and delivered to table ($Q_{\text{handed\_over}} = 1, Q_{\text{awaiting}} = 0$). Commercial conservation holds: $1 = 1 + 0 + 0$. Order derives `Completed`. Customer billed for exactly 1 burger.
   - *Scenario D (Partial Commercial Cancellation):* Guest cancels 1 baking Pizza ($Q_{\text{cancelled}} = 1$). Cook stops baking. If patty/dough was wasted, physical loss is logged in `kitchen_waste_records`. Commercial conservation holds: $3 = 1 \text{ (handed over)} + 1 \text{ (cancelled)} + 1 \text{ (awaiting)}$. Status remains `Released`.
   - *Scenario E (Fulfillment Completion):* Cook finishes and runner delivers the remaining Pizza ($Q_{\text{handed\_over}} = 2$). Now $Q_{\text{awaiting}} = 0$ and $Q_{\text{handed\_over}} = 2 > 0$. The order atomically derives `Completed`, unblocking bill settlement.
   - *Scenario F (Total Waste / Table Walkout):* 2 Steaks are cooked to Ready ($Q_{\text{prepared}} = 2$). The table walks out before service. Both steaks are discarded with physical waste stage `READY_UNSERVED` ($Q_{\text{wasted}} = 2$), and the commercial lines are cancelled ($Q_{\text{cancelled}} = 2, Q_{\text{handed\_over}} = 0, Q_{\text{awaiting}} = 0$). Because $Q_{\text{handed\_over}} = 0$ and $Q_{\text{cancelled}} = Q_{\text{ordered}}$, the order transitions to `Cancelled`.

---

## 7. Security, Device Pairing & Fast Operator PIN Authentication

Phase 2F implements **Option C: Device Pairing + Fast Operator PIN (SP-20.4)**.

### 7.1 Two-Tier Security Architecture
1. **Tier 1: Device Pairing (`kds_device_tokens`)**
   - Each physical KDS tablet is paired by an authorized manager (`restaurant.manage`).
   - Generates a high-entropy secret token (`kds_dev_...`). Fastify stores only the SHA-256 hash.
   - Binds the device to a specific tenant, outlet, and optionally a specific station (or expediter pass).
   - If a tablet is stolen or damaged, management revokes the token instantly in the admin UI.
2. **Tier 2: Fast Operator Authentication (`staff_operator_credentials`)**
   - Resolves documented schema finding: `staff_users` in migrations 0000–0023 does NOT contain PIN hash columns. Migration 0024 introduces `staff_operator_credentials`.
   - Line cooks enter a fast 4-to-6 digit numeric PIN on the paired tablet.
   - Fastify validates the PIN against the Argon2id hash.
   - **Brute-Force Lockout:** Five (5) consecutive failed PIN attempts trigger a mandatory 15-minute lockout (`locked_until = now() + interval '15 minutes'`). Lockouts are audited and require manager reset or cooldown.
   - The verified operator's `staff_user_id` is recorded on every ticket bump, handover, recall, and waste entry.

### 7.2 Role-to-Permission Mapping Matrix

The SP-18 framework is extended with six dedicated KDS permissions seeded in `permissions`:

| Permission Identifier | Kitchen Cook | Expediter / Runner | Shift Supervisor | Restaurant Manager | Business Owner |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `kds.station.view` | **Granted** | **Granted** | **Granted** | **Granted** | **Granted** |
| `kds.station.bump` | **Granted** | **Granted** | **Granted** | **Granted** | **Granted** |
| `kds.handover.execute` | If Direct Mode | **Granted** | **Granted** | **Granted** | **Granted** |
| `kds.ticket.recall` | Denied | Denied | **Granted** | **Granted** | **Granted** |
| `kds.waste.record` | **Granted** | **Granted** | **Granted** | **Granted** | **Granted** |
| `kds.waste.approve` | Denied | Denied | Denied | **Granted** | **Granted** |

---

## 8. Financial Separation & Open Bill Adjustment (Q-091)

Under Product Owner Directives `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, and `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`:

### 8.1 Strict Financial Decoupling
- Kitchen cancellations and food waste records are strictly operational; they **never directly modify payments, refunds, cash drawers, or bills**.
- Kitchen roles (`Kitchen`) are strictly barred from modifying bills, payments, or financial ledgers.

### 8.2 Exact End-to-End Interaction Lifecycle (Q-091 Option B)
The interaction between kitchen fulfillment and customer billing is strictly partitioned across six sequential phases:
1. **Kitchen Cancellation:** Kitchen staff cancel unserved item quantities in `kitchen_ticket_items` ($Q_{\text{cancelled}}$ updated, $Q_{\text{awaiting}}$ decremented). The operation is purely operational.
2. **Waste Recording:** If cancelled during preparation or ready state, physical food loss is logged to `kitchen_waste_records` capturing item, quantity, stage, reason, and actor. Decoupled from customer ledger.
3. **Original Bill Total Preserved:** `bills.subtotal_paise` and payable total $T$ remain at the original ordered amount. The unserved line remains itemized on the bill.
4. **Authorized Staff Bill Adjustment:** For open dine-in tables, an authorized Cashier or Shift Supervisor reviews unserved items and applies an approved bill adjustment before settlement. Existing discount thresholds, supervisor permission requirements (`pos.bill.discount_discretionary`, `pos.bill.discount_exceptional`), and manager approval frameworks (SP-18, Q-083) remain strictly authoritative and are NOT broadened.
5. **Settlement ($N = T$):** The bill is presented with the adjustment applied. Once net valid payments satisfy $N = T$ and all orders are terminal (`Completed` or `Cancelled`), the bill settles. Without an explicit adjustment, the original bill total remains payable.
6. **Post-Settlement Refunds / Reversals:** If an order/bill was already settled, bill adjustment is blocked (`bill_already_closed` 409). Staff must use authorized refund/reversal workflows (Phase 2E.4A-2 Route 2 refund or reversal).

### 8.3 Domain Inspection & Preferred Schema Extension for `bill_adjustments`
Inspection of `packages/db/src/schema/financial.ts` confirms that `bill_adjustments` currently operates at the bill aggregate level (`amount_paise`, `adjustment_type`, `reason`, `authorized_by_staff_id`, `approval_request_id`) without line-level fields.

To link bill adjustments to unserved kitchen lines with full auditability:
- **Evaluation of Typed Columns vs Free-Text:** While free-text metadata in `reason` (`UNSERVED_LINE:<id>:QTY:<n>`) requires zero schema changes, the Product Owner explicitly prefers **typed, auditable references** over free-text metadata where the existing architecture permits.
- **Preferred Extension in Migration 0024:**
  ```sql
  ALTER TABLE "bill_adjustments"
      ADD COLUMN "target_order_line_id" UUID REFERENCES "order_lines"("id") ON DELETE SET NULL,
      ADD COLUMN "unserved_quantity" INTEGER CHECK ("unserved_quantity" > 0);
  ```
  This provides database-level foreign-key integrity for unserved line audit queries while maintaining 100% backwards compatibility with existing Phase 2E bill adjustments.
- **Decision Status:** Recorded as **PO Recommended Direction (Option B; Pending Implementation Sign-Off)**. This extension will not be implemented until explicit Product Owner authorization is granted in the Implementation Directive.

---

## 9. Architectural Summary & Verification Boundary

This architecture delivers a complete, resilient kitchen fulfillment subsystem that:
1. Reuses existing order intake and release flows with zero breaking changes.
2. Extends the global lock hierarchy to 10 ranks (Rank 0 through Rank 9: `kitchen_station_event_cursors` UUID ASC), mathematically guaranteeing zero deadlocks.
3. Implements per-station row-locked event cursors, eliminating the `BIGSERIAL` commit-inversion hazard.
4. Natively derives `orders.status = 'Completed'` based on rigorous quantity conservation, unblocking Phase 2E bill settlement.
5. Preserves integer paise arithmetic, append-only audit ledgers, and top-down lock ordering.
6. Adheres strictly to AGENTS.md §2.1: Next.js is an API client; Fastify is the authoritative backend; PostgreSQL is the sole source of truth.

