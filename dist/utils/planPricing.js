"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLAN_DURATION_ERROR = exports.PLAN_DURATIONS = void 0;
exports.isPlanDuration = isPlanDuration;
exports.getPlanPricing = getPlanPricing;
exports.isOfferOpen = isOfferOpen;
exports.quoteForDraft = quoteForDraft;
exports.isFirstMonthOfferDue = isFirstMonthOfferDue;
exports.depositHeldFor = depositHeldFor;
exports.rentFor = rentFor;
exports.rentDueNow = rentDueNow;
const prisma_1 = require("../config/prisma");
// The plan lengths we sell. Prices for each live in the PlanPricing table and
// are edited by the admin (see plan.controller.ts) — never taken from the
// client, since they drive real charges and financial documents.
exports.PLAN_DURATIONS = [6, 12, 24];
exports.PLAN_DURATION_ERROR = "Plan must be 6, 12 or 24 months";
function isPlanDuration(value) {
    return exports.PLAN_DURATIONS.includes(value);
}
// Current price for a plan — what a NEW signup or plan change is charged.
// For an existing customer use the two helpers below instead: they keep the
// price that customer signed up at.
async function getPlanPricing(planDuration) {
    const plan = await prisma_1.prisma.planPricing.findUnique({ where: { planDuration: Number(planDuration) } });
    if (!plan) {
        throw new Error(`No pricing is set for the ${planDuration}-month plan`);
    }
    return plan;
}
// Whether a special plan's price applies right now.
function isOfferOpen(offer) {
    const now = new Date();
    return offer.active && (offer.startsAt === null || offer.startsAt <= now) && (offer.expiresAt === null || offer.expiresAt > now);
}
// What a registration draft will be charged: the special plan it was
// shown, otherwise the default price. Returns null if that
// offer no longer exists, was ended, or has expired.
async function quoteForDraft(draft, { includeEnded = false } = {}) {
    if (draft.specialPlanId) {
        const offer = await prisma_1.prisma.specialPlan.findUnique({ where: { id: draft.specialPlanId } });
        if (!offer || (!isOfferOpen(offer) && !includeEnded))
            return null;
        return { ...offer, specialPlanName: offer.name };
    }
    const plan = await getPlanPricing(Number(draft.planDuration));
    return { ...plan, specialPlanName: null, firstMonthRent: null };
}
// True until the customer makes their first rent payment, if their special
// plan discounts that payment.
function isFirstMonthOfferDue(customer) {
    return customer.firstMonthRent !== null && customer.planStartDate === null;
}
// The deposit we are actually holding for this customer.
async function depositHeldFor(customer) {
    return customer.securityDepositAmount ?? (await getPlanPricing(customer.planDuration)).securityDeposit;
}
// The monthly rent this customer agreed to. Only falls back to the current
// price when they are paying for a different plan, or have no rent on file.
async function rentFor(customer, rentalPlanDuration) {
    const agreedPlan = customer.rentalPlanDuration ?? customer.planDuration;
    if (customer.rentalAmount && agreedPlan === Number(rentalPlanDuration)) {
        return customer.rentalAmount;
    }
    return (await getPlanPricing(rentalPlanDuration)).monthlyRent;
}
// What the customer's next rent payment costs: the discounted first month if
// it is still due, otherwise their normal rent.
async function rentDueNow(customer, rentalPlanDuration) {
    return isFirstMonthOfferDue(customer) ? customer.firstMonthRent : rentFor(customer, rentalPlanDuration);
}
//# sourceMappingURL=planPricing.js.map