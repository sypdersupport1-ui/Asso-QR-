-- Migration: 0020_route2_refund_lifecycle.sql
-- Directive: PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01
-- Scope: Route 2 refund status lifecycle, capture-level tracking, and bill linkages

ALTER TABLE "order_payment_refunds" ADD COLUMN "bill_id" uuid;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD COLUMN "payment_id" uuid;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD COLUMN "external_receipt_id" uuid;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD COLUMN "refund_channel" text;--> statement-breakpoint

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "chk_order_payment_refunds_channel"
  CHECK ("refund_channel" IS NULL OR "refund_channel" IN ('Cash', 'Card', 'UPI'));--> statement-breakpoint

CREATE INDEX "idx_order_payment_refunds_bill" ON "order_payment_refunds" USING btree ("tenant_id", "outlet_id", "bill_id");--> statement-breakpoint
CREATE INDEX "idx_order_payment_refunds_payment" ON "order_payment_refunds" USING btree ("tenant_id", "outlet_id", "payment_id");--> statement-breakpoint
CREATE INDEX "idx_order_payment_refunds_ext_receipt" ON "order_payment_refunds" USING btree ("tenant_id", "outlet_id", "external_receipt_id");--> statement-breakpoint

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_bill"
  FOREIGN KEY ("tenant_id", "outlet_id", "bill_id")
  REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT;--> statement-breakpoint

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_payment"
  FOREIGN KEY ("tenant_id", "outlet_id", "payment_id")
  REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT;--> statement-breakpoint

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_ext_receipt"
  FOREIGN KEY ("tenant_id", "outlet_id", "external_receipt_id")
  REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT;

