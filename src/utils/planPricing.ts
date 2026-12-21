import { prisma } from "../config/prisma";

// The plan lengths we sell. Prices for each live in the PlanPricing table and
// are edited by the admin (see plan.controller.ts) — never taken from the
// client, since they drive real charges and financial documents.
export const PLAN_DURATIONS = [12, 24];

export function isPlanDuration(value: number): boolean {
  return PLAN_DURATIONS.includes(value);
}

// Current price for a plan — what a NEW signup or plan change is charged.
// For an existing customer use the two helpers below instead: they keep the
// price that customer signed up at.
export async function getPlanPricing(planDuration: number) {
  const plan = await prisma.planPricing.findUnique({ where: { planDuration: Number(planDuration) } });
  if (!plan) {
    throw new Error(`No pricing is set for the ${planDuration}-month plan`);
  }
  return plan;
}

// The deposit we are actually holding for this customer.
export async function depositHeldFor(customer: { securityDepositAmount: number | null; planDuration: number }): Promise<number> {
  return customer.securityDepositAmount ?? (await getPlanPricing(customer.planDuration)).securityDeposit;
}

// The monthly rent this customer agreed to. Only falls back to the current
// price when they are paying for a different plan, or have no rent on file.
export async function rentFor(
  customer: { rentalAmount: number | null; rentalPlanDuration: number | null; planDuration: number },
  rentalPlanDuration: number
): Promise<number> {
  const agreedPlan = customer.rentalPlanDuration ?? customer.planDuration;
  if (customer.rentalAmount && agreedPlan === Number(rentalPlanDuration)) {
    return customer.rentalAmount;
  }
  return (await getPlanPricing(rentalPlanDuration)).monthlyRent;
}
