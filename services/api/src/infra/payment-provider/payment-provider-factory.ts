import type {
  PaymentProviderAdapter,
  RefundRequest,
  RefundResult,
} from './payment-provider.interface.ts';
import crypto from 'node:crypto';

/**
 * Live Payment Provider Adapter
 *
 * Checks for live payment gateway credentials (e.g. Razorpay, Cashfree, Pine Labs).
 * When credentials are missing (the baseline state under DEC-006 & PAY-003),
 * it reports the missing credentials blocker and refuses to simulate provider success.
 */
export class LivePaymentProviderAdapter implements PaymentProviderAdapter {
  readonly name: string;

  constructor(providerName: string = 'razorpay') {
    this.name = providerName;
  }

  getMissingCredentials(): string[] {
    const missing: string[] = [];
    if (!process.env.PAYMENT_GATEWAY_KEY_ID) {
      missing.push('PAYMENT_GATEWAY_KEY_ID');
    }
    if (!process.env.PAYMENT_GATEWAY_KEY_SECRET) {
      missing.push('PAYMENT_GATEWAY_KEY_SECRET');
    }
    if (!process.env.PAYMENT_WEBHOOK_SECRET) {
      missing.push('PAYMENT_WEBHOOK_SECRET');
    }
    return missing;
  }

  isLiveConfigured(): boolean {
    return this.getMissingCredentials().length === 0;
  }

  async initiateRefund(_request: RefundRequest): Promise<RefundResult> {
    const missing = this.getMissingCredentials();
    if (missing.length > 0) {
      // Per PO-DIR-2E.4B-REMEDIATION-01 and QA-2E.4B-REFUND-WEBHOOK-FINAL:
      // When live credentials are unavailable, do NOT simulate success.
      // Persist the refund request as Pending, preserve the order in manager resolution,
      // and report the missing credentials blocker.
      const assignedPendingId = `rfnd_pending_${crypto.randomUUID().slice(0, 8)}`;
      return {
        providerRefundId: assignedPendingId,
        status: 'Pending',
        errorMessage: `External refund adapter unconfigured. Missing required environment credentials: ${missing.join(', ')}. Refund queued as Pending awaiting external integration.`,
      };
    }

    // When genuine gateway credentials are provided in production,
    // invoke the external payment gateway REST API here with timeout & idempotency:
    throw new Error('Live payment gateway HTTP dispatch not yet implemented for provider: ' + this.name);
  }
}

/**
 * Mock Payment Provider Adapter (strictly for automated tests)
 */
export class MockPaymentProviderAdapter implements PaymentProviderAdapter {
  readonly name: string = 'mock_provider';
  private configuredStatus: 'Pending' | 'Confirmed' | 'Failed' = 'Pending';
  private shouldTimeout: boolean = false;

  setSimulatedStatus(status: 'Pending' | 'Confirmed' | 'Failed') {
    this.configuredStatus = status;
  }

  setShouldTimeout(timeout: boolean) {
    this.shouldTimeout = timeout;
  }

  getMissingCredentials(): string[] {
    return [];
  }

  isLiveConfigured(): boolean {
    return true;
  }

  async initiateRefund(request: RefundRequest): Promise<RefundResult> {
    if (this.shouldTimeout) {
      throw new Error('Provider network timeout after 5000ms');
    }

    const providerRefundId = `rfnd_mock_${crypto.randomUUID().slice(0, 8)}`;
    return {
      providerRefundId,
      status: this.configuredStatus,
      rawResponse: {
        id: providerRefundId,
        payment_id: request.providerCaptureId,
        amount: request.amountPaise,
        currency: request.currency,
        status: this.configuredStatus.toLowerCase(),
      },
    };
  }
}

let activeAdapter: PaymentProviderAdapter = new LivePaymentProviderAdapter();

export function getPaymentProviderAdapter(): PaymentProviderAdapter {
  return activeAdapter;
}

export function setPaymentProviderAdapter(adapter: PaymentProviderAdapter): void {
  activeAdapter = adapter;
}

