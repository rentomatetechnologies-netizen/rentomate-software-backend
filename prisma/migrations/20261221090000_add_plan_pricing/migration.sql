-- Plan prices, editable by the admin from the dashboard's Settings page.
CREATE TABLE "PlanPricing" (
    "planDuration" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "monthlyRent" INTEGER NOT NULL,
    "securityDeposit" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanPricing_pkey" PRIMARY KEY ("planDuration")
);

-- Start from the prices that were hardcoded until now, so nothing changes
-- for customers until an admin edits them.
INSERT INTO "PlanPricing" ("planDuration", "name", "monthlyRent", "securityDeposit") VALUES
  (12, 'Easy Flexi', 699, 2999),
  (24, 'Smart Saver', 449, 3999);

-- The deposit each customer is actually holding with us. Without this, a
-- later price change would alter existing customers' plan-change refunds.
ALTER TABLE "Customer" ADD COLUMN "securityDepositAmount" INTEGER;

UPDATE "Customer" SET "securityDepositAmount" = CASE WHEN "planDuration" = 24 THEN 3999 ELSE 2999 END;

-- Lock in the rent for customers who signed up but haven't paid rent yet.
UPDATE "Customer"
SET "rentalAmount" = CASE WHEN COALESCE("rentalPlanDuration", "planDuration") = 24 THEN 449 ELSE 699 END
WHERE "rentalAmount" IS NULL;
