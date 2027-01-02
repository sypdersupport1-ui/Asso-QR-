/**
 * packages/api-client/src/index.ts
 *
 * Fastify API Client Bridge
 * Authority: Blueprint v0.2 §4, AGENTS.md §2.1, PO-DIR-2E.4B-IMPLEMENTATION §8
 *
 * All frontend components (Next.js web client) must interact with backend domain
 * operations exclusively through this HTTP client bridge. No direct database access
 * or domain state mutation is permitted in Next.js.
 */

export interface OrderItemModifierOptionSelection {
  option_id: string;
  quantity?: number;
}

export interface OrderItemModifierGroupSelection {
  modifier_group_id: string;
  options: OrderItemModifierOptionSelection[];
}

export interface OrderLineModifierSnapshot {
  modifier_group_id: string;
  modifier_option_id: string;
  group_name_snapshot: string;
  option_name_snapshot: string;
  price_paise_snapshot: number;
  selected_quantity: number;
  line_total_paise_snapshot: number;
  group_display_order: number;
  option_display_order: number;
}

export interface PayFirstOrderItem {
  item_id: string;
  quantity: number;
  notes?: string | null;
  modifiers?: OrderItemModifierGroupSelection[] | null;
}

export interface SubmitPayFirstOrderPayload {
  tenant_id: string;
  outlet_id: string;
  context_id: string;
  guest_session_id?: string | null;
  customer_notes?: string | null;
  items: PayFirstOrderItem[];
}

export interface PayFirstOrderResponse {
  id: string;
  tenant_id: string;
  outlet_id: string;
  context_id: string;
  status: 'AwaitingPayment' | 'Released' | 'Cancelled' | 'Expired';
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  currency: string;
  expires_at: string;
  hold_until: string | null;
  needs_manager_resolution: boolean;
  screen_id?: string | null;
  screen_label?: string | null;
  seat_number?: string | null;
  fulfillment_mode?: string | null;
  kitchen_handover_completed?: boolean;
  delivered_at?: string | null;
  tracking_token: string;
  created_at: string;
}

export interface CreatePaymentIntentPayload {
  tenant_id: string;
  outlet_id: string;
  payment_method?: 'UPI' | 'Card';
  provider?: string;
}

export interface PaymentIntentResponse {
  payment_intent_id: string;
  order_id: string;
  provider: string;
  provider_intent_id: string;
  payment_method: 'UPI' | 'Card';
  amount_paise: number;
  amount_received_paise: number;
  status: string;
  qr_data: string;
  expires_at: string;
  hold_until: string;
  hold_extension_count: number;
  remaining_seconds: number;
  created_at: string;
}

export interface HoldStatusResponse {
  order_id: string;
  status: 'AwaitingPayment' | 'Released' | 'Cancelled' | 'Expired' | string;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  total_received_paise: number;
  remaining_balance_paise: number;
  expires_at: string;
  hold_until: string | null;
  hold_extension_count: number;
  needs_manager_resolution: boolean;
  db_now: string;
  remaining_seconds: number;
  is_hold_active: boolean;
  is_expired: boolean;
}

export interface ManagerResolutionOrderSummary {
  id: string;
  tenant_id: string;
  outlet_id: string;
  service_context_id: string;
  total_paise: number;
  created_at: string;
  expires_at: string;
  needs_manager_resolution: boolean;
}

export interface ManagerResolutionOrderDetail {
  order: {
    id: string;
    tenant_id: string;
    outlet_id: string;
    service_context_id: string;
    total_paise: number;
    status: string;
    needs_manager_resolution: boolean;
  };
  captures: Array<{
    id: string;
    provider: string;
    amount_paise: number;
    status: string;
    captured_at: string;
  }>;
  total_captured_paise: number;
  remaining_balance_paise: number;
}

export interface QrContextResponse {
  business: {
    id: string;
    name: string;
  };
  outlet: {
    id: string;
    name: string;
    currency: string;
    tax_enabled: boolean;
  };
  service_context: {
    id: string;
    label: string;
    type: 'DineIn' | 'Counter' | 'Takeaway';
  };
  active_session: {
    id: string;
    contextId: string;
    status: string;
  } | null;
}

export interface PublishedMenuItemModifier {
  id: string;
  name: string;
  price_paise: number;
}

export interface PublishedModifierOption {
  id: string;
  name: string;
  description: string | null;
  price_paise: number;
  max_quantity_per_item: number;
  display_order: number;
}

export interface PublishedModifierGroup {
  id: string;
  name: string;
  description: string | null;
  selection_mode: 'SINGLE' | 'MULTIPLE';
  min_selections: number;
  max_selections: number;
  is_required: boolean;
  display_order: number;
  options: PublishedModifierOption[];
}

export interface PublishedMenuItem {
  id: string;
  name: string;
  description: string | null;
  base_price_paise: number;
  is_available: boolean;
  is_veg?: boolean;
  modifiers?: PublishedMenuItemModifier[];
  modifier_groups?: PublishedModifierGroup[];
}

export interface ModifierOptionAdmin {
  id: string;
  tenant_id: string;
  modifier_group_id: string;
  name: string;
  description: string | null;
  price_paise: number;
  max_quantity_per_item: number;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ModifierGroupAdmin {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  selection_mode: 'SINGLE' | 'MULTIPLE';
  min_selections: number;
  max_selections: number;
  is_required: boolean;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  options?: ModifierOptionAdmin[];
}

export interface MenuItemModifierGroupAssignment {
  menu_item_id: string;
  modifier_group_id: string;
  display_order: number;
  group_name: string;
  selection_mode: 'SINGLE' | 'MULTIPLE';
  min_selections: number;
  max_selections: number;
  is_required: boolean;
  is_active: boolean;
  created_at: string;
}

export interface PublishedMenuCategory {
  id: string;
  name: string;
  display_order: number;
  items: PublishedMenuItem[];
}

export interface PublishedMenuResponse {
  outlet_id: string;
  currency: string;
  tax_enabled: boolean;
  session_context?: {
    tenant_id: string;
    tenant_name: string | null;
    outlet_id: string;
    outlet_name: string | null;
    service_context_id: string;
    context_label: string;
    context_type: string;
    screen_id: string | null;
    screen_label: string | null;
    seat_number: string | null;
    fulfillment_mode: string | null;
  };
  categories: PublishedMenuCategory[];
}

export interface SubmitCustomerOrderItem {
  item_id: string;
  quantity: number;
  notes?: string | null;
  modifiers?: OrderItemModifierGroupSelection[] | null;
}

export interface SubmitCustomerOrderPayload {
  customer_notes?: string | null;
  items: SubmitCustomerOrderItem[];
}

export interface UniversalCinemaScreen {
  id: string;
  screen_code: string;
  screen_label: string;
}

export interface UniversalCinemaOutlet {
  tenant_id: string;
  tenant_name: string;
  outlet_id: string;
  outlet_name: string;
  currency: string;
  screens: UniversalCinemaScreen[];
}

export interface CreateUniversalCinemaSessionPayload {
  tenant_id: string;
  outlet_id: string;
  screen_id: string;
  seat_number: string;
}

export interface UniversalCinemaSessionResponse {
  business: { id: string; name: string };
  outlet: { id: string; name: string; currency: string };
  service_context: {
    id: string;
    type: string;
    uses_table_session: boolean;
    context_generation: number;
  };
  destination: {
    screen_id: string;
    screen_code: string;
    screen_label: string;
    seat_number: string;
    fulfillment_mode: string;
  };
  session_reused: boolean;
}

export interface UniversalRecoveredSessionResponse {
  business: { id: string; name: string };
  outlet: { id: string; name: string; currency: string; tax_enabled?: boolean };
  service_context: {
    id: string;
    label: string;
    type: string;
    uses_table_session: boolean;
    context_generation: number;
  };
  destination: {
    screen_id: string;
    screen_label: string | null;
    seat_number: string | null;
    fulfillment_mode: string;
  } | null;
}

export interface CinemaScreenAdminItem {
  id: string;
  tenantId: string;
  outletId: string;
  screenCode: string;
  screenLabel: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerOrderResponse {
  id: string;
  tenant_id?: string;
  outlet_id?: string;
  status: string;
  daily_order_number: string | null;
  bill_id: string | null;
  session_id: string | null;
  subtotal_paise: number;
  tax_paise: number;
  tax_breakdown: {
    cgst_paise: number;
    sgst_paise: number;
  };
  total_paise: number;
  currency: string;
  customer_notes: string | null;
  screen_id?: string | null;
  screen_label?: string | null;
  seat_number?: string | null;
  fulfillment_mode?: string | null;
  kitchen_handover_completed?: boolean;
  delivered_at?: string | null;
  tracking_token?: string;
  items: Array<{
    item_id: string;
    item_name: string;
    base_price_paise: number;
    quantity: number;
    line_subtotal_paise: number;
    tax_paise: number;
    notes?: string | null;
  }>;
  created_at: string;
}

export interface StaffOrderLineItem {
  itemId: string;
  itemName: string;
  basePricePaise: number;
  quantity: number;
  lineSubtotalPaise: number;
  taxPaise: number;
  notes?: string | null;
  modifiersSnapshot?: Array<{ name: string }> | null;
}

export interface StaffOrderServiceContext {
  id: string;
  label: string;
  type: 'DineIn' | 'Counter' | 'Takeaway';
}

export interface StaffOrderResponse {
  id: string;
  outletId: string;
  status: 'AwaitingStaffAcceptance' | 'AwaitingPayment' | 'Released' | 'Preparing' | 'Ready' | 'Completed' | 'Rejected' | 'Expired' | 'Cancelled';
  orderType?: 'StandardDineIn' | 'PayFirst' | string | null;
  paymentStatus?: 'Paid' | 'Paid in Full' | 'Pending Payment' | 'Partially Paid' | string | null;
  totalReceivedPaise?: number | null;
  remainingBalancePaise?: number | null;
  dailyOrderNumber?: string | null;
  serviceContext: StaffOrderServiceContext;
  screenId?: string | null;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  kitchenHandoverCompleted?: boolean;
  deliveredAt?: string | null;
  deliveredByStaffId?: string | null;
  deliveredByStaffName?: string | null;
  assignedDeliveryStaffId?: string | null;
  assignedDeliveryStaffName?: string | null;
  deliveryAssignmentAcceptedAt?: string | null;
  billId?: string | null;
  sessionId?: string | null;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  currency: string;
  customerNotes?: string | null;
  items: StaffOrderLineItem[];
  createdAt: string;
  releasedAt?: string | null;
}

export interface StaffAcceptOrderResult {
  order: StaffOrderResponse;
  session: {
    id: string;
    contextId: string;
    status: 'Open' | 'Closed';
  } | null;
  bill: {
    id: string;
    subtotalPaise: number;
    taxPaise: number;
    totalPaise: number;
    currency: string;
  };
}

export interface ServiceContextItem {
  id: string;
  tenant_id: string;
  tenantId?: string;
  outlet_id: string;
  outletId?: string;
  label: string;
  context_type: 'DineIn' | 'Counter' | 'Takeaway';
  contextType?: 'DineIn' | 'Counter' | 'Takeaway';
  uses_table_session: boolean;
  usesTableSession?: boolean;
  context_generation: number;
  contextGeneration?: number;
  is_active: boolean;
  isActive?: boolean;
  has_active_qr?: boolean;
  hasActiveQr?: boolean;
  qr_status?: 'Active' | 'Revoked' | 'None';
  qrStatus?: 'Active' | 'Revoked' | 'None';
  /**
   * Plaintext QR tokens are withheld from ordinary context listing and detail responses under ADM-003 and KG-03 Option C. Use getAdminServiceContextQr or getAdminServiceContextsBulkQr.
   */
  qr_token?: string | null;
  /**
   * Plaintext QR tokens are withheld from ordinary context listing and detail responses under ADM-003 and KG-03 Option C. Use getAdminServiceContextQr or getAdminServiceContextsBulkQr.
   */
  qrToken?: string | null;
  /**
   * QR URLs containing tokens are withheld from ordinary context listing and detail responses under ADM-003 and KG-03 Option C. Use getAdminServiceContextQr or getAdminServiceContextsBulkQr.
   */
  qr_url?: string | null;
  /**
   * QR URLs containing tokens are withheld from ordinary context listing and detail responses under ADM-003 and KG-03 Option C. Use getAdminServiceContextQr or getAdminServiceContextsBulkQr.
   */
  qrUrl?: string | null;
  created_at?: string;
  createdAt?: string;
}

export interface CreateServiceContextPayload {
  outlet_id?: string;
  outletId?: string;
  label: string;
  context_type?: 'DineIn' | 'Counter' | 'Takeaway';
  contextType?: 'DineIn' | 'Counter' | 'Takeaway';
  uses_table_session?: boolean;
  usesTableSession?: boolean;
}

export interface UpdateServiceContextPayload {
  label?: string;
  context_type?: 'DineIn' | 'Counter' | 'Takeaway';
  contextType?: 'DineIn' | 'Counter' | 'Takeaway';
  is_active?: boolean;
  isActive?: boolean;
  uses_table_session?: boolean;
  usesTableSession?: boolean;
}

export interface RotateQrTokenPayload {
  confirm: boolean;
  reason: string;
}

export interface RotateQrTokenResponse {
  context_id: string;
  contextId?: string;
  previous_token_revoked: boolean;
  new_token: string;
  newToken?: string;
  raw_token?: string;
  rawToken?: string;
  new_context_generation: number;
  newContextGeneration?: number;
  generation?: number;
  qr_url: string;
  qrUrl?: string;
  qr_payload_url?: string;
  qrPayloadUrl?: string;
  rotated_at: string;
}

export interface ServiceContextQrDetails {
  id?: string;
  context_id: string;
  contextId?: string;
  label: string;
  token: string;
  raw_token?: string;
  rawToken?: string;
  qr_url: string;
  qrUrl?: string;
  qr_payload_url?: string;
  qrPayloadUrl?: string;
  context_generation: number;
  contextGeneration?: number;
  generation?: number;
  outlet_id?: string;
  outletId?: string;
}

export interface BulkQrExportPayload {
  context_ids?: string[];
  contextIds?: string[];
  outlet_id?: string;
  outletId?: string;
}

export interface BulkQrExportResponse {
  contexts: ServiceContextQrDetails[];
  total: number;
}

export type StaffPaymentMethod = 'Cash' | 'Card' | 'UPI' | 'ExternalReceipt';

export interface StaffBillPaymentRecord {
  id: string;
  billId: string;
  outletId: string;
  paymentMethod: StaffPaymentMethod;
  amountPaise: number;
  status: string;
  referenceId?: string | null;
  verifiedByStaffId?: string | null;
  createdAt: string;
  voidedAt?: string | null;
  voidReason?: string | null;
}

export interface BillReceiptItem {
  item_id: string;
  item_name: string;
  quantity: number;
  base_price_paise: number;
  modifier_subtotal_paise: number;
  line_subtotal_paise: number;
  tax_paise: number;
  notes: string | null;
  modifiers: Array<{
    group_id?: string;
    group_name?: string;
    options?: Array<{
      option_id?: string;
      name: string;
      price_delta_paise?: number;
      quantity?: number;
    }>;
  }> | null;
}

export interface BillReceiptAdjustment {
  id: string;
  adjustment_type: string;
  amount_paise: number;
  reason: string | null;
  created_at: string;
}

export interface BillReceiptPayment {
  id: string;
  payment_method: string;
  amount_paise: number;
  reference_id: string | null;
  is_voided: boolean;
  recorded_at: string;
}

export interface BillReceiptResponse {
  receipt_type: 'ORDER_PAYMENT_RECEIPT';
  business_name: string;
  outlet_name: string;
  receipt_timestamp: string;
  bill_id: string | null;
  session_id: string | null;
  order_id: string | null;
  daily_order_number: string | null;
  destination: {
    fulfillment_mode: string | null;
    context_label: string | null;
    screen_label: string | null;
    seat_number: string | null;
  };
  items: BillReceiptItem[];
  subtotal_paise: number;
  tax_paise: number;
  round_off_paise: number;
  adjustments: BillReceiptAdjustment[];
  total_payable_paise: number;
  net_valid_paise: number;
  remaining_balance_paise: number;
  derived_status: 'ZeroDue' | 'Unpaid' | 'PartiallyPaid' | 'Paid' | 'CreditDue' | string;
  is_closed: boolean;
  closure_kind: string | null;
  closed_at: string | null;
  payments: BillReceiptPayment[];
}

export interface StaffBillSummary {
  billId: string;
  sessionId?: string | null;
  outletId: string;
  status: 'Open' | 'Closed' | string;
  closureKind?: 'Settled' | 'WrittenOff' | null | string;
  totalPaise: number;
  totalValidPaymentsPaise: number;
  totalRefundsPaise: number;
  netValidPaymentsPaise: number;
  remainingBalancePaise: number;
  paymentStatus: string;
  writtenOffAmountPaise?: number | null;
  closedAt?: string | null;
}

export interface RecordBillPaymentPayload {
  outlet_id: string;
  payment_method: StaffPaymentMethod;
  amount_paise: number;
  reference_id?: string | null;
  verified_by_staff_id?: string | null;
}

export interface RecordBillPaymentResponse {
  payment: StaffBillPaymentRecord;
  bill_summary: StaffBillSummary;
}

export interface ListBillPaymentsResponse {
  bill_summary: StaffBillSummary;
  payments: StaffBillPaymentRecord[];
}

export interface SettleBillPayload {
  outlet_id: string;
}

export interface SettleBillResponse {
  bill_summary: StaffBillSummary;
  settled_at: string;
}

export interface WriteOffBillPayload {
  outlet_id: string;
  reason: string;
  approval_request_id?: string | null;
}

export interface WriteOffBillResponse {
  bill_summary: StaffBillSummary;
  written_off_amount_paise: number;
  written_off_at: string;
  closure_reason: string;
}

export interface TurnoverServiceContextPayload {
  outlet_id: string;
}

export interface TurnoverServiceContextResponse {
  context_id: string;
  label: string;
  closed_session_id: string | null;
  new_context_generation: number;
  turned_over_at: string;
}

export interface StaffBootstrapProfile {
  staff_user: {
    id: string;
    tenant_id: string;
    name: string;
    email: string;
    phone: string | null;
    role: string;
    is_active: boolean;
  };
  session: {
    id: string;
    authenticated_at: string;
    last_activity_at: string;
    idle_expires_at: string;
    absolute_expires_at: string;
  };
  assigned_outlets: Array<{
    id: string;
    name: string;
    timezone: string;
    is_active: boolean;
  }>;
  role_assignments: Array<{
    role_template_id: string;
    role_name: string;
    outlet_id: string | null;
  }>;
  permissions: Array<{
    permission_id: string;
    outlet_ids: string[];
    tenant_wide: boolean;
  }>;
}

export class ApiClient {
  private baseUrl: string;

  constructor(
    baseUrl: string = process.env.NEXT_PUBLIC_API_BASE_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'http://localhost:3001'
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  /**
   * Sends staff/admin HTTP requests with HttpOnly cookie credentials while preserving
   * explicit Bearer JWT compatibility. Strips blank `Authorization: Bearer ` headers so
   * browser cookie-mode callers never trigger Fastify's strict no-fallback 401.
   */
  private async staffFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const auth = headers.get('Authorization');
    const hasNonEmptyBearer = Boolean(
      auth &&
        auth.startsWith('Bearer ') &&
        auth.slice(7).trim().length > 0 &&
        auth.slice(7).trim() !== 'undefined' &&
        auth.slice(7).trim() !== 'null',
    );
    if (auth !== null && !hasNonEmptyBearer) {
      headers.delete('Authorization');
    }
    if (!hasNonEmptyBearer && !headers.has('X-ASSO-Requested-With')) {
      headers.set('X-ASSO-Requested-With', 'web-client');
    }
    return await fetch(input, {
      ...init,
      headers,
      credentials: 'include',
    });
  }

  // ── Staff Auth Session Cookie Bridge (P0-03 Option A) ───────────────────

  async createStaffSession(accessToken: string): Promise<StaffBootstrapProfile> {
    if (!accessToken || !accessToken.trim()) {
      throw new Error('Supabase access token is required to establish a staff session.');
    }
    const res = await fetch(`${this.baseUrl}/staff/v1/auth/session`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        'X-ASSO-Requested-With': 'web-client',
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to establish staff session');
    }
    return await res.json();
  }

  async getCurrentStaff(): Promise<StaffBootstrapProfile> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/auth/me`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to load authenticated staff profile');
    }
    return await res.json();
  }

  async logoutStaff(): Promise<{ status: string }> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/auth/logout`, {
      method: 'POST',
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to sign out');
    }
    return await res.json();
  }

  // ── Customer QR & Menu Journey ──────────────────────────────────────────

  async resolveQrToken(token: string): Promise<QrContextResponse> {
    const res = await fetch(`${this.baseUrl}/customer/v1/qr/${encodeURIComponent(token)}`, {
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to resolve QR token: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getPublishedMenu(guestSessionToken?: string, outletId?: string): Promise<PublishedMenuResponse> {
    const headers: Record<string, string> = {};
    if (guestSessionToken) {
      headers['Authorization'] = `Bearer ${guestSessionToken}`;
    }
    const qs = outletId ? `?outlet_id=${encodeURIComponent(outletId)}` : '';
    const res = await fetch(`${this.baseUrl}/customer/v1/menu${qs}`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to fetch published menu: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listUniversalCinemas(): Promise<{ cinemas: UniversalCinemaOutlet[] }> {
    const res = await fetch(`${this.baseUrl}/customer/v1/universal/cinemas`, {
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list universal cinemas: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async createUniversalSession(
    payload: CreateUniversalCinemaSessionPayload,
  ): Promise<UniversalCinemaSessionResponse> {
    const res = await fetch(`${this.baseUrl}/customer/v1/universal/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to create universal session: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getUniversalSession(): Promise<UniversalRecoveredSessionResponse> {
    const res = await fetch(`${this.baseUrl}/customer/v1/universal/session`, {
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const error: any = new Error(
        err.error?.message || `Failed to recover universal session: HTTP ${res.status}`,
      );
      error.statusCode = res.status;
      error.code = err.error?.code;
      throw error;
    }
    return await res.json();
  }

  async submitCustomerOrder(
    payload: SubmitCustomerOrderPayload,
    idempotencyKey: string,
    guestSessionToken?: string
  ): Promise<CustomerOrderResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    };
    if (guestSessionToken) {
      headers['Authorization'] = `Bearer ${guestSessionToken}`;
    }

    const res = await fetch(`${this.baseUrl}/customer/v1/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      credentials: 'include',
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to submit customer order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async getCustomerOrder(orderId: string, trackingToken?: string): Promise<{ order: CustomerOrderResponse }> {
    const headers: Record<string, string> = {};
    if (trackingToken) {
      headers['x-tracking-token'] = trackingToken;
    }

    const res = await fetch(`${this.baseUrl}/customer/v1/orders/${encodeURIComponent(orderId)}`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const error = new Error(err.error?.message || `Failed to fetch order: HTTP ${res.status}`) as Error & {
        status?: number;
        code?: string;
      };
      error.status = res.status;
      if (typeof err.error?.code === 'string') {
        error.code = err.error.code;
      }
      throw error;
    }

    return await res.json();
  }

  // ── Customer Pay-First Endpoints ──────────────────────────────────────────

  async submitPayFirstOrder(
    payload: SubmitPayFirstOrderPayload,
    idempotencyKey: string,
    guestSessionToken?: string
  ): Promise<PayFirstOrderResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    };
    if (guestSessionToken) {
      headers['Authorization'] = `Bearer ${guestSessionToken}`;
    }

    const res = await fetch(`${this.baseUrl}/customer/v1/orders/pay-first`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      credentials: 'include',
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to submit pay-first order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async getPaymentIntent(
    orderId: string,
    payload: CreatePaymentIntentPayload,
    idempotencyKey: string,
    guestSessionToken?: string
  ): Promise<PaymentIntentResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    };
    if (guestSessionToken) {
      headers['Authorization'] = `Bearer ${guestSessionToken}`;
    }

    const res = await fetch(`${this.baseUrl}/customer/v1/orders/${encodeURIComponent(orderId)}/payment-intent`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tenant_id: payload.tenant_id,
        outlet_id: payload.outlet_id,
        payment_method: payload.payment_method ?? 'UPI',
        ...(payload.provider ? { provider: payload.provider } : {}),
      }),
      credentials: 'include',
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to create payment intent: HTTP ${res.status}`);
    }

    return await res.json();
  }

  // Note: Customer-initiated /processing-heartbeat is strictly prohibited (403, DEF-2E.4B-02)
  // and restricted to authenticated HMAC-SHA256 provider webhooks; intentionally excluded from browser ApiClient.

  async getHoldStatus(
    orderId: string,
    params?: { tenantId?: string; outletId?: string; trackingToken?: string }
  ): Promise<HoldStatusResponse> {
    const query = new URLSearchParams();
    if (params?.tenantId) query.set('tenant_id', params.tenantId);
    if (params?.outletId) query.set('outlet_id', params.outletId);

    const headers: Record<string, string> = {};
    if (params?.trackingToken) {
      headers['x-tracking-token'] = params.trackingToken;
    }

    const qs = query.toString();
    const url = `${this.baseUrl}/customer/v1/orders/${orderId}/hold-status${qs ? `?${qs}` : ''}`;
    const res = await fetch(url, { headers, credentials: 'include' });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to fetch hold status: HTTP ${res.status}`);
    }

    return await res.json();
  }

  // ── Staff POS Order Acceptance Endpoints ─────────────────────────────────

  async listStaffOrders(
    outletId: string,
    options?: { status?: string; limit?: number },
    staffSessionToken?: string
  ): Promise<{ orders: StaffOrderResponse[]; next_cursor?: string | null }> {
    const url = new URL(`${this.baseUrl}/staff/v1/orders`);
    url.searchParams.set('outlet_id', outletId);
    if (options?.status) url.searchParams.set('status', options.status);
    if (options?.limit) url.searchParams.set('limit', String(options.limit));

    const headers: Record<string, string> = {};
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;

    const res = await this.staffFetch(url.toString(), { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list staff orders: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async deliverSeatOrder(
    outletId: string,
    orderId: string,
    idempotencyKey?: string,
    staffSessionToken?: string,
    options?: { managerOverride?: boolean; overrideReason?: string },
  ): Promise<{
    order: {
      id: string;
      outletId: string;
      status: string;
      fulfillmentMode: string;
      screenId: string | null;
      screenLabel: string | null;
      seatNumber: string | null;
      assignedDeliveryStaffId?: string | null;
      deliveredAt: string | null;
      deliveredByStaffId: string | null;
      terminalAt: string | null;
    };
    idempotentReplay: boolean;
  }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/outlets/${encodeURIComponent(outletId)}/orders/${encodeURIComponent(orderId)}/deliver`,
      {
        method: 'POST',
        headers,
        body: options ? JSON.stringify(options) : JSON.stringify({}),
      },
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to confirm seat delivery: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async listAssignedDeliveries(
    outletId: string,
    staffSessionToken?: string,
  ): Promise<{
    deliveries: Array<{
      id: string;
      outletId: string;
      dailyOrderNumber: string | null;
      screenId: string | null;
      screenLabel: string | null;
      seatNumber: string | null;
      fulfillmentMode: 'SeatDelivery';
      status: string;
      kitchenHandoverCompleted: boolean;
      assignedDeliveryStaffId: string;
      deliveryAssignmentAcceptedAt: string | null;
      createdAt: string;
      releasedAt: string | null;
      items: Array<{
        itemId: string;
        itemName: string;
        quantity: number;
        notes: string | null;
        modifiersSnapshot: unknown[];
      }>;
    }>;
  }> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/outlets/${encodeURIComponent(outletId)}/assigned-deliveries`,
      { headers },
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list assigned deliveries: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async acceptSeatDeliveryHandover(
    outletId: string,
    orderId: string,
    staffSessionToken?: string,
  ): Promise<{
    orderId: string;
    outletId: string;
    assignedDeliveryStaffId: string;
    acceptedAt: string;
    idempotentReplay?: boolean;
  }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/outlets/${encodeURIComponent(outletId)}/orders/${encodeURIComponent(orderId)}/accept-delivery`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      },
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to accept delivery handover: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async reassignSeatDelivery(
    outletId: string,
    orderId: string,
    payload: { newDeliveryStaffId: string; reason: string },
    staffSessionToken?: string,
  ): Promise<{
    orderId: string;
    outletId: string;
    previousDeliveryStaffId: string | null;
    assignedDeliveryStaffId: string;
    reason: string;
  }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/outlets/${encodeURIComponent(outletId)}/orders/${encodeURIComponent(orderId)}/reassign-delivery`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to reassign delivery staff: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async acceptStaffOrder(
    orderId: string,
    payload?: { estimated_prep_minutes?: number; estimatedPrepMinutes?: number },
    idempotencyKey?: string,
    staffSessionToken?: string
  ): Promise<StaffAcceptOrderResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}`),
    };
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/orders/${encodeURIComponent(orderId)}/accept`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to accept staff order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async cancelStaffOrder(
    orderId: string,
    payload?: { reason?: string },
    idempotencyKey?: string,
    staffSessionToken?: string
  ): Promise<any> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}`),
    };
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to cancel staff order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  // ── Staff POS Manager Resolution Endpoints ───────────────────────────────

  async listManagerResolutionOrders(
    outletId: string,
    staffSessionToken: string
  ): Promise<ManagerResolutionOrderSummary[]> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/manager/inbox/partial-payments?outlet_id=${outletId}`, {
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list manager resolution orders: HTTP ${res.status}`);
    }

    const data = await res.json();
    return data.orders;
  }

  async getManagerResolutionOrderDetail(
    orderId: string,
    outletId: string,
    staffSessionToken: string
  ): Promise<ManagerResolutionOrderDetail> {
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/manager/inbox/partial-payments/${orderId}?outlet_id=${outletId}`,
      {
        headers: {
          Authorization: `Bearer ${staffSessionToken}`,
        },
      }
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to fetch order details: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async resolveCollectBalance(
    orderId: string,
    payload: { outlet_id: string; payment_method: 'Cash' | 'Card'; payment_reference?: string },
    idempotencyKey: string,
    staffSessionToken: string
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/manager/orders/${orderId}/collect-balance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to collect remaining balance: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async resolveRefundPartial(
    orderId: string,
    payload: { outlet_id: string; reason: string },
    idempotencyKey: string,
    staffSessionToken: string
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/manager/orders/${orderId}/refund-partial`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to refund partial amount: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async resolveRouteExternalReceipt(
    orderId: string,
    payload: { outlet_id: string; notes?: string },
    idempotencyKey: string,
    staffSessionToken: string
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/manager/orders/${orderId}/route-external-receipt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to route to external receipt: HTTP ${res.status}`);
    }

    return await res.json();
  }

  // ── Phase 2E.4A-2 Policy A.1 Path B Replacement Order Client Methods ───────

  async listUnallocatedExternalReceipts(
    outletId: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/external-receipts?outlet_id=${encodeURIComponent(outletId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list unallocated external receipts: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async resolveExternalReceiptToOrder(
    receiptId: string,
    payload: { outlet_id: string; order_id: string },
    idempotencyKey: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/external-receipts/${receiptId}/resolve-order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to resolve external receipt to order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async getExternalReceiptHistory(
    receiptId: string,
    outletId: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/external-receipts/${receiptId}/history?outlet_id=${encodeURIComponent(outletId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get external receipt history: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async cancelReplacementOrderBeforeFulfillment(
    orderId: string,
    payload: { outlet_id: string; reason: string },
    idempotencyKey: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/replacement-orders/${orderId}/cancel-refund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to cancel replacement order: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async reverseSettledReplacementOrderRoute1(
    billId: string,
    payload: { outlet_id: string; payment_id: string; amount_paise: number; reason: string; customer_preference: string },
    idempotencyKey: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/bills/${billId}/reversal-route-1`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to execute Route 1 reversal: HTTP ${res.status}`);
    }

    return await res.json();
  }

  async refundSettledReplacementOrderRoute2(
    billId: string,
    payload: { outlet_id: string; payment_id: string; amount_paise: number; reason: string },
    idempotencyKey: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/bills/${billId}/refund-route-2`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to execute Route 2 refund: HTTP ${res.status}`);
    }

    return await res.json();
  }

  // ─── Phase 2E.5 Reconciliation, Reporting & Business-Day Close Client Methods ───

  async openCashDrawerShift(
    payload: { outlet_id: string; drawer_id?: string; opening_float_paise: number; business_date?: string },
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/cash-drawers/open`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to open cash drawer: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async recordCashDrawerMovement(
    shiftId: string,
    payload: { outlet_id: string; movement_type: 'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION'; amount_paise: number; reason: string; reference_id?: string | undefined },
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/cash-drawers/${shiftId}/movements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to record cash drawer movement: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async closeCashDrawerShift(
    shiftId: string,
    payload: { outlet_id: string; physical_cash_paise: number; notes?: string | undefined; approver_staff_id?: string | undefined; approval_notes?: string | undefined; incident_notes?: string | undefined },
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/cash-drawers/${shiftId}/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to close cash drawer: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async approveCashDrawerEscalation(
    shiftId: string,
    payload: { outlet_id: string; decision: 'Approved' | 'Rejected'; notes: string },
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/cash-drawers/${shiftId}/escalation-approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to approve cash drawer escalation: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getActiveCashDrawerShift(
    outletId: string,
    drawerId?: string,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/cash-drawers/active`);
    url.searchParams.set('outlet_id', outletId);
    if (drawerId) url.searchParams.set('drawer_id', drawerId);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get active cash drawer shift: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getDailyPosTenderSummary(
    outletId: string,
    businessDate?: string,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/reports/pos-tender-summary`);
    url.searchParams.set('outlet_id', outletId);
    if (businessDate) url.searchParams.set('business_date', businessDate);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get daily POS tender summary: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getVoidAndWriteOffAuditReport(
    outletId: string,
    businessDate?: string,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/reports/void-and-write-off-audit`);
    url.searchParams.set('outlet_id', outletId);
    if (businessDate) url.searchParams.set('business_date', businessDate);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get void and write-off audit report: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getUnallocatedReceiptAgingReport(
    outletId: string,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/reports/unallocated-receipts-aging`);
    url.searchParams.set('outlet_id', outletId);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get unallocated receipts aging report: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async executeBusinessDayClose(
    payload: { outlet_id: string; business_date: string; notes?: string | undefined; approver_staff_id?: string | undefined; approval_notes?: string | undefined },
    idempotencyKey: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/day-close/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to execute business-day close: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getBusinessDayCloseHistory(
    outletId: string,
    limit?: number,
    offset?: number,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/day-close/history`);
    url.searchParams.set('outlet_id', outletId);
    if (limit) url.searchParams.set('limit', String(limit));
    if (offset) url.searchParams.set('offset', String(offset));
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get business-day close history: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listPendingCashDrawerEscalations(
    outletId: string,
    staffSessionToken: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/cash-drawers/escalations/pending`);
    url.searchParams.set('outlet_id', outletId);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list pending drawer escalations: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listFinancialEscalationNotifications(
    outletId: string,
    staffSessionToken: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/notifications/financial-escalations`);
    url.searchParams.set('outlet_id', outletId);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list financial escalation alerts: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async retryFinancialEscalationNotification(
    notificationId: string,
    outletId: string,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/notifications/financial-escalations/${notificationId}/retry`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ outlet_id: outletId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to retry financial escalation alert: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async acknowledgeFinancialEscalationNotification(
    notificationId: string,
    outletId: string,
    notes: string | undefined,
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/notifications/financial-escalations/${notificationId}/acknowledge`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ outlet_id: outletId, notes }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to acknowledge financial escalation alert: HTTP ${res.status}`);
    }
    return await res.json();
  }

  // ── Phase 2F KDS Client Methods ──────────────────────────────────────────

  async listKitchenStations(
    outletId: string,
    options?: { includeInactive?: boolean | undefined } | undefined,
    staffSessionToken?: string,
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/stations`);
    if (options?.includeInactive) url.searchParams.set('includeInactive', 'true');
    const res = await this.staffFetch(url.toString(), {
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list kitchen stations: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async createKitchenStation(outletId: string, payload: any, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/stations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to create kitchen station: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async updateKitchenStation(outletId: string, stationId: string, payload: any, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/stations/${stationId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to update kitchen station: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async setOutletPrimaryStation(outletId: string, stationId: string | null, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/primary-station`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ stationId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to set primary station: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async setOutletHandoverMode(outletId: string, mode: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT', staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/handover-mode`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ mode }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to set handover mode: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listStationRoutes(outletId: string, staffSessionToken?: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/routes`, {
      headers: {
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list station routes: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async setMenuItemStationRoute(outletId: string, menuItemId: string, stationId: string | null, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/routes/items/${menuItemId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ stationId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to set menu item route: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async setMenuCategoryStationRoute(outletId: string, categoryId: string, stationId: string | null, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/routes/categories/${categoryId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ stationId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to set category route: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async registerKdsDevice(outletId: string, payload: { deviceName: string; stationId?: string | null }, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/devices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to register KDS device: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listKdsDevices(outletId: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/devices`, {
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list KDS devices: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async revokeKdsDevice(outletId: string, deviceId: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/devices/${deviceId}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to revoke KDS device: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async setStaffOperatorPin(staffUserId: string, pin: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/staff-users/${staffUserId}/kds-pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ pin }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to set operator PIN: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async verifyStaffOperatorPin(staffUserId: string, pin: string, staffSessionToken?: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/kds/verify-operator`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(staffSessionToken ? { Authorization: `Bearer ${staffSessionToken}` } : {}),
      },
      body: JSON.stringify({ staffUserId, pin }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to verify operator PIN: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async listKitchenTickets(
    outletId: string,
    options?: { stationId?: string; status?: string; businessDate?: string },
    staffSessionToken?: string,
    deviceHeaders?: { deviceToken?: string; operatorId?: string; operatorPin?: string },
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets`);
    if (options?.stationId) url.searchParams.set('stationId', options.stationId);
    if (options?.status) url.searchParams.set('status', options.status);
    if (options?.businessDate) url.searchParams.set('businessDate', options.businessDate);

    const headers: Record<string, string> = {};
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;
    if (deviceHeaders?.deviceToken) headers['x-device-token'] = deviceHeaders.deviceToken;
    if (deviceHeaders?.operatorId) headers['x-operator-id'] = deviceHeaders.operatorId;
    if (deviceHeaders?.operatorPin) headers['x-operator-pin'] = deviceHeaders.operatorPin;

    const res = await this.staffFetch(url.toString(), { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to list kitchen tickets: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async getKitchenTicket(
    outletId: string,
    ticketId: string,
    staffSessionToken?: string,
    deviceHeaders?: { deviceToken?: string; operatorId?: string; operatorPin?: string },
  ): Promise<any> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;
    if (deviceHeaders?.deviceToken) headers['x-device-token'] = deviceHeaders.deviceToken;
    if (deviceHeaders?.operatorId) headers['x-operator-id'] = deviceHeaders.operatorId;
    if (deviceHeaders?.operatorPin) headers['x-operator-pin'] = deviceHeaders.operatorPin;

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}`, { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to get kitchen ticket: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async toggleKitchenTicketRush(outletId: string, ticketId: string, isRush: boolean, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/rush`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ isRush }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to toggle rush: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async bumpKitchenTicket(outletId: string, ticketId: string, toStatus: 'Preparing' | 'Ready', staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/bump`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ toStatus }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to bump ticket: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async bumpKitchenTicketItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    toStatus: 'Preparing' | 'Ready',
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/items/${itemId}/bump`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ toStatus }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to bump ticket item: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async cancelKitchenTicketItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    payload: { cancelQuantity: number; wasteReasonCode: string; supervisorStaffId?: string },
    staffSessionToken: string,
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/items/${itemId}/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to cancel ticket item: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async logKitchenWaste(outletId: string, payload: any, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/waste`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to log kitchen waste: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async handoverKitchenTicket(
    outletId: string,
    ticketId: string,
    staffSessionToken: string,
    recipient?: { receivingStaffId?: string; receivingStaffPin?: string },
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/handover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(recipient ?? {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to handover ticket: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async handoverKitchenTicketItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    handoverQuantity: number,
    staffSessionToken: string,
    recipient?: { receivingStaffId?: string; receivingStaffPin?: string },
  ): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/items/${itemId}/handover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ handoverQuantity, ...(recipient ?? {}) }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to handover ticket item: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async kdsListDeliveryStaff(
    outletId: string,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<{ staff: Array<{ id: string; name: string; role: string; roles: string[] }> }> {
    const headers: Record<string, string> = {};
    if (auth?.staffToken) headers['Authorization'] = `Bearer ${auth.staffToken}`;
    if (auth?.deviceToken) headers['x-device-token'] = auth.deviceToken;

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/delivery-staff`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to load delivery staff: HTTP ${res.status}`);
    }
    return await res.json();
  }

  async pollStationEvents(
    outletId: string,
    stationId: string,
    sinceSequence: number = 0,
    staffSessionToken?: string,
    deviceHeaders?: { deviceToken?: string },
  ): Promise<any> {
    const url = new URL(`${this.baseUrl}/staff/v1/outlets/${outletId}/kds/stations/${stationId}/poll`);
    url.searchParams.set('since_sequence', String(sinceSequence));

    const headers: Record<string, string> = {};
    if (staffSessionToken) headers['Authorization'] = `Bearer ${staffSessionToken}`;
    if (deviceHeaders?.deviceToken) headers['x-device-token'] = deviceHeaders.deviceToken;

    const res = await this.staffFetch(url.toString(), { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Failed to poll station events: HTTP ${res.status}`);
    }
    return await res.json();
  }

  // KDS Helper Aliases
  async kdsListStations(
    outletId: string,
    options?: { includeInactive?: boolean | undefined } | undefined,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.listKitchenStations(outletId, options, auth?.staffToken);
  }

  async kdsCreateStation(
    outletId: string,
    payload: any,
    auth?: { staffToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.createKitchenStation(outletId, payload, auth?.staffToken || '');
  }

  async kdsSetPrimaryStation(
    outletId: string,
    payload: { stationId: string },
    auth?: { staffToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.setOutletPrimaryStation(outletId, payload.stationId, auth?.staffToken || '');
  }

  async kdsListDevices(
    outletId: string,
    auth?: { staffToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.listKdsDevices(outletId, auth?.staffToken || '');
  }

  async kdsRegisterDevice(
    outletId: string,
    payload: any,
    auth?: { staffToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.registerKdsDevice(outletId, payload, auth?.staffToken || '');
  }

  async kdsRevokeDevice(
    outletId: string,
    deviceId: string,
    auth?: { staffToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.revokeKdsDevice(outletId, deviceId, auth?.staffToken || '');
  }

  async kdsVerifyOperator(
    payload: { staffUserId: string; pin: string },
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.verifyStaffOperatorPin(payload.staffUserId, payload.pin, auth?.staffToken);
  }

  async kdsListTickets(
    outletId: string,
    options?: any,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.listKitchenTickets(
      outletId,
      options,
      auth?.staffToken,
      auth?.deviceToken ? { deviceToken: auth.deviceToken } : undefined,
    );
  }

  async kdsBumpItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    payload: { toStatus: 'Preparing' | 'Ready' },
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.bumpKitchenTicketItem(outletId, ticketId, itemId, payload.toStatus, auth?.staffToken || '');
  }

  async kdsCancelItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    payload: any,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.cancelKitchenTicketItem(outletId, ticketId, itemId, payload, auth?.staffToken || '');
  }

  async kdsLogWaste(
    outletId: string,
    payload: any,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.logKitchenWaste(outletId, payload, auth?.staffToken || '');
  }

  async kdsHandoverItem(
    outletId: string,
    ticketId: string,
    itemId: string,
    payload: { handoverQuantity: number; receivingStaffId?: string | undefined; receivingStaffPin?: string | undefined },
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.handoverKitchenTicketItem(outletId, ticketId, itemId, payload.handoverQuantity, auth?.staffToken || '', {
      ...(payload.receivingStaffId ? { receivingStaffId: payload.receivingStaffId } : {}),
      ...(payload.receivingStaffPin ? { receivingStaffPin: payload.receivingStaffPin } : {}),
    });
  }

  async kdsHandoverTicket(
    outletId: string,
    ticketId: string,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
    recipient?: { receivingStaffId?: string | undefined; receivingStaffPin?: string | undefined },
  ): Promise<any> {
    return this.handoverKitchenTicket(outletId, ticketId, auth?.staffToken || '', {
      ...(recipient?.receivingStaffId ? { receivingStaffId: recipient.receivingStaffId } : {}),
      ...(recipient?.receivingStaffPin ? { receivingStaffPin: recipient.receivingStaffPin } : {}),
    });
  }

  async kdsToggleRush(
    outletId: string,
    ticketId: string,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.toggleKitchenTicketRush(outletId, ticketId, true, auth?.staffToken || '');
  }

  async kdsPollEvents(
    outletId: string,
    stationId: string,
    options?: { sinceSequence?: string | undefined; limit?: number | undefined } | undefined,
    auth?: { staffToken?: string | undefined; deviceToken?: string | undefined } | undefined,
  ): Promise<any> {
    return this.pollStationEvents(
      outletId,
      stationId,
      options?.sinceSequence ? parseInt(options.sinceSequence, 10) : 0,
      auth?.staffToken,
      auth?.deviceToken ? { deviceToken: auth.deviceToken } : undefined,
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Workstream 1A: Business, Menu, Staff & Policy Administration
  // ───────────────────────────────────────────────────────────────────────────

  private async handleApiError(res: Response, fallback: string): Promise<never> {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || err.message || `${fallback}: HTTP ${res.status}`);
  }

  async getAdminBusiness(staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/business`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to fetch business configuration');
    }
    const data = await res.json();
    return data.business ?? data;
  }

  async updateAdminBusiness(payloadOrName: string | { name?: string; businessDayCutoff?: string; timezone?: string }, staffSessionToken: string): Promise<any> {
    const body = typeof payloadOrName === 'string' ? { name: payloadOrName } : payloadOrName;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/business`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update business configuration');
    }
    const data = await res.json();
    return data.business ?? data;
  }

  async listAdminOutlets(staffSessionToken?: string): Promise<any> {
    const headers: Record<string, string> = {};
    if (staffSessionToken && staffSessionToken.trim().length > 0) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/outlets`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list outlets');
    }
    const data = await res.json();
    return data.outlets ?? data;
  }

  async getAdminOutlet(outletId: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/outlets/${outletId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to get outlet');
    }
    const data = await res.json();
    return data.outlet ?? data;
  }

  async updateAdminOutlet(outletId: string, payload: any, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/outlets/${outletId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update outlet');
    }
    const data = await res.json();
    return data.outlet ?? data;
  }

  async listAdminCinemaScreens(
    outletId: string,
    staffSessionToken?: string,
  ): Promise<CinemaScreenAdminItem[]> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers.Authorization = `Bearer ${staffSessionToken}`;
    }
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/outlets/${encodeURIComponent(outletId)}/screens`,
      { method: 'GET', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to load cinema screens');
    }
    const data = await res.json();
    return data.screens ?? [];
  }

  async createAdminCinemaScreen(
    outletId: string,
    payload: { screenCode: string; screenLabel: string; isActive?: boolean },
    staffSessionToken?: string,
  ): Promise<CinemaScreenAdminItem> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) {
      headers.Authorization = `Bearer ${staffSessionToken}`;
    }
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/outlets/${encodeURIComponent(outletId)}/screens`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          screen_code: payload.screenCode,
          screen_label: payload.screenLabel,
          ...(payload.isActive !== undefined ? { is_active: payload.isActive } : {}),
        }),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create cinema screen');
    }
    const data = await res.json();
    return data.screen ?? data;
  }

  async updateAdminCinemaScreen(
    outletId: string,
    screenId: string,
    payload: { screenCode?: string; screenLabel?: string; isActive?: boolean },
    staffSessionToken?: string,
  ): Promise<CinemaScreenAdminItem> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) {
      headers.Authorization = `Bearer ${staffSessionToken}`;
    }
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/outlets/${encodeURIComponent(outletId)}/screens/${encodeURIComponent(screenId)}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          ...(payload.screenCode !== undefined ? { screen_code: payload.screenCode } : {}),
          ...(payload.screenLabel !== undefined ? { screen_label: payload.screenLabel } : {}),
          ...(payload.isActive !== undefined ? { is_active: payload.isActive } : {}),
        }),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update cinema screen');
    }
    const data = await res.json();
    return data.screen ?? data;
  }

  async listAdminMenuCategories(optionsOrToken?: { activeOnly?: boolean } | string, staffSessionToken?: string): Promise<any> {
    const token = typeof optionsOrToken === 'string' ? optionsOrToken : staffSessionToken;
    const activeOnly = typeof optionsOrToken === 'object' ? optionsOrToken.activeOnly : undefined;
    const url = new URL(`${this.baseUrl}/staff/v1/admin/menu/categories`);
    if (activeOnly) {
      url.searchParams.set('active_only', 'true');
    }
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await this.staffFetch(url.toString(), { method: 'GET', headers });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list menu categories');
    }
    const data = await res.json();
    return data.categories ?? data;
  }

  async createAdminMenuCategory(payload: { name: string; display_order?: number; sortOrder?: number; is_active?: boolean }, staffSessionToken: string): Promise<any> {
    const body = {
      name: payload.name,
      display_order: payload.display_order ?? payload.sortOrder ?? 0,
      is_active: payload.is_active ?? true,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create menu category');
    }
    const data = await res.json();
    return data.category ?? data;
  }

  async updateAdminMenuCategory(categoryId: string, payload: { name?: string; display_order?: number; sortOrder?: number; is_active?: boolean; isActive?: boolean }, staffSessionToken: string): Promise<any> {
    const body = {
      name: payload.name,
      display_order: payload.display_order ?? payload.sortOrder,
      is_active: payload.is_active ?? payload.isActive,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/categories/${categoryId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update menu category');
    }
    const data = await res.json();
    return data.category ?? data;
  }

  async deleteAdminMenuCategory(categoryId: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/categories/${categoryId}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to delete menu category');
    }
    return res.json();
  }

  async listAdminMenuItems(optionsOrOutletId?: string | { outletId?: string; categoryId?: string }, staffSessionToken?: string): Promise<any> {
    const outletId = typeof optionsOrOutletId === 'string' ? optionsOrOutletId : optionsOrOutletId?.outletId;
    const categoryId = typeof optionsOrOutletId === 'object' ? optionsOrOutletId.categoryId : undefined;
    const url = new URL(`${this.baseUrl}/staff/v1/admin/menu/items`);
    if (outletId) url.searchParams.set('outlet_id', outletId);
    if (categoryId) url.searchParams.set('category_id', categoryId);

    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers.Authorization = `Bearer ${staffSessionToken}`;
    }
    const res = await this.staffFetch(url.toString(), { method: 'GET', headers });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list menu items');
    }
    const data = await res.json();
    return data.items ?? data;
  }

  async createAdminMenuItem(payload: {
    category_id?: string;
    categoryId?: string;
    name: string;
    description?: string;
    master_price_paise?: number;
    basePrice?: number;
    is_active?: boolean;
    isActive?: boolean;
    isVeg?: boolean;
    outlet_id?: string;
    outletId?: string;
    default_station_id?: string | null;
  }, staffSessionToken: string): Promise<any> {
    const body = {
      category_id: payload.category_id || payload.categoryId,
      name: payload.name,
      description: payload.description,
      master_price_paise: payload.master_price_paise ?? payload.basePrice ?? 0,
      is_active: payload.is_active ?? payload.isActive ?? true,
      outlet_id: payload.outlet_id || payload.outletId,
      default_station_id: payload.default_station_id,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create menu item');
    }
    const data = await res.json();
    return data.item ?? data;
  }

  async updateAdminMenuItem(menuItemId: string, payload: {
    category_id?: string;
    categoryId?: string;
    name?: string;
    description?: string;
    master_price_paise?: number;
    basePrice?: number;
    is_active?: boolean;
    isActive?: boolean;
    isVeg?: boolean;
  }, staffSessionToken: string): Promise<any> {
    const body = {
      category_id: payload.category_id || payload.categoryId,
      name: payload.name,
      description: payload.description,
      master_price_paise: payload.master_price_paise ?? payload.basePrice,
      is_active: payload.is_active ?? payload.isActive,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/items/${menuItemId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update menu item');
    }
    const data = await res.json();
    return data.item ?? data;
  }

  async updateMasterItemPrice(menuItemId: string, newPricePaiseOrPayload: number | { price: number; reason?: string }, staffSessionToken: string): Promise<any> {
    const newPricePaise = typeof newPricePaiseOrPayload === 'number' ? newPricePaiseOrPayload : newPricePaiseOrPayload.price;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/menu/items/${menuItemId}/price`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ new_price_paise: newPricePaise }),
    });
    if (!res.ok && res.status !== 202) {
      await this.handleApiError(res, 'Failed to update master price');
    }
    return res.json();
  }

  async setOutletItemPriceOverride(outletId: string, menuItemId: string, overridePricePaiseOrPayload: number | { price: number; reason?: string }, staffSessionToken: string): Promise<any> {
    const overridePricePaise = typeof overridePricePaiseOrPayload === 'number' ? overridePricePaiseOrPayload : overridePricePaiseOrPayload.price;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/menu/items/${menuItemId}/override-price`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ override_price_paise: overridePricePaise }),
    });
    if (!res.ok && res.status !== 202) {
      await this.handleApiError(res, 'Failed to set outlet price override');
    }
    return res.json();
  }

  async removeOutletItemPriceOverride(outletId: string, menuItemId: string, staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/outlets/${outletId}/menu/items/${menuItemId}/override-price`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to remove outlet price override');
    }
    return res.json();
  }

  async toggleAdminMenuItemAvailability(outletId: string, menuItemId: string, isAvailableOrPayload: boolean | { isAvailable: boolean; reason?: string | undefined }, staffSessionToken: string): Promise<any> {
    const isAvailable = typeof isAvailableOrPayload === 'boolean' ? isAvailableOrPayload : isAvailableOrPayload.isAvailable;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/outlets/${outletId}/menu/items/${menuItemId}/availability`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify({ is_available: isAvailable }),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to toggle item availability');
    }
    return res.json();
  }

  async listAdminStaff(options?: { outletId?: string } | string, staffSessionToken?: string): Promise<any> {
    const token = typeof options === 'string' ? options : staffSessionToken;
    const outletId = typeof options === 'object' ? options.outletId : undefined;
    const url = new URL(`${this.baseUrl}/staff/v1/admin/staff`);
    if (outletId) url.searchParams.set('outlet_id', outletId);

    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await this.staffFetch(url.toString(), { method: 'GET', headers });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list staff');
    }
    const data = await res.json();
    return data.staff ?? data;
  }

  async createAdminStaff(payload: {
    name?: string | undefined;
    fullName?: string | undefined;
    email?: string | undefined;
    phone?: string | undefined;
    role_template_id?: string | undefined;
    initialRole?: string | undefined;
    outlet_id?: string | undefined;
    outletId?: string | undefined;
  }, staffSessionToken: string): Promise<any> {
    const body = {
      name: payload.name || payload.fullName,
      email: payload.email,
      phone: payload.phone,
      role_template_id: payload.role_template_id || payload.initialRole,
      outlet_id: payload.outlet_id || payload.outletId,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create staff member');
    }
    const data = await res.json();
    return data.staff ?? data;
  }

  async updateAdminStaff(staffUserId: string, payload: {
    name?: string;
    phone?: string;
    is_active?: boolean;
    isActive?: boolean;
  }, staffSessionToken: string): Promise<any> {
    const body = {
      name: payload.name,
      phone: payload.phone,
      is_active: payload.is_active ?? payload.isActive,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/staff/${staffUserId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update staff member');
    }
    const data = await res.json();
    return data.staff ?? data;
  }

  async listAdminRoles(staffSessionToken: string): Promise<any> {
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/roles`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${staffSessionToken}`,
      },
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list roles');
    }
    const data = await res.json();
    return data.roles ?? data;
  }

  async assignAdminStaffRole(staffUserIdOrPayload: string | {
    staff_user_id?: string;
    staffUserId?: string;
    role_template_id?: string;
    roleName?: string;
    outlet_id?: string | null;
    outletId?: string | null;
  }, payloadOrToken?: any, staffSessionToken?: string): Promise<any> {
    let body: any;
    let token: string;
    if (typeof staffUserIdOrPayload === 'string') {
      body = {
        staff_user_id: staffUserIdOrPayload,
        role_template_id: payloadOrToken?.role_template_id || payloadOrToken?.roleName,
        outlet_id: payloadOrToken?.outlet_id || payloadOrToken?.outletId,
      };
      token = staffSessionToken || '';
    } else {
      body = {
        staff_user_id: staffUserIdOrPayload.staff_user_id || staffUserIdOrPayload.staffUserId,
        role_template_id: staffUserIdOrPayload.role_template_id || staffUserIdOrPayload.roleName,
        outlet_id: staffUserIdOrPayload.outlet_id || staffUserIdOrPayload.outletId,
      };
      token = payloadOrToken || '';
    }

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/staff/roles/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to assign role');
    }
    return res.json();
  }

  async revokeAdminStaffRole(
    assignmentIdOrPayload: string | { assignment_id?: string; assignmentId?: string },
    staffSessionToken?: string,
  ): Promise<any> {
    const assignmentId =
      typeof assignmentIdOrPayload === 'string'
        ? assignmentIdOrPayload
        : assignmentIdOrPayload?.assignment_id || assignmentIdOrPayload?.assignmentId;

    if (!assignmentId || typeof assignmentId !== 'string' || assignmentId.trim() === '') {
      throw new Error('assignment_id is required to revoke a staff role assignment');
    }

    const token = staffSessionToken || '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/staff/roles/revoke`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ assignment_id: assignmentId.trim() }),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to revoke role assignment');
    }
    return res.json();
  }

  async listAdminApprovalPolicies(optionsOrOutletId?: string | { outletId?: string }, staffSessionToken?: string): Promise<any> {
    const outletId = typeof optionsOrOutletId === 'string' ? optionsOrOutletId : optionsOrOutletId?.outletId;
    const token = typeof optionsOrOutletId === 'string' ? staffSessionToken : (staffSessionToken || '');
    const url = new URL(`${this.baseUrl}/staff/v1/admin/approval-policies`);
    if (outletId) url.searchParams.set('outlet_id', outletId);

    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await this.staffFetch(url.toString(), { method: 'GET', headers });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list approval policies');
    }
    const data = await res.json();
    return data.policies ?? data;
  }

  async updateAdminApprovalPolicy(policyId: string, payload: {
    is_enabled?: boolean;
    isEnabled?: boolean;
    threshold_amount_paise?: number | null;
    thresholdAmount?: number | null;
    expiry_minutes?: number;
    autoExpireMinutes?: number;
    required_permission?: string;
    outletId?: string;
  }, staffSessionToken: string): Promise<any> {
    const body = {
      is_enabled: payload.is_enabled ?? payload.isEnabled,
      threshold_amount_paise: payload.threshold_amount_paise !== undefined ? payload.threshold_amount_paise : payload.thresholdAmount,
      expiry_minutes: payload.expiry_minutes ?? payload.autoExpireMinutes,
      required_permission: payload.required_permission,
    };
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/approval-policies/${policyId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffSessionToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update approval policy');
    }
    const data = await res.json();
    return data.policy ?? data;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Service Contexts & QR Administration (ADM-003 & KG-03)
  // ───────────────────────────────────────────────────────────────────────────

  async listAdminServiceContexts(
    options?: { outlet_id?: string; outletId?: string; include_tokens?: boolean; includeTokens?: boolean },
    staffSessionToken?: string
  ): Promise<ServiceContextItem[]> {
    const params = new URLSearchParams();
    const outId = options?.outlet_id || options?.outletId;
    if (outId) params.set('outlet_id', outId);
    if (options?.include_tokens || options?.includeTokens) params.set('include_tokens', 'true');

    const qs = params.toString() ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts${qs}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list service contexts');
    }
    const data = await res.json();
    return data.service_contexts ?? data.serviceContexts ?? data;
  }

  async getAdminServiceContext(
    id: string,
    staffSessionToken?: string
  ): Promise<ServiceContextItem> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to fetch service context');
    }
    const data = await res.json();
    return data.service_context ?? data.serviceContext ?? data;
  }

  async createAdminServiceContext(
    payload: CreateServiceContextPayload,
    staffSessionToken?: string
  ): Promise<ServiceContextItem> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const body = {
      outlet_id: payload.outlet_id ?? payload.outletId,
      label: payload.label,
      context_type: payload.context_type ?? payload.contextType ?? 'DineIn',
      uses_table_session: payload.uses_table_session ?? payload.usesTableSession ?? true,
    };

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create service context');
    }
    const data = await res.json();
    return data.service_context ?? data.serviceContext ?? data;
  }

  async updateAdminServiceContext(
    id: string,
    payload: UpdateServiceContextPayload,
    staffSessionToken?: string
  ): Promise<ServiceContextItem> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const body: Record<string, any> = {};
    if (payload.label !== undefined) body.label = payload.label;
    if (payload.context_type !== undefined || payload.contextType !== undefined) {
      body.context_type = payload.context_type ?? payload.contextType;
    }
    if (payload.is_active !== undefined || payload.isActive !== undefined) {
      body.is_active = payload.is_active ?? payload.isActive;
    }
    if (payload.uses_table_session !== undefined || payload.usesTableSession !== undefined) {
      body.uses_table_session = payload.uses_table_session ?? payload.usesTableSession;
    }

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update service context');
    }
    const data = await res.json();
    return data.service_context ?? data.serviceContext ?? data;
  }

  async rotateAdminServiceContextQr(
    id: string,
    payload: RotateQrTokenPayload | { confirm: boolean; reason?: string },
    staffSessionToken?: string
  ): Promise<RotateQrTokenResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts/${encodeURIComponent(id)}/rotate-qr`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to rotate QR token');
    }
    return await res.json();
  }

  async getAdminServiceContextQr(
    id: string,
    staffSessionToken?: string
  ): Promise<ServiceContextQrDetails> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts/${encodeURIComponent(id)}/qr`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to recover QR token');
    }
    return await res.json();
  }

  async getAdminServiceContextsBulkQr(
    payload: BulkQrExportPayload,
    staffSessionToken?: string
  ): Promise<BulkQrExportResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const body: Record<string, any> = {};
    const ids = payload.context_ids || payload.contextIds;
    if (ids) body.context_ids = ids;
    const outId = payload.outlet_id || payload.outletId;
    if (outId) body.outlet_id = outId;

    const res = await this.staffFetch(`${this.baseUrl}/admin/v1/service-contexts/bulk-qr`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to bulk export QR tokens');
    }
    const data = await res.json();
    return {
      contexts: data.contexts || [],
      total: typeof data.total === 'number' ? data.total : (data.contexts ? data.contexts.length : 0),
    };
  }

  // ── Staff POS Bill Payments, Settlement, Write-Off & Table Turnover ─────

  private mapBillSummary(raw: any): StaffBillSummary {
    return {
      billId: raw?.bill_id ?? raw?.billId ?? raw?.id ?? '',
      sessionId: raw?.session_id ?? raw?.sessionId ?? null,
      outletId: raw?.outlet_id ?? raw?.outletId ?? '',
      status: raw?.status ?? 'Open',
      closureKind: raw?.closure_kind ?? raw?.closureKind ?? null,
      totalPaise: Number(raw?.total_paise ?? raw?.totalPaise ?? 0),
      totalValidPaymentsPaise: Number(raw?.total_valid_payments_paise ?? raw?.totalValidPaymentsPaise ?? 0),
      totalRefundsPaise: Number(raw?.total_refunds_paise ?? raw?.totalRefundsPaise ?? 0),
      netValidPaymentsPaise: Number(raw?.net_valid_payments_paise ?? raw?.netValidPaymentsPaise ?? 0),
      remainingBalancePaise: Number(raw?.remaining_balance_paise ?? raw?.remainingBalancePaise ?? 0),
      paymentStatus: raw?.payment_status ?? raw?.paymentStatus ?? 'Unpaid',
      writtenOffAmountPaise: raw?.written_off_amount_paise ?? raw?.writtenOffAmountPaise ?? null,
      closedAt: raw?.closed_at ?? raw?.closedAt ?? null,
    };
  }

  private mapBillPayment(raw: any): StaffBillPaymentRecord {
    return {
      id: raw?.id ?? '',
      billId: raw?.bill_id ?? raw?.billId ?? '',
      outletId: raw?.outlet_id ?? raw?.outletId ?? '',
      paymentMethod: raw?.payment_method ?? raw?.paymentMethod ?? 'Cash',
      amountPaise: Number(raw?.amount_paise ?? raw?.amountPaise ?? 0),
      status: raw?.status ?? 'Valid',
      referenceId: raw?.reference_id ?? raw?.referenceId ?? null,
      verifiedByStaffId: raw?.verified_by_staff_id ?? raw?.verifiedByStaffId ?? null,
      createdAt: raw?.created_at ?? raw?.createdAt ?? '',
      voidedAt: raw?.voided_at ?? raw?.voidedAt ?? null,
      voidReason: raw?.void_reason ?? raw?.voidReason ?? null,
    };
  }

  async getStaffBillReceipt(
    billId: string,
    outletId: string,
    staffSessionToken?: string,
  ): Promise<BillReceiptResponse> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers.Authorization = `Bearer ${staffSessionToken}`;
    }
    const url = new URL(`${this.baseUrl}/staff/v1/bills/${encodeURIComponent(billId)}/receipt`);
    url.searchParams.set('outlet_id', outletId);
    const res = await this.staffFetch(url.toString(), {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to fetch bill receipt');
    }
    return res.json();
  }

  async getCustomerOrderReceipt(
    orderId: string,
    trackingToken?: string,
  ): Promise<BillReceiptResponse> {
    const headers: Record<string, string> = {};
    if (trackingToken) {
      headers['x-tracking-token'] = trackingToken;
    }
    const res = await fetch(
      `${this.baseUrl}/customer/v1/orders/${encodeURIComponent(orderId)}/receipt`,
      {
        method: 'GET',
        credentials: 'include',
        headers,
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to fetch order receipt');
    }
    return res.json();
  }

  async listBillPayments(
    billId: string,
    outletId: string,
    staffSessionToken?: string,
  ): Promise<ListBillPaymentsResponse> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/bills/${encodeURIComponent(billId)}/payments?outlet_id=${encodeURIComponent(outletId)}`,
      {
        method: 'GET',
        headers,
        cache: 'no-store',
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to load bill payments');
    }
    const data = await res.json();
    return {
      bill_summary: this.mapBillSummary(data.bill_summary ?? data.billSummary ?? {}),
      payments: Array.isArray(data.payments) ? data.payments.map((p: any) => this.mapBillPayment(p)) : [],
    };
  }

  async recordBillPayment(
    billId: string,
    payload: RecordBillPaymentPayload,
    idempotencyKey?: string,
    staffSessionToken?: string,
  ): Promise<RecordBillPaymentResponse> {
    const key = idempotencyKey || crypto.randomUUID();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/bills/${encodeURIComponent(billId)}/payments`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to record bill payment');
    }
    const data = await res.json();
    return {
      payment: this.mapBillPayment(data.payment ?? {}),
      bill_summary: this.mapBillSummary(data.bill_summary ?? data.billSummary ?? {}),
    };
  }

  async settleBill(
    billId: string,
    payload: SettleBillPayload,
    idempotencyKey?: string,
    staffSessionToken?: string,
  ): Promise<SettleBillResponse> {
    const key = idempotencyKey || crypto.randomUUID();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/bills/${encodeURIComponent(billId)}/settle`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to settle bill');
    }
    const data = await res.json();
    return {
      bill_summary: this.mapBillSummary(data.bill_summary ?? data.billSummary ?? {}),
      settled_at: data.settled_at ?? data.settledAt ?? '',
    };
  }

  async writeOffBill(
    billId: string,
    payload: WriteOffBillPayload,
    idempotencyKey?: string,
    staffSessionToken?: string,
  ): Promise<WriteOffBillResponse> {
    const key = idempotencyKey || crypto.randomUUID();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/bills/${encodeURIComponent(billId)}/write-off`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to write off bill');
    }
    const data = await res.json();
    return {
      bill_summary: this.mapBillSummary(data.bill_summary ?? data.billSummary ?? {}),
      written_off_amount_paise: Number(data.written_off_amount_paise ?? data.writtenOffAmountPaise ?? 0),
      written_off_at: data.written_off_at ?? data.writtenOffAt ?? '',
      closure_reason: data.closure_reason ?? data.closureReason ?? '',
    };
  }

  async turnoverServiceContext(
    contextId: string,
    payload: TurnoverServiceContextPayload,
    idempotencyKey?: string,
    staffSessionToken?: string,
  ): Promise<TurnoverServiceContextResponse> {
    const key = idempotencyKey || crypto.randomUUID();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    };
    if (staffSessionToken) {
      headers['Authorization'] = `Bearer ${staffSessionToken}`;
    }

    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/service-contexts/${encodeURIComponent(contextId)}/turnover`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to turn over service context');
    }
    return await res.json();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // SP-21 / WS-MOD-01: Relational Menu Modifier Administration
  // ───────────────────────────────────────────────────────────────────────────

  async listModifierGroups(
    staffSessionToken?: string,
    options?: { includeInactive?: boolean; includeOptions?: boolean },
  ): Promise<ModifierGroupAdmin[]> {
    const params = new URLSearchParams();
    if (options?.includeInactive === false) params.set('include_inactive', 'false');
    if (options?.includeOptions === false) params.set('include_options', 'false');
    const qs = params.toString() ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/modifier-groups${qs}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list modifier groups');
    }
    const data = await res.json();
    return data.modifier_groups ?? [];
  }

  async getModifierGroup(groupId: string, staffSessionToken?: string): Promise<ModifierGroupAdmin> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}`,
      { method: 'GET', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to fetch modifier group');
    }
    const data = await res.json();
    return data.modifier_group;
  }

  async createModifierGroup(
    payload: {
      name: string;
      description?: string | null;
      selection_mode: 'SINGLE' | 'MULTIPLE';
      min_selections?: number;
      max_selections?: number;
      display_order?: number;
      is_active?: boolean;
    },
    staffSessionToken?: string,
  ): Promise<ModifierGroupAdmin> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(`${this.baseUrl}/staff/v1/admin/menu/modifier-groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create modifier group');
    }
    const data = await res.json();
    return data.modifier_group;
  }

  async updateModifierGroup(
    groupId: string,
    payload: {
      name?: string;
      description?: string | null;
      selection_mode?: 'SINGLE' | 'MULTIPLE';
      min_selections?: number;
      max_selections?: number;
      display_order?: number;
      is_active?: boolean;
    },
    staffSessionToken?: string,
  ): Promise<ModifierGroupAdmin> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}`,
      { method: 'PUT', headers, body: JSON.stringify(payload) },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update modifier group');
    }
    const data = await res.json();
    return data.modifier_group;
  }

  async deactivateModifierGroup(
    groupId: string,
    staffSessionToken?: string,
  ): Promise<ModifierGroupAdmin> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}/deactivate`,
      { method: 'POST', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to deactivate modifier group');
    }
    const data = await res.json();
    return data.modifier_group;
  }

  async listModifierOptions(
    groupId: string,
    staffSessionToken?: string,
    options?: { includeInactive?: boolean },
  ): Promise<ModifierOptionAdmin[]> {
    const params = new URLSearchParams();
    if (options?.includeInactive === false) params.set('include_inactive', 'false');
    const qs = params.toString() ? `?${params.toString()}` : '';
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}/options${qs}`,
      { method: 'GET', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list modifier options');
    }
    const data = await res.json();
    return data.options ?? [];
  }

  async createModifierOption(
    groupId: string,
    payload: {
      name: string;
      description?: string | null;
      price_paise: number;
      max_quantity_per_item?: number;
      display_order?: number;
      is_active?: boolean;
    },
    staffSessionToken?: string,
  ): Promise<ModifierOptionAdmin> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}/options`,
      { method: 'POST', headers, body: JSON.stringify(payload) },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to create modifier option');
    }
    const data = await res.json();
    return data.option;
  }

  async updateModifierOption(
    groupId: string,
    optionId: string,
    payload: {
      name?: string;
      description?: string | null;
      price_paise?: number;
      max_quantity_per_item?: number;
      display_order?: number;
      is_active?: boolean;
    },
    staffSessionToken?: string,
  ): Promise<ModifierOptionAdmin> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}/options/${encodeURIComponent(optionId)}`,
      { method: 'PUT', headers, body: JSON.stringify(payload) },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update modifier option');
    }
    const data = await res.json();
    return data.option;
  }

  async deactivateModifierOption(
    groupId: string,
    optionId: string,
    staffSessionToken?: string,
  ): Promise<ModifierOptionAdmin> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/modifier-groups/${encodeURIComponent(groupId)}/options/${encodeURIComponent(optionId)}/deactivate`,
      { method: 'POST', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to deactivate modifier option');
    }
    const data = await res.json();
    return data.option;
  }

  async listMenuItemModifierGroups(
    itemId: string,
    staffSessionToken?: string,
  ): Promise<MenuItemModifierGroupAssignment[]> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/items/${encodeURIComponent(itemId)}/modifier-groups`,
      { method: 'GET', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to list menu item modifier groups');
    }
    const data = await res.json();
    return data.assignments ?? [];
  }

  async replaceMenuItemModifierGroups(
    itemId: string,
    assignments: Array<{ modifier_group_id: string; display_order: number }>,
    staffSessionToken?: string,
  ): Promise<MenuItemModifierGroupAssignment[]> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/items/${encodeURIComponent(itemId)}/modifier-groups`,
      { method: 'PUT', headers, body: JSON.stringify({ assignments }) },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to update menu item modifier groups');
    }
    const data = await res.json();
    return data.assignments ?? [];
  }

  async assignModifierGroupToItem(
    itemId: string,
    payload: { modifier_group_id: string; display_order?: number },
    staffSessionToken?: string,
  ): Promise<MenuItemModifierGroupAssignment[]> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/items/${encodeURIComponent(itemId)}/modifier-groups`,
      { method: 'POST', headers, body: JSON.stringify(payload) },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to assign modifier group to menu item');
    }
    const data = await res.json();
    return data.assignments ?? [];
  }

  async detachModifierGroupFromItem(
    itemId: string,
    groupId: string,
    staffSessionToken?: string,
  ): Promise<{ menu_item_id: string; modifier_group_id: string; detached: boolean }> {
    const headers: Record<string, string> = {};
    if (staffSessionToken) headers.Authorization = `Bearer ${staffSessionToken}`;
    const res = await this.staffFetch(
      `${this.baseUrl}/staff/v1/admin/menu/items/${encodeURIComponent(itemId)}/modifier-groups/${encodeURIComponent(groupId)}`,
      { method: 'DELETE', headers },
    );
    if (!res.ok) {
      await this.handleApiError(res, 'Failed to detach modifier group from menu item');
    }
    return await res.json();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Ergonomic Aliases for Administrative Methods
  // ───────────────────────────────────────────────────────────────────────────
  getBusiness = this.getAdminBusiness.bind(this);
  updateBusiness = this.updateAdminBusiness.bind(this);
  listOutlets = this.listAdminOutlets.bind(this);
  getOutlet = this.getAdminOutlet.bind(this);
  updateOutlet = this.updateAdminOutlet.bind(this);
  listMenuCategories = this.listAdminMenuCategories.bind(this);
  createMenuCategory = this.createAdminMenuCategory.bind(this);
  updateMenuCategory = this.updateAdminMenuCategory.bind(this);
  deleteMenuCategory = this.deleteAdminMenuCategory.bind(this);
  listMenuItemsAdmin = this.listAdminMenuItems.bind(this);
  createMenuItem = this.createAdminMenuItem.bind(this);
  updateMenuItem = this.updateAdminMenuItem.bind(this);
  setMenuItemPrice = this.updateMasterItemPrice.bind(this);
  setOutletMenuItemOverridePrice = this.setOutletItemPriceOverride.bind(this);
  deleteOutletMenuItemOverridePrice = this.removeOutletItemPriceOverride.bind(this);
  setMenuItemAvailability = this.toggleAdminMenuItemAvailability.bind(this);
  listStaff = this.listAdminStaff.bind(this);
  createStaffMember = this.createAdminStaff.bind(this);
  updateStaffMember = this.updateAdminStaff.bind(this);
  listRoleTemplates = this.listAdminRoles.bind(this);
  assignStaffRole = this.assignAdminStaffRole.bind(this);
  revokeStaffRole = this.revokeAdminStaffRole.bind(this);
  listApprovalPolicies = this.listAdminApprovalPolicies.bind(this);
  updateApprovalPolicy = this.updateAdminApprovalPolicy.bind(this);
  listServiceContexts = this.listAdminServiceContexts.bind(this);
  getServiceContext = this.getAdminServiceContext.bind(this);
  createServiceContext = this.createAdminServiceContext.bind(this);
  updateServiceContext = this.updateAdminServiceContext.bind(this);
  rotateServiceContextQr = this.rotateAdminServiceContextQr.bind(this);
  getServiceContextQr = this.getAdminServiceContextQr.bind(this);
  getServiceContextsBulkQr = this.getAdminServiceContextsBulkQr.bind(this);
  bulkExportServiceContextsQr = this.getAdminServiceContextsBulkQr.bind(this);
}




