-- Migration: 0018_external_receipt_payment_method.sql
-- Directive Authority: PO-DIR-2E.4A-2-IMPLEMENTATION
-- Scope: Adds 'ExternalReceipt' to authorized payment methods on payments table

ALTER TABLE "payments" DROP CONSTRAINT "chk_payments_payment_method";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_payment_method" 
  CHECK ("payment_method" IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'));

