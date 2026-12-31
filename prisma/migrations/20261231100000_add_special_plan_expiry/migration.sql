-- Required for new offers; null only for any created before this column existed.
ALTER TABLE "SpecialPlan" ADD COLUMN "expiresAt" TIMESTAMP(3);
