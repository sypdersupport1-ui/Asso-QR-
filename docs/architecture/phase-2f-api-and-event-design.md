# Phase 2F — Kitchen Display System (KDS): API & Event Specification

**Document ID:** `PHASE-2F-API-EVENT-SPEC`  
**Directive Authority:** `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01` (Baseline: `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — API & EVENT SPECIFICATION (Implementation Gated)**  

---

## 1. API Architecture & Protocol Strategy

The Phase 2F Kitchen Display System uses a dual-channel architecture:
1. **Authenticated REST API (HTTP/JSON):** Used for all state transitions, ticket bumps, cancellations, routing configurations, and device pairings. Every mutating endpoint requires authentication, tenant/outlet scope validation, and idempotency key support.
2. **Authenticated Fetch-Based Server-Sent Events (SSE Stream):** Provides one-way real-time push from Fastify to active KDS tablets (`GET /staff/v1/kitchen/events`).
   - **Rejection of Browser `EventSource`:** Native browser `EventSource` cannot transmit custom HTTP request headers (`Authorization: Bearer <jwt>`, `X-KDS-Device-Token: <token>`). Passing credentials via URL query parameters is strictly forbidden by project security rules (prevents token leakage in server access logs, browser history, reverse-proxy logs, and monitoring telemetry).
   - **Streaming Implementation:** Fastify SSE is consumed in the web application using `fetch()` with a `ReadableStreamDefaultReader` on `response.body`. This guarantees strict HTTP header authentication and immediate reactive push.
   - **Critical Flaw of `BIGSERIAL` Sequences:** PostgreSQL sequence allocation (`nextval()`) is non-transactional and does not match transaction commit ordering. A transaction allocating sequence 100 might commit after a transaction allocating 101. A client reconnecting with `since_sequence=101` would permanently skip event 100.
   - **Per-Station Transactional Event Cursor:** Each station maintains an authoritative sequence counter in `kitchen_station_event_cursors`. Advancement occurs under an exclusive row lock (`FOR UPDATE` at Rank 9) in the exact same transaction that inserts the event into `kitchen_ticket_events`. This guarantees that sequence numbers per station are strictly contiguous, gapless, and commit-ordered.
   - **Polling Fallback:** If the streaming connection disconnects, drops, or encounters network stalls, the client automatically falls back to periodic catch-up polling (`GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:sequence`) every 5 seconds until the stream reconnects, using the exact same cursor semantics.

---

## 2. Fastify REST Endpoints Overview

| Method | Path | Required Permission | Description |
| :--- | :--- | :--- | :--- |
| **POST** | `/staff/v1/kitchen/auth/operator-pin` | Public (Paired Device) | Authenticate staff operator via numeric PIN on a paired KDS tablet. |
| **POST** | `/staff/v1/kitchen/auth/operator-pin/reset` | `staff.manage` | Manager resets a staff operator's PIN and unlocks lockout status. |
| **GET** | `/staff/v1/kitchen/stations` | `kds.station.view` | List all configured kitchen stations for an outlet. |
| **POST** | `/staff/v1/kitchen/stations` | `menu.manage` | Create a new kitchen preparation or expediter station. |
| **PUT** | `/staff/v1/kitchen/stations/:id` | `menu.manage` | Update kitchen station details (name, active toggle, display order). |
| **GET** | `/staff/v1/kitchen/routes` | `menu.manage` | Get current item and category station routing table. |
| **PUT** | `/staff/v1/kitchen/routes/items/:itemId` | `menu.manage` | Assign or update station routing for a specific menu item. |
| **PUT** | `/staff/v1/kitchen/routes/categories/:catId` | `menu.manage` | Assign or update station routing for an entire category. |
| **GET** | `/staff/v1/kitchen/stations/:stationId/tickets` | `kds.station.view` | Retrieve active tickets for a station with `since_sequence` catch-up. |
| **POST** | `/staff/v1/kitchen/tickets/:id/bump` | `kds.station.bump` | Progress ticket state (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready`). |
| **POST** | `/staff/v1/kitchen/tickets/:id/handover` | `kds.handover.execute` | Mark ticket `HandedOver` (cook or runner depending on mode). |
| **POST** | `/staff/v1/kitchen/tickets/:id/recall` | `kds.ticket.recall` | Revert ticket from `Ready` back to `Preparing` for rework. |
| **POST** | `/staff/v1/kitchen/tickets/:id/rush` | `orders.accept` | Toggle rush priority flag (`is_rush = true`) on an active ticket. |
| **GET** | `/staff/v1/kitchen/expediter/orders` | `kds.station.view` | Consolidated multi-station order view for pass/expediter screen. |
| **POST** | `/staff/v1/kitchen/expediter/orders/:id/handover-all` | `kds.handover.execute` | Atomically hand over all ready station tickets for an order. |
| **POST** | `/staff/v1/kitchen/tickets/:id/cancel` | `orders.cancel` | Quantity-level kitchen cancellation with mandatory waste logging (SP-20.3). |
| **GET** | `/staff/v1/kitchen/reports/waste` | `pos.reports.view` | Operational kitchen shrinkage and waste audit log. |
| **POST** | `/staff/v1/kitchen/devices/pair` | `restaurant.manage` | Enroll a new physical KDS tablet and generate device token. |
| **POST** | `/staff/v1/kitchen/devices/:id/revoke` | `restaurant.manage` | Immediately revoke a paired KDS tablet device token. |
| **GET** | `/staff/v1/kitchen/events` | `kds.station.view` | Authenticated fetch-based SSE stream for station event notifications. |

---

## 3. Detailed Endpoint Specifications

### 3.1 Operator PIN Touch Authentication
`POST /staff/v1/kitchen/auth/operator-pin`

Allows a line cook or expediter to authenticate on a shared KDS tablet using a fast 4–6 digit numeric PIN.

#### Headers:
- `X-KDS-Device-Token`: `kds_dev_9a8b7c...` (required; validates device enrollment)

#### Request Body:
```json
{
  "outletId": "3b29c9b1-5e8a-4467-b50a-313d428fa6d0",
  "staffUserId": "5e1f7a2b-8c9d-4e1a-9f2b-7a8b9c0d1e2f",
  "pin": "4826"
}
```

#### Response (200 OK):
```json
{
  "authenticated": true,
  "operatorToken": "eyJhbGciOi...",
  "staffUser": {
    "id": "5e1f7a2b-8c9d-4e1a-9f2b-7a8b9c0d1e2f",
    "displayName": "Chef Marco",
    "role": "Kitchen",
    "permissions": ["kds.station.view", "kds.station.bump", "kds.waste.record"]
  },
  "expiresInSeconds": 28800
}
```

#### Error Responses:
- `401 Unauthorized` (`invalid_operator_pin`): Incorrect PIN. Returns remaining attempts before lockout.
- `429 Too Many Requests` (`operator_locked_out`): 5 consecutive failed attempts. Returns `lockedUntil` timestamp (15-minute cooldown).

---

### 3.2 Station Ticket Retrieval
`GET /staff/v1/kitchen/stations/:stationId/tickets`

#### Headers:
- `X-KDS-Device-Token`: `kds_dev_...`
- `Authorization`: `Bearer <staff_jwt>` (or operator JWT)

#### Query Parameters:
- `outlet_id` (UUID, required): The target outlet.
- `status` (string, optional): Filter by status (`New`, `Preparing`, `Ready`). Defaults to active non-terminal tickets (`New,Preparing,Ready`).
- `since_sequence` (BIGINT, optional): Monotonic commit-ordered sequence cursor backed by `kitchen_station_event_cursors` and `kitchen_ticket_events.station_sequence`. Returns only tickets whose latest state change at this station exceeds this sequence number.
- `since_cursor` (ISO 8601 string, optional): Timestamp-based incremental catch-up cursor for backwards compatibility.

#### Response (200 OK):
```json
{
  "stationId": "8a32b6e1-95cd-449e-b2d2-8b4d81234567",
  "stationName": "Main Grill & Fryer",
  "serverTime": "2026-11-10T14:35:10.450Z",
  "highestStationSequence": 10842,
  "tickets": [
    {
      "id": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
      "orderId": "4b9210aa-789a-4c22-b5e1-889812345678",
      "dailyOrderNumber": 42,
      "orderType": "DineIn",
      "tableName": "Table 4",
      "status": "Preparing",
      "isRush": false,
      "prepStartedAt": "2026-11-10T14:32:00.000Z",
      "elapsedSeconds": 190,
      "customerNotes": "Extra spicy please",
      "latestStationSequence": 10840,
      "items": [
        {
          "id": "e5f6a1b2-3c4d-5e6f-7a8b-9c0d1e2f3a4b",
          "orderLineId": "7c8d9e0f-1a2b-3c4d-5e6f-7a8b9c0d1e2f",
          "itemName": "Classic Smash Burger",
          "orderedQuantity": 2,
          "preparedQuantity": 0,
          "handedOverQuantity": 0,
          "cancelledQuantity": 0,
          "awaitingFulfillmentQuantity": 2,
          "notes": "No onions on one",
          "status": "Preparing"
        }
      ],
      "createdAt": "2026-11-10T14:30:15.000Z"
    }
  ]
}
```

---

### 3.3 Ticket State Progression (Bump)
`POST /staff/v1/kitchen/tickets/:id/bump`

#### Headers:
- `X-KDS-Device-Token`: `kds_dev_...`
- `Authorization`: `Bearer <operator_jwt>`
- `Idempotency-Key`: `idem_kds_bump_<uuid>` (required)

#### Request Body:
```json
{
  "outletId": "3b29c9b1-5e8a-4467-b50a-313d428fa6d0",
  "targetStatus": "Ready"
}
```

#### Response (200 OK):
```json
{
  "ticketId": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
  "orderId": "4b9210aa-789a-4c22-b5e1-889812345678",
  "previousStatus": "Preparing",
  "newStatus": "Ready",
  "readyAt": "2026-11-10T14:36:20.120Z",
  "actorStaffId": "5e1f7a2b-...",
  "orderStatus": "Released"
}
```

---

### 3.4 Ticket Handover Execution
`POST /staff/v1/kitchen/tickets/:id/handover`

#### Headers:
- `X-KDS-Device-Token`: `kds_dev_...`
- `Authorization`: `Bearer <operator_jwt>`
- `Idempotency-Key`: `idem_kds_handover_<uuid>` (required)

#### Request Body:
```json
{
  "outletId": "3b29c9b1-5e8a-4467-b50a-313d428fa6d0",
  "handoverRecipient": "SERVER"
}
```

#### Response (200 OK):
```json
{
  "ticketId": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
  "orderId": "4b9210aa-789a-4c22-b5e1-889812345678",
  "previousStatus": "Ready",
  "newStatus": "HandedOver",
  "handedOverAt": "2026-11-10T14:38:00.000Z",
  "orderDerivedStatus": "Completed",
  "isOrderFullyCompleted": true
}
```

> [!NOTE]
> When `isOrderFullyCompleted` is `true`, `orders.status` is atomically transitioned from `Released` to `Completed`, unlocking bill settlement under Option 2A ($N = T$).

---

### 3.5 Ticket Recall / Rework
`POST /staff/v1/kitchen/tickets/:id/recall`

#### Headers:
- `Authorization`: `Bearer <supervisor_jwt>`
- `Idempotency-Key`: `idem_kds_recall_<uuid>` (required)

#### Request Body:
```json
{
  "outletId": "3b29c9b1-5e8a-4467-b50a-313d428fa6d0",
  "reason": "Customer requested temperature change; burger undercooked"
}
```

#### Response (200 OK):
```json
{
  "ticketId": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
  "previousStatus": "Ready",
  "newStatus": "Preparing",
  "prepStartedAt": "2026-11-10T14:39:00.000Z",
  "recalledByStaffId": "7a8b9c0d-...",
  "notes": "Customer requested temperature change; burger undercooked"
}
```

---

### 3.6 Kitchen Cancellation & Waste Logging (SP-20.3 / Q-031)
`POST /staff/v1/kitchen/tickets/:id/cancel`

Performs an item- and quantity-level kitchen cancellation with operational waste attribution across the approved Six-Stage Waste Matrix.

#### Headers:
- `Authorization`: `Bearer <staff_jwt>` (or operator JWT)
- `X-KDS-Device-Token`: `kds_dev_...`
- `Idempotency-Key`: `idem_kds_cancel_<uuid>` (required)

#### Request Body:
```json
{
  "outletId": "3b29c9b1-5e8a-4467-b50a-313d428fa6d0",
  "orderLineId": "7c8d9e0f-1a2b-3c4d-5e6f-7a8b9c0d1e2f",
  "ticketItemId": "e5f6a1b2-3c4d-5e6f-7a8b-9c0d1e2f3a4b",
  "cancelledQuantity": 1,
  "wasteStage": "IN_PREPARATION",
  "reasonCode": "CUSTOMER_CANCELLED",
  "notes": "Table cancelled burger after wait; patty already on grill"
}
```

> **Allowed `wasteStage` values:** `NOT_STARTED` (pre-prep, zero waste), `IN_PREPARATION` (wasted in prep), `READY_UNSERVED` (wasted while ready). Cancellation of `HANDED_OVER` / served items is strictly forbidden (HTTP 409 `item_already_handed_over`).

#### Response (200 OK):
```json
{
  "ticketId": "c1f7289b-7ef6-43aa-8215-6218f4a12345",
  "status": "Preparing",
  "ticketItemId": "e5f6a1b2-3c4d-5e6f-7a8b-9c0d1e2f3a4b",
  "orderedQuantity": 2,
  "cancelledQuantity": 1,
  "remainingAwaitingQuantity": 1,
  "preparedQuantity": 0,
  "handedOverQuantity": 0,
  "wasteRecordId": "8f9e0a1b-3c4d-5e6f-7a8b-9c0d1e2f3a4b",
  "wasteStage": "IN_PREPARATION",
  "wastedQuantity": 1,
  "wasteReasonCode": "CUSTOMER_CANCELLED",
  "financialEffect": "Operational waste recorded. Open bill adjustment governed by PO Recommended Direction Option B (Explicit Staff Bill Adjustment): bills.subtotal_paise and payable total T remain unchanged until an authorized cashier/supervisor applies an approved bill adjustment before settlement."
}
```

---

## 4. Authenticated Fetch-Based Streaming (SSE) Contract

`GET /staff/v1/kitchen/events?station_id=:stationId&since_sequence=:sequence`

### Connection Protocol:
- **Client Transport:** `fetch()` with `response.body.getReader()` (Streaming ReadableStream Reader).
- **Native Browser `EventSource` Rejection:** Browser `EventSource` cannot send custom headers (`Authorization: Bearer <jwt>`, `X-KDS-Device-Token: <token>`). Query parameter tokens are strictly prohibited (prevents token leakage in logs and proxies).
- **Request Headers:**
  - `Accept: text/event-stream`
  - `Authorization: Bearer <operator_token>`
  - `X-KDS-Device-Token: <device_token>`
- **Response Headers:**
  - `Content-Type: text/event-stream; charset=utf-8`
  - `Cache-Control: no-cache, no-transform`
  - `Connection: keep-alive`
  - `X-Accel-Buffering: no`

### Resilient Recovery Semantics & Transactional Proofs:

1. **Lightweight Pings:** Fastify sends lightweight notifications instructing clients to refetch persisted state from PostgreSQL. SSE messages are **never** the source of truth.
2. **Commit-Ordered Sequence Guarantee:**
   - Ordinary sequence allocation (`BIGSERIAL` / `nextval()`) operates outside transaction isolation and must **NEVER** be represented as a guarantee of commit ordering.
   - Under the approved architecture, cursor advancement (`UPDATE kitchen_station_event_cursors SET last_sequence = last_sequence + 1 ... FOR UPDATE` at Rank 9) and event insertion (`INSERT INTO kitchen_ticket_events`) occur within the **exact same database transaction**.
   - The exclusive row lock on `kitchen_station_event_cursors` is held until transaction commit or rollback, guaranteeing strictly contiguous, gapless sequences ($1, 2, 3, \dots, N$) per station stream.
3. **Formal Concurrency & Recovery Proofs Across Six Scenarios:**
   - **Scenario 1 (Concurrent Events for One Station):** Serialized strictly on the Rank 9 station cursor row lock (`FOR UPDATE`). Whichever transaction acquires the row lock first advances `last_sequence` to $K$, inserts into `kitchen_ticket_events`, and commits. The second transaction then wakes, sees the committed sequence $K$, increments to $K+1$, inserts, and commits. Commit ordering strictly equals sequence numbering ($K, K+1$).
   - **Scenario 2 (One Order Generating Events for Multiple Stations):** Multi-station transactions (order release, whole-order cancellation) acquire station cursors at Rank 9 strictly in ascending lexicographical order: `station_id` sorted by `UUID ASC`. This mathematically prevents circular wait deadlocks across concurrent multi-station operations.
   - **Scenario 3 (Concurrent Cancellation and Handover):** Both operations acquire parent `orders` row lock at Rank 4 before touching tickets (Rank 7) or cursors (Rank 9). The winner runs to completion and commits; the loser wakes, revalidates state, and receives HTTP 409 (`ticket_already_terminal` or `item_already_handed_over`).
   - **Scenario 4 (Transaction Rollback):** If an event transaction rolls back (due to error, constraint violation, or client abort), PostgreSQL transaction rollback reverts both the sequence increment and the event insertion. The row lock on `kitchen_station_event_cursors` is released, and the sequence counter reverts to its previous committed value. No phantom sequence numbers are consumed, and no uncommitted events leak to clients.
   - **Scenario 5 (Client Reconnect and Replay):** A reconnected client provides `?since_sequence=N`. Fastify queries `kitchen_ticket_events` `WHERE station_id = :stationId AND station_sequence > N ORDER BY station_sequence ASC`. Because sequences are strictly gapless, the client receives every missed event in exact chronological order without missed orders.
   - **Scenario 6 (Five-Second Polling Fallback):** If streaming connection drops or fails, client automatically polls `GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:sequence` every 5 seconds. Polling uses the exact same cursor query and sequence semantics backed by PostgreSQL, ensuring seamless transitions between streaming and polling.
4. **Heartbeat / Keepalive:** Fastify sends a `:keepalive` comment or `KEEPALIVE_PING` event every 15 seconds to prevent intermediate proxy timeout.

### Event Payloads:

#### 1. Ticket Created (`TICKET_CREATED`)
```
event: TICKET_CREATED
data: {"sequence":10841,"stationId":"8a32b6e1-...","ticketId":"c1f7289b-...","orderId":"4b9210aa-...","dailyOrderNumber":42,"tableName":"Table 4","timestamp":"2026-11-10T14:30:15.100Z"}
```

#### 2. Ticket Mutated (`TICKET_MUTATED`)
```
event: TICKET_MUTATED
data: {"sequence":10842,"stationId":"8a32b6e1-...","ticketId":"c1f7289b-...","status":"Ready","timestamp":"2026-11-10T14:36:20.120Z"}
```

#### 3. Urgent Cancellation Alert (`URGENT_CANCEL`)
```
event: URGENT_CANCEL
data: {"sequence":10843,"stationId":"8a32b6e1-...","ticketId":"c1f7289b-...","dailyOrderNumber":42,"alertMessage":"DO NOT COOK - ITEM CANCELLED","cancelledQuantity":1,"timestamp":"2026-11-10T14:37:00.000Z"}
```

#### 4. Rush Priority Toggled (`TICKET_RUSHED`)
```
event: TICKET_RUSHED
data: {"sequence":10844,"stationId":"8a32b6e1-...","ticketId":"c1f7289b-...","isRush":true,"timestamp":"2026-11-10T14:38:10.000Z"}
```

---

## 5. Security, Concurrency & Financial Decoupling

1. **Monotonic Global Lock Ordering (Zero Deadlocks):**
   - All state transitions acquire locks strictly in increasing rank order across the canonical 10-rank hierarchy:
     `Pre-lookup (READ COMMITTED)` $\rightarrow$ `Rank 4 Order Lock (FOR UPDATE, UUID ASC)` $\rightarrow$ `Rank 7 Ticket Lock (FOR UPDATE, UUID ASC)` $\rightarrow$ `Rank 8 Ticket Item Lock (FOR UPDATE, UUID ASC)` $\rightarrow$ `Rank 9 Station Cursor Lock (FOR UPDATE, station_id UUID ASC)` $\rightarrow$ `Insert Event & Mutate`.
   - **Bills & Payments Acquired Before Orders:** Any operation requiring access to bills (Rank 3) or payments (Rank 3.5) alongside orders (Rank 4) MUST acquire the bill and payment locks **before** acquiring Rank 4 order locks.
   - **Explicit Reverse Acquisition Prohibitions (PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01):**
     * NO operation may acquire Rank 3 (`bills`) after Rank 4 (`orders`).
     * NO operation may acquire Rank 3.5 (`payments`) after Rank 4 (`orders`).
     * NO operation may acquire Rank 4 (`orders`) after Rank 7 (`kitchen_tickets`).
     * NO operation may acquire Rank 7 (`kitchen_tickets`) after Rank 8 (`kitchen_ticket_items`).
     * NO operation may acquire Rank 8 (`kitchen_ticket_items`) after Rank 9 (`kitchen_station_event_cursors`).
   - **Deterministic Multi-Row Ordering:** When locking multiple rows at any single rank (Ranks 4, 7, 8, 9), rows must always be locked in ascending primary key order: `UUID ASC`.
2. **Implicit Foreign-Key Lock Safety:**
   - In PostgreSQL, inserting a child record (`kitchen_tickets`) referencing a parent record (`orders`) causes PostgreSQL to evaluate the foreign key by acquiring a `FOR KEY SHARE` lock on the referenced `orders` row.
   - Under the approved 5-step protocol, step 2 **already acquired and holds `FOR UPDATE` on `orders` (Rank 4)** within the exact same database transaction.
   - Because `FOR KEY SHARE` is acquired on a row already locked `FOR UPDATE` by the *same transaction*, PostgreSQL immediately grants the lock without blocking. This eliminates any possibility of foreign-key lock inversion or cyclic deadlocks with concurrent billing or payment transactions.
3. **Financial Separation & Open Bill Adjustment (Q-091 Option B):**
   - Kitchen waste is strictly an operational tracking mechanism for shrinkage, staff accountability, and stock control.
   - Kitchen cancellations and waste entries **never directly modify payments, refunds, cash drawer balances, or financial accounting ledgers**, and never directly decrement `bills.subtotal_paise` or payable total $T$.
   - **Exact 6-Phase Lifecycle:**
     1. Kitchen cancellation updates `kitchen_ticket_items` ($Q_{\text{cancelled}}$ updated, $Q_{\text{awaiting}}$ decremented).
     2. If in preparation or ready, physical shrinkage logged to `kitchen_waste_records` (decoupled from customer money).
     3. Bill subtotal `bills.subtotal_paise` and payable total $T$ remain at original amount; unserved line remains itemized.
     4. Authorized Cashier or Shift Supervisor reviews unserved items and applies approved bill adjustment before settlement (`applyDiscretionaryAdjustment`). Permissions and SP-18 thresholds remain authoritative (not broadened).
     5. Bill presented with adjustment applied ($N = T$); order is `Completed` or `Cancelled`; bill settles.
     6. Post-settlement corrections use authorized refund/reversal workflows (Route 2 refunds or Route 1 reversals).
   - **Preferred Schema Extension in Migration 0024:**
     The Product Owner explicitly prefers **typed, auditable references** over free-text metadata:
     `target_order_line_id UUID NULL REFERENCES order_lines(id)` and `unserved_quantity INTEGER NULL CHECK (unserved_quantity > 0)` in `bill_adjustments`.
   - Kitchen roles (`COOK`, `EXPEDITER`) are strictly forbidden from viewing or modifying bills, payments, or financial ledgers.
4. **Two-Tier Authentication & Attributable Actions:**
   - Physical tablets pair with SHA-256 hashed `kds_device_tokens`. Line cooks authenticate via 4–6 digit PIN (`staff_operator_credentials`, Argon2id).
   - 5 failed PIN attempts enforce a mandatory 15-minute lockout.
5. **Idempotent State Transitions:**
   - Every mutating endpoint requires `Idempotency-Key`. Replaying the same key returns the cached transition response without advancing state further or creating duplicate audit logs.
6. **Anti-Tamper Audit Logging:**
   - Every call to `/bump`, `/handover`, `/recall`, and `/cancel` inserts an append-only row into `kitchen_ticket_events`. Database trigger `trg_prevent_kitchen_ticket_events_mutation` rejects `UPDATE` and `DELETE` with SQLSTATE `55000`.
7. **Cross-Tenant Isolation:**
   - All SQL queries evaluate `tenant_id` and `outlet_id` from the verified `StaffPrincipal`. Cross-tenant ticket access returns HTTP 404 `ticket_not_found`.

