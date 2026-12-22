/**
 * apps/web/src/types/api.ts
 *
 * Strongly-typed domain and presentation interfaces for ASSO QR Order Web client.
 * Enforces integer paise monetary representations and strict UI state safety.
 */

export interface TenantProfile {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  created_at?: string;
  updated_at?: string;
}

export interface Outlet {
  id: string;
  tenant_id?: string;
  name: string;
  code: string;
  is_active: boolean;
  operating_cutoff_time?: string;
  fulfillment_handover_mode?: string;
  created_at?: string;
  updated_at?: string;
}

export interface MenuCategory {
  id: string;
  tenant_id?: string;
  name: string;
  description?: string | null;
  sort_order: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface MenuItem {
  id: string;
  tenant_id?: string;
  category_id: string;
  category_name?: string;
  name: string;
  description?: string | null;
  base_price_paise: number;
  effective_price_paise?: number;
  is_veg: boolean;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface MenuPriceOverride {
  id?: string;
  menu_item_id: string;
  outlet_id: string;
  price_paise: number;
  is_available: boolean;
  created_at?: string;
}

export interface StaffUser {
  id: string;
  tenant_id?: string;
  full_name: string;
  phone_number: string;
  is_active: boolean;
  roles?: string[];
  outlets?: string[];
  created_at?: string;
}

export interface StaffRoleDefinition {
  id: string;
  code: string;
  name: string;
  description?: string;
  permissions?: string[];
}

export interface ApprovalPolicy {
  id: string;
  tenant_id?: string;
  action_code: string;
  threshold_paise: number;
  approval_timeout_minutes: number;
  requires_dual_custody: boolean;
  is_active: boolean;
  created_at?: string;
}

export interface CashDrawer {
  id: string;
  outlet_id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface CashDrawerShift {
  id: string;
  outlet_id: string;
  cash_drawer_id: string;
  cash_drawer_code?: string;
  cashier_staff_id: string;
  opened_at: string;
  closed_at?: string | null;
  opening_float_paise: number;
  counted_cash_paise?: number | null;
  expected_cash_paise?: number | null;
  variance_paise?: number | null;
  status: 'Open' | 'ClosedClean' | 'ClosedWithException' | 'CarriedForward';
  escalation_status?: 'Pending' | 'Approved' | 'Rejected' | 'None';
  closing_notes?: string | null;
}

export interface CashDrawerEscalation {
  id: string;
  shift_id: string;
  outlet_id: string;
  cash_drawer_code: string;
  cashier_staff_id: string;
  cashier_name?: string;
  supervisor_staff_id?: string;
  closed_at: string;
  opening_float_paise: number;
  counted_cash_paise: number;
  expected_cash_paise: number;
  variance_paise: number;
  status: 'Pending' | 'Approved' | 'Rejected';
  closing_notes?: string | null;
  review_notes?: string | null;
  reviewed_by_staff_id?: string | null;
  reviewed_at?: string | null;
}

export interface DailyPosTenderSummary {
  business_date: string;
  total_fresh_intake_paise: number;
  total_external_receipt_allocated_paise: number;
  totalFreshIntakePaise?: number;
  totalExternalReceiptAllocatedPaise?: number;
  by_method: {
    Cash: { gross_intake_paise: number; voids_paise: number; net_intake_paise: number };
    Card: { gross_intake_paise: number; voids_paise: number; net_intake_paise: number };
    UPI: { gross_intake_paise: number; voids_paise: number; net_intake_paise: number };
    ExternalReceipt: { gross_intake_paise: number; voids_paise: number; net_intake_paise: number };
  };
  cash_drawer_summary: {
    shifts_count: number;
    total_opening_float_paise: number;
    total_counted_cash_paise: number;
    total_expected_cash_paise: number;
    total_cash_variance_paise: number;
    shiftsCount?: number;
    totalCashVariancePaise?: number;
  };
  cashDrawerSummary?: {
    shiftsCount?: number;
    totalCashVariancePaise?: number;
  };
}

export interface VoidAndWriteOffRecord {
  id: string;
  timestamp: string;
  record_type: 'Void' | 'WriteOff';
  bill_id: string;
  order_id?: string;
  amount_paise: number;
  reason: string;
  staff_id: string;
  staff_name?: string;
}

export interface UnallocatedReceiptAgingBucket {
  bucket: string;
  count: number;
  total_amount_paise: number;
  receipts: {
    id: string;
    receipt_reference: string;
    amount_paise: number;
    created_at: string;
    age_days: number;
  }[];
}

export interface BusinessDayCloseSnapshot {
  id: string;
  business_date: string;
  closed_at: string;
  closed_by_staff_id: string;
  total_gross_paise: number;
  total_net_paise: number;
  carried_forward_sessions_count: number;
  carried_forward_bills_count: number;
}

export interface FinancialEscalationNotification {
  id: string;
  shift_id: string;
  outlet_id: string;
  created_at: string;
  alert_level: 'HighVariance' | 'ThresholdExceeded';
  variance_paise: number;
  delivery_status: 'Pending' | 'Delivered' | 'Failed';
  acknowledgment_status: 'Unacknowledged' | 'Acknowledged';
  acknowledged_by_staff_id?: string | null;
  acknowledged_at?: string | null;
}

export interface KitchenStation {
  id: string;
  outlet_id: string;
  station_code: string;
  station_name: string;
  station_type: 'PREPARATION' | 'EXPEDITER';
  is_active: boolean;
}

export interface KitchenTicketItem {
  id: string;
  order_line_id: string;
  menu_item_name: string;
  quantity: number;
  notes?: string | null;
  status: 'PENDING' | 'IN_PREP' | 'READY' | 'BUMPED' | 'WASTED' | 'CANCELLED';
}

export interface KitchenTicket {
  id: string;
  outlet_id: string;
  order_id: string;
  daily_order_number: string;
  station_id: string;
  status: 'RECEIVED' | 'IN_PREP' | 'READY' | 'BUMPED' | 'CANCELLED';
  is_rush: boolean;
  received_at: string;
  bumped_at?: string | null;
  items: KitchenTicketItem[];
}

export interface KdsDeviceToken {
  id: string;
  outlet_id: string;
  device_name: string;
  paired_station_id?: string | null;
  token_preview: string;
  is_active: boolean;
  created_at: string;
}
