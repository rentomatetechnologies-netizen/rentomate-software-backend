-- Limited-time offers (e.g. "Christmas Plan") the admin creates and shares by link.
CREATE TABLE "SpecialPlan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "planDuration" INTEGER NOT NULL,
    "monthlyRent" INTEGER NOT NULL,
    "firstMonthRent" INTEGER,
    "securityDeposit" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpecialPlan_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CustomerDraft" ADD COLUMN "specialPlanId" TEXT;

-- Copied from the offer at signup, so ending the offer never affects them.
ALTER TABLE "Customer" ADD COLUMN "specialPlanName" TEXT,
ADD COLUMN "firstMonthRent" INTEGER;
