# ASSO QR ORDER — Local Development Mock API Harness

**Version:** 1.0.0  
**Authority:** Task 1.2 Specification, AGENTS.md §2.1, §4, §5, Blueprint §4  
**Audience:** Frontend Engineers, Full-Stack Engineers, QA Engineers  

---

## 1. Overview & Purpose

The **Local Development Mock API Harness** (`scripts/dev-mock-server.mjs`) provides an isolated, deterministic, in-memory mock backend that matches the Fastify customer routes (`/customer/v1/*`) and OpenAPI 3.1 specification (`docs/openapi/customer-v1.yaml`).

It allows complete independent development and end-to-end testing of the **Customer QR Ordering Journey** (QR scan -> Table context -> Menu browsing -> Cart / Order submission -> Pay-first UPI checkout -> Order status tracking) **without requiring a live hosted Supabase database or network access**.

### Strict Architectural Boundaries
- **Localhost only:** Strictly binds to `127.0.0.1:4010`.
- **Zero hosted database access:** Never connects to PostgreSQL, Supabase, or Supavisor poolers.
- **Fail-closed in production:** Explicitly checks `process.env.NODE_ENV === 'production'` and refuses to start.
- **Integer paise only:** All monetary amounts are calculated and stored in integer paise (INR × 100). Never uses JavaScript floating-point arithmetic for money.
- **DEMO payments only:** Generates simulated UPI QR strings (`upi://pay?...&mode=DEMO`). Never touches external payment gateways or real funds.

---

## 2. Quick Start Commands

### 2.1 Starting the Mock API Server

In a dedicated terminal from the monorepo root:

```bash
pnpm dev:mock-api
```

Expected output:
```text
================================================================
   ASSO QR ORDER — Local Development Mock API Server
================================================================
 Status:       Running (Isolated In-Memory Mode)
 Host:         http://127.0.0.1:4010
 Health:       http://127.0.0.1:4010/health
 Demo QR 1:    http://127.0.0.1:4010/customer/v1/qr/demo-table-04
 Demo QR 2:    http://127.0.0.1:4010/customer/v1/qr/demo-table-12
 Menu:         http://127.0.0.1:4010/customer/v1/menu
 Orders:       http://127.0.0.1:4010/mock/orders
 Reset:        POST http://127.0.0.1:4010/mock/reset
----------------------------------------------------------------
 [SAFETY] Zero Supabase connection. Zero hosted DB interaction.
 [SAFETY] All currency stored in integer paise.
================================================================
```

### 2.2 Starting Next.js Frontend Against the Mock API

In a second terminal from the monorepo root:

```bash
pnpm dev:web:mock
```

Or from within `apps/web`:
```bash
pnpm dev:mock
```

This passes `NEXT_PUBLIC_API_BASE_URL=http://localhost:4010`, `NEXT_PUBLIC_API_URL=http://localhost:4010`, and `NEXT_PUBLIC_MOCK_API=true` to Next.js.

### 2.3 Running the Automated Mock Harness Tests

```bash
pnpm test:mock-api
```

Runs 15 automated test cases covering QR bootstrap, menu retrieval, sold-out item 422 rejections, quantity validations, pay-first payment hold, simulation endpoints, and integer paise assertions.

---

## 3. Demonstration Fixtures

### 3.1 Business & Outlets

| Entity | ID | Name | Notes |
| :--- | :--- | :--- | :--- |
| **Business** | `11111111-1111-1111-1111-111111111111` | The Spice Pavilion | Demo fine-dining brand |
| **Outlet 1** | `22222222-2222-2222-2222-222222222221` | The Spice Pavilion — Koramangala Flagship | Dine-In + Takeaway |
| **Outlet 2** | `22222222-2222-2222-2222-222222222222` | The Spice Pavilion — Indiranagar Express | Takeaway & Delivery |

### 3.2 Demonstration QR Tokens

| Token String | Context | Type | Resolution Status |
| :--- | :--- | :--- | :--- |
| `demo-table-04` | Table 4 (Koramangala) | `DineIn` | **Active (200 OK)** |
| `demo-table-12` | Table 12 (Koramangala) | `DineIn` | **Active (200 OK)** |
| `demo-counter-01` | Takeaway Counter 1 | `Counter` | **Active (200 OK)** |
| `revoked-table-09` | Table 9 (Revoked table) | `DineIn` | **Rejected (404 Not Found / Revoked)** |
| `unknown-token-xyz` | Any non-existent token | — | **Rejected (404 Not Found)** |

### 3.3 Menu Fixtures (5 Categories, Veg & Non-Veg, Availability Tiers)

All prices are in **integer paise**:

1. **Starters & Appetizers** (`cat-starters`):
   - `item-paneer-tikka` — Paneer Tikka (Veg): **28,000 paise** (₹280.00) [Available]
   - `item-murgh-malai` — Murgh Malai Tikka (Non-Veg): **34,000 paise** (₹340.00) [Available]
   - `item-hara-bhara` — Hara Bhara Kebab (Veg): **22,000 paise** (₹220.00) [Available]
   - `item-tandoori-pomfret` — Tandoori Pomfret (Non-Veg): **55,000 paise** (₹550.00) [**Unavailable / Sold Out** — tests 422 error]
2. **Curries & Main Course** (`cat-mains`):
   - `item-paneer-butter-masala` — Paneer Butter Masala (Veg): **32,000 paise** (₹320.00) [Available]
   - `item-butter-chicken` — Classic Butter Chicken (Non-Veg): **38,000 paise** (₹380.00) [Available]
   - `item-dal-makhani` — Dal Makhani (Veg): **26,000 paise** (₹260.00) [Available]
   - `item-mutton-rogan-josh` — Kashmiri Mutton Rogan Josh (Non-Veg): **44,000 paise** (₹440.00) [Available]
3. **Biryanis & Fresh Breads** (`cat-rice`):
   - `item-dum-gosht-biryani` — Dum Gosht Biryani (Non-Veg): **42,000 paise** (₹420.00) [Available]
   - `item-subz-dum-biryani` — Subz Dum Biryani (Veg): **30,000 paise** (₹300.00) [Available]
   - `item-butter-naan` — Butter Naan (Veg): **6,000 paise** (₹60.00) [Available]
   - `item-garlic-roti` — Garlic Tandoori Roti (Veg): **4,500 paise** (₹45.00) [Available]
4. **Beverages & Refreshers** (`cat-beverages`):
   - `item-masala-chai` — Cutting Masala Chai (Veg): **4,000 paise** (₹40.00) [Available]
   - `item-mango-lassi` — Alphonso Mango Lassi (Veg): **9,000 paise** (₹90.00) [Available]
   - `item-fresh-lime-soda` — Fresh Lime Soda (Veg): **7,000 paise** (₹70.00) [Available]
5. **Artisan Desserts** (`cat-desserts`):
   - `item-gulab-jamun` — Warm Gulab Jamun (Veg): **12,000 paise** (₹120.00) [Available]
   - `item-kesar-rasmalai` — Kesar Rasmalai (Veg): **15,000 paise** (₹150.00) [Available]

---

## 4. Implemented Customer API Endpoints

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/health` | `GET` | Health check returning in-memory statistics |
| `/customer/v1/qr/:token` | `GET` | Resolves QR token to context, issues guest session token |
| `/customer/v1/menu` | `GET` | Retrieves published categories and items with availability |
| `/customer/v1/orders` | `POST` | Places standard dine-in order (`AwaitingStaffAcceptance`) |
| `/customer/v1/orders/pay-first` | `POST` | Places pay-first order (`AwaitingPayment`) |
| `/customer/v1/orders/:id/payment-intent` | `POST` | Starts Q-020 3-minute payment hold, generates UPI QR |
| `/customer/v1/orders/:id/processing-heartbeat` | `POST` | Grants single 3-minute hold extension |
| `/customer/v1/orders/:id/hold-status` | `GET` | Queries authoritative remaining hold seconds & payment state |
| `/customer/v1/orders/:id` | `GET` | Queries order details by tracking token |
| `/customer/v1/payments/callback` | `POST` | Payment webhook callback (captured amount) |

---

## 5. Developer Simulation & Testing Endpoints

The mock server includes dedicated endpoints enabling developers to trigger state transitions from curl, Postman, or frontend test buttons:

### 5.1 Simulate Payment Success
Transitions order from `AwaitingPayment` to `Released`, sets remaining balance to 0, and allocates a sequential daily order number (`#001`, `#002`, ...):

```bash
curl -X POST http://127.0.0.1:4010/mock/orders/<ORDER_ID>/simulate-payment \
  -H "Content-Type: application/json" \
  -d '{"outcome": "success"}'
```

### 5.2 Simulate Partial Payment
Simulates customer paying less than total amount (e.g. ₹200 out of ₹420). Sets `needs_manager_resolution = true` without releasing the order (DEC-063 invariant):

```bash
curl -X POST http://127.0.0.1:4010/mock/orders/<ORDER_ID>/simulate-payment \
  -H "Content-Type: application/json" \
  -d '{"outcome": "partial", "amount_paise": 20000}'
```

### 5.3 Simulate Payment Failure or Expiry
```bash
# Cancelled:
curl -X POST http://127.0.0.1:4010/mock/orders/<ORDER_ID>/simulate-payment \
  -H "Content-Type: application/json" \
  -d '{"outcome": "failure"}'

# Expired:
curl -X POST http://127.0.0.1:4010/mock/orders/<ORDER_ID>/simulate-payment \
  -H "Content-Type: application/json" \
  -d '{"outcome": "expire"}'
```

### 5.4 Simulate Operational Status Transitions
Progresses order through the kitchen and service pipeline:

```bash
curl -X POST http://127.0.0.1:4010/mock/orders/<ORDER_ID>/simulate-status \
  -H "Content-Type: application/json" \
  -d '{"status": "Preparing"}' # or "Ready", "Completed"
```

### 5.5 Inspect All Orders in Memory
```bash
curl http://127.0.0.1:4010/mock/orders
```

### 5.6 Reset Store to Initial Fixtures
```bash
curl -X POST http://127.0.0.1:4010/mock/reset
```

---

## 6. How to Switch Between Mock and Real Backend

- **Mock Mode:** Run `pnpm dev:web:mock` (points to `http://localhost:4010`).
- **Real Backend Mode:** Run `pnpm dev` or `pnpm --filter web dev` (reads default `apps/web/.env.local` pointing to `http://localhost:3001`).
- No source code edits are required to switch environments.

