/**
 * Payment Provider Adapter Interface
 *
 * Defines the contract for external payment gateway and refund interactions.
 * In accordance with DEC-006 and PAY-003, online payments remain disabled until
 * a provider is selected, integrated, verified, and tested.
 */

export interface RefundRequest {
  tenantId: string;
  outletId: string;
  orderId: string;
  captureId: string;
  providerCaptureId: string;
  amountPaise: number;
  currency: string;
  reason: string;
  idempotencyKey: string;
}

export interface RefundResult {
  providerRefundId: string;
  status: 'Pending' | 'Confirmed' | 'Failed';
  rawResponse?: Record<string, any>;
  errorMessage?: string;
}

export interface PaymentProviderAdapter {
  readonly name: string;
  isLiveConfigured(): boolean;
  getMissingCredentials(): string[];
  initiateRefund(request: RefundRequest): Promise<RefundResult>;
}

