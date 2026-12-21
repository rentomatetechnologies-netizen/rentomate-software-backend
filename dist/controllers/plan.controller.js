"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listPlans = listPlans;
exports.savePlan = savePlan;
const prisma_1 = require("../config/prisma");
const planPricing_1 = require("../utils/planPricing");
const MAX_AMOUNT = 100000;
// Public: the registration form shows these prices.
async function listPlans(_req, res) {
    try {
        const plans = await prisma_1.prisma.planPricing.findMany({
            orderBy: { planDuration: "asc" },
            select: { planDuration: true, name: true, monthlyRent: true, securityDeposit: true }
        });
        res.json({ success: true, plans });
    }
    catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
}
// Admin: sets a plan's name and prices. Applies to new signups and plan
// changes only — existing customers keep the rent and deposit stored on
// their own record.
async function savePlan(req, res) {
    try {
        const planDuration = Number(req.params.planDuration);
        if (!(0, planPricing_1.isPlanDuration)(planDuration)) {
            return res.status(400).json({ success: false, message: "Plan must be 12 or 24 months" });
        }
        const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
        if (!name || name.length > 40) {
            return res.status(400).json({ success: false, message: "Plan name is required (up to 40 characters)" });
        }
        const monthlyRent = Number(req.body.monthlyRent);
        const securityDeposit = Number(req.body.securityDeposit);
        for (const [label, amount] of [["Monthly rent", monthlyRent], ["Security deposit", securityDeposit]]) {
            if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
                return res.status(400).json({ success: false, message: `${label} must be a whole number from 1 to ${MAX_AMOUNT}` });
            }
        }
        const data = { name, monthlyRent, securityDeposit };
        const plan = await prisma_1.prisma.planPricing.upsert({
            where: { planDuration },
            update: data,
            create: { planDuration, ...data }
        });
        res.json({ success: true, plan });
    }
    catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
}
//# sourceMappingURL=plan.controller.js.map