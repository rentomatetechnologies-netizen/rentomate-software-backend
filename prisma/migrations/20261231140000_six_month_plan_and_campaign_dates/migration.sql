-- New 6-month plan. Left alone if an admin has already added one.
INSERT INTO "PlanPricing" ("planDuration", "name", "monthlyRent", "securityDeposit")
VALUES (6, 'Half Year', 899, 1999)
ON CONFLICT ("planDuration") DO NOTHING;

-- Special plans now run between two dates. Null means it has already started.
ALTER TABLE "SpecialPlan" ADD COLUMN "startsAt" TIMESTAMP(3);
