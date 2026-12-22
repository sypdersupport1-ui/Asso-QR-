-- Migration 0029: Finance RBAC Permissions Separation & Canonical Role-Permission Backfill
-- Authority: Product Owner Approval P0-06 (Finance RBAC Security Remediation)
-- Preflight: PostgreSQL 15+ / PGlite. Local artifact only — do NOT execute on persistent/hosted DB without separate approval.
-- Note: Migration 0028 is reserved for staff session cookie bridge; 0029 is reserved for finance RBAC seeds.
--       Future SP-21 modifier migration must use 0030+.

-- 1. Seed narrowly scoped finance permissions (idempotent)
-- - pos.cash_drawer.payout: separates Supervisor+ cash payouts from Cashier normal movements (drops/additions).
-- - pos.notifications.acknowledge: separates BusinessOwner-only alert acknowledgment from Manager alert view/retry.
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('pos.cash_drawer.payout', 'Record Cash Payout', 'pos', 'Record outgoing cash payouts from an open cash drawer shift (Supervisor and above)'),
  ('pos.notifications.acknowledge', 'Acknowledge Financial Alerts', 'reports', 'Acknowledge durable Business Owner financial escalation alerts (Business Owner only)')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint

-- Clarify pos.notifications.manage scope (view and retry only; acknowledgment requires pos.notifications.acknowledge)
UPDATE "permissions"
SET "description" = 'View and retry durable financial escalation alerts (acknowledgment requires pos.notifications.acknowledge)'
WHERE "id" = 'pos.notifications.manage';
--> statement-breakpoint

-- 2. Ensure canonical system role templates exist for every existing tenant
-- Does NOT modify or overwrite any custom role templates.
INSERT INTO "role_templates" ("tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled")
SELECT t."id", r."role_name", r."description", 'system', true, true
FROM "tenants" t
CROSS JOIN (
  VALUES
    ('Cashier', 'Front-line POS cashier with own-shift cash drawer operations'),
    ('ShiftSupervisor', 'Shift supervisor with cash payout and business-day close authority'),
    ('RestaurantManager', 'Restaurant manager with financial reports, escalations, and alert retry authority'),
    ('BusinessOwner', 'Business owner with full tenant finance oversight and alert acknowledgment authority')
) AS r("role_name", "description")
ON CONFLICT ("tenant_id", "role_name") DO NOTHING;
--> statement-breakpoint

-- 3. Idempotent backfill of approved P0-06 finance permissions onto canonical system role templates ONLY
-- Custom role templates (role_type <> 'system') and KitchenStaff/Waiter are NEVER modified.
INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id")
SELECT rt."tenant_id", rt."id", m."permission_id"
FROM "role_templates" rt
JOIN (
  VALUES
    -- Cashier: open, normal cash moves (drops/additions), close own drawer ONLY
    ('Cashier', 'pos.cash_drawer.open'),
    ('Cashier', 'pos.cash_drawer.move'),
    ('Cashier', 'pos.cash_drawer.close'),

    -- ShiftSupervisor: Cashier ops + cash payouts + business-day close
    ('ShiftSupervisor', 'pos.cash_drawer.open'),
    ('ShiftSupervisor', 'pos.cash_drawer.move'),
    ('ShiftSupervisor', 'pos.cash_drawer.payout'),
    ('ShiftSupervisor', 'pos.cash_drawer.close'),
    ('ShiftSupervisor', 'pos.day_close.execute'),

    -- RestaurantManager: Supervisor ops + reports + escalation review/approve + alert view/retry (NO acknowledge)
    ('RestaurantManager', 'pos.cash_drawer.open'),
    ('RestaurantManager', 'pos.cash_drawer.move'),
    ('RestaurantManager', 'pos.cash_drawer.payout'),
    ('RestaurantManager', 'pos.cash_drawer.close'),
    ('RestaurantManager', 'pos.cash_drawer.escalation_review'),
    ('RestaurantManager', 'pos.cash_drawer.escalation_approve'),
    ('RestaurantManager', 'pos.day_close.execute'),
    ('RestaurantManager', 'pos.day_close.escalation_approve'),
    ('RestaurantManager', 'pos.reports.view'),
    ('RestaurantManager', 'pos.notifications.manage'),

    -- BusinessOwner: all Manager ops + BusinessOwner-only alert acknowledgment
    ('BusinessOwner', 'pos.cash_drawer.open'),
    ('BusinessOwner', 'pos.cash_drawer.move'),
    ('BusinessOwner', 'pos.cash_drawer.payout'),
    ('BusinessOwner', 'pos.cash_drawer.close'),
    ('BusinessOwner', 'pos.cash_drawer.escalation_review'),
    ('BusinessOwner', 'pos.cash_drawer.escalation_approve'),
    ('BusinessOwner', 'pos.day_close.execute'),
    ('BusinessOwner', 'pos.day_close.escalation_approve'),
    ('BusinessOwner', 'pos.reports.view'),
    ('BusinessOwner', 'pos.notifications.manage'),
    ('BusinessOwner', 'pos.notifications.acknowledge')
) AS m("role_name", "permission_id")
  ON rt."role_name" = m."role_name"
WHERE rt."role_type" = 'system'
  AND rt."is_system_template" = true
  AND EXISTS (SELECT 1 FROM "permissions" p WHERE p."id" = m."permission_id")
ON CONFLICT ("tenant_id", "role_template_id", "permission_id") DO NOTHING;
