import { prisma } from "../config/prisma";

// The plan lengths we sell. Prices for each live in the PlanPricing table and
// are edited by the admin (see plan.controller.ts) — never taken from the
// client, since they drive real charges and financial documents.
export const PLAN_DURATIONS = [6, 12, 24];
export const PLAN_DURATION_ERROR = "Plan must be 6, 12 or 24 months";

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

// Whether a special plan's price applies right now.
export function isOfferOpen(offer: { active: boolean; startsAt: Date | null; expiresAt: Date | null }): boolean {
  const now = new Date();
  return offer.active && (offer.startsAt === null || offer.startsAt <= now) && (offer.expiresAt === null || offer.expiresAt > now);
}

// What a registration draft will be charged: the special plan it was
// shown, otherwise the default price. Returns null if that
// offer no longer exists, was ended, or has expired.
export async function quoteForDraft(
  draft: { planDuration: number | null; specialPlanId: string | null },
  { includeEnded = false } = {}
) {
  if (draft.specialPlanId) {
    const offer = await prisma.specialPlan.findUnique({ where: { id: draft.specialPlanId } });
    if (!offer || (!isOfferOpen(offer) && !includeEnded)) return null;
    return { ...offer, specialPlanName: offer.name };
  }
  const plan = await getPlanPricing(Number(draft.planDuration));
  return { ...plan, specialPlanName: null, firstMonthRent: null };
}

// True until the customer makes their first rent payment, if their special
// plan discounts that payment.
export function isFirstMonthOfferDue(customer: { firstMonthRent: number | null; planStartDate: Date | null }): boolean {
  return customer.firstMonthRent !== null && customer.planStartDate === null;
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

// What the customer's next rent payment costs: the discounted first month if
// it is still due, otherwise their normal rent.
export async function rentDueNow(
  customer: Parameters<typeof rentFor>[0] & Parameters<typeof isFirstMonthOfferDue>[0],
  rentalPlanDuration: number
): Promise<number> {
  return isFirstMonthOfferDue(customer) ? customer.firstMonthRent! : rentFor(customer, rentalPlanDuration);
}
