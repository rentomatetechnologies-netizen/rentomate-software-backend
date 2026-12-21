"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLAN_DURATIONS = void 0;
exports.isPlanDuration = isPlanDuration;
exports.getPlanPricing = getPlanPricing;
exports.depositHeldFor = depositHeldFor;
exports.rentFor = rentFor;
const prisma_1 = require("../config/prisma");
// The plan lengths we sell. Prices for each live in the PlanPricing table and
// are edited by the admin (see plan.controller.ts) — never taken from the
// client, since they drive real charges and financial documents.
exports.PLAN_DURATIONS = [12, 24];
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
//# sourceMappingURL=planPricing.js.map