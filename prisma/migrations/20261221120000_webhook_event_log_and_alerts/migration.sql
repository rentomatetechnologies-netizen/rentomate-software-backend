-- Every Razorpay webhook event is now logged, not just payouts.
ALTER TABLE "RazorpayWebhookEvent"
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'PROCESSED',
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "error" TEXT,
  ADD COLUMN "payload" JSONB;

CREATE INDEX "RazorpayWebhookEvent_status_receivedAt_idx" ON "RazorpayWebhookEvent"("status", "receivedAt");

-- Payment problems (and refund outcomes) for the admin to review.
CREATE TABLE "PaymentAlert" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "amountPaise" INTEGER,
    "customerId" TEXT,
    "customerName" TEXT,
    "contact" TEXT,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentAlert_type_referenceId_key" ON "PaymentAlert"("type", "referenceId");
CREATE INDEX "PaymentAlert_status_eventAt_idx" ON "PaymentAlert"("status", "eventAt");
