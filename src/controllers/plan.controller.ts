import { Request, Response } from "express";
import { prisma } from "../config/prisma";
import { isOfferOpen, isPlanDuration, PLAN_DURATION_ERROR } from "../utils/planPricing";

const MAX_AMOUNT = 100000;

// "YYYY-MM-DD" -> the first or last moment of that day in India, whatever
// timezone the server runs in. Null if it isn't a real date.
function parseIndiaDate(value: unknown, edge: "start" | "end"): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  // Rejects dates like 2027-02-30, which JavaScript would roll into March.
  const utc = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) return null;
  return new Date(`${value}T${edge === "start" ? "00:00:00" : "23:59:59.999"}+05:30`);
}

const START_ERROR = "Start date is required";
const END_ERROR = "End date must be today or later, and not before the start date";

function isValidEnd(startsAt: Date | null, expiresAt: Date | null): expiresAt is Date {
  return expiresAt !== null && expiresAt > new Date() && (startsAt === null || expiresAt > startsAt);
}

// Two campaigns on the same plan at once would leave its price ambiguous.
async function findOverlap(plan: { id?: string; planDuration: number; startsAt: Date | null; expiresAt: Date | null }) {
  return prisma.specialPlan.findFirst({
    where: {
      planDuration: plan.planDuration,
      active: true,
      ...(plan.id ? { id: { not: plan.id } } : {}),
      AND: [
        ...(plan.expiresAt ? [{ OR: [{ startsAt: null }, { startsAt: { lte: plan.expiresAt } }] }] : []),
        { OR: [{ expiresAt: null }, { expiresAt: { gte: plan.startsAt ?? new Date() } }] }
      ]
    }
  });
}

const overlapError = (name: string) => `"${name}" already runs on this plan during these dates. End it first or choose other dates.`;

function validateAmounts(amounts: [string, number][]): string | null {
  for (const [label, amount] of amounts) {
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
      return `${label} must be a whole number from 1 to ${MAX_AMOUNT}`;
    }
  }
  return null;
}

// Public: the registration form shows these prices. `special` is the campaign
// running on that plan right now, if any; it replaces the default price.
export async function listPlans(_req: Request, res: Response): Promise<any> {
  try {
    const plans = await prisma.planPricing.findMany({
      orderBy: { planDuration: "asc" },
      select: { planDuration: true, name: true, monthlyRent: true, securityDeposit: true }
    });
    const running = (await prisma.specialPlan.findMany({ where: { active: true } })).filter(isOfferOpen);
    res.json({
      success: true,
      plans: plans.map((plan) => ({ ...plan, special: running.find((s) => s.planDuration === plan.planDuration) ?? null }))
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Admin: sets a plan's name and prices. Applies to new signups and plan
// changes only — existing customers keep the rent and deposit stored on
// their own record.
export async function savePlan(req: Request, res: Response): Promise<any> {
  try {
    const planDuration = Number(req.params.planDuration);
    if (!isPlanDuration(planDuration)) {
      return res.status(400).json({ success: false, message: PLAN_DURATION_ERROR });
    }

    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 40) {
      return res.status(400).json({ success: false, message: "Plan name is required (up to 40 characters)" });
    }

    const monthlyRent = Number(req.body.monthlyRent);
    const securityDeposit = Number(req.body.securityDeposit);
    const invalid = validateAmounts([["Monthly rent", monthlyRent], ["Security deposit", securityDeposit]]);
    if (invalid) return res.status(400).json({ success: false, message: invalid });

    const data = { name, monthlyRent, securityDeposit };
    const plan = await prisma.planPricing.upsert({
      where: { planDuration },
      update: data,
      create: { planDuration, ...data }
    });
    res.json({ success: true, plan });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Public: the registration form opened through an offer link.
export async function getSpecialPlan(req: Request<{ id: string }>, res: Response): Promise<any> {
  try {
    const plan = await prisma.specialPlan.findUnique({ where: { id: req.params.id } });
    if (!plan || !isOfferOpen(plan)) {
      return res.status(404).json({ success: false, code: "OFFER_ENDED", message: "This offer is not running now.", planDuration: plan?.planDuration });
    }
    res.json({ success: true, plan });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function listSpecialPlans(_req: Request, res: Response): Promise<any> {
  try {
    const plans = await prisma.specialPlan.findMany({ orderBy: [{ active: "desc" }, { createdAt: "desc" }] });
    res.json({ success: true, plans });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function createSpecialPlan(req: Request, res: Response): Promise<any> {
  try {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 40) {
      return res.status(400).json({ success: false, message: "Plan name is required (up to 40 characters)" });
    }

    const planDuration = Number(req.body.planDuration);
    if (!isPlanDuration(planDuration)) {
      return res.status(400).json({ success: false, message: PLAN_DURATION_ERROR });
    }

    const monthlyRent = Number(req.body.monthlyRent);
    const securityDeposit = Number(req.body.securityDeposit);
    const firstMonthRent = req.body.firstMonthRent == null ? null : Number(req.body.firstMonthRent);
    const amounts: [string, number][] = [["Monthly rent", monthlyRent], ["Security deposit", securityDeposit]];
    if (firstMonthRent !== null) amounts.push(["First month rent", firstMonthRent]);
    const invalid = validateAmounts(amounts);
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    if (firstMonthRent !== null && firstMonthRent >= monthlyRent) {
      return res.status(400).json({ success: false, message: "First month rent must be lower than the monthly rent" });
    }

    const startsAt = parseIndiaDate(req.body.startsOn, "start");
    if (!startsAt) return res.status(400).json({ success: false, message: START_ERROR });
    const expiresAt = parseIndiaDate(req.body.expiresOn, "end");
    if (!isValidEnd(startsAt, expiresAt)) return res.status(400).json({ success: false, message: END_ERROR });
    const overlap = await findOverlap({ planDuration, startsAt, expiresAt });
    if (overlap) return res.status(400).json({ success: false, message: overlapError(overlap.name) });

    const plan = await prisma.specialPlan.create({
      data: { name, planDuration, monthlyRent, firstMonthRent, securityDeposit, startsAt, expiresAt }
    });
    res.json({ success: true, plan });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Ends/reactivates a campaign or moves its end date. Customers already on it
// are unaffected: their prices are stored on their own record.
export async function updateSpecialPlan(req: Request<{ id: string }>, res: Response): Promise<any> {
  try {
    const { active, expiresOn } = req.body;
    if (active === undefined && expiresOn === undefined) {
      return res.status(400).json({ success: false, message: "Nothing to update" });
    }
    if (active !== undefined && typeof active !== "boolean") {
      return res.status(400).json({ success: false, message: "active must be true or false" });
    }
    const current = await prisma.specialPlan.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ success: false, message: "Plan not found" });

    let expiresAt = current.expiresAt;
    if (expiresOn !== undefined) {
      expiresAt = parseIndiaDate(expiresOn, "end");
      if (!isValidEnd(current.startsAt, expiresAt)) return res.status(400).json({ success: false, message: END_ERROR });
    }
    if (active ?? current.active) {
      const overlap = await findOverlap({ ...current, expiresAt });
      if (overlap) return res.status(400).json({ success: false, message: overlapError(overlap.name) });
    }

    const plan = await prisma.specialPlan.update({ where: { id: req.params.id }, data: { active, expiresAt } });
    res.json({ success: true, plan });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Plan not found" });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}
