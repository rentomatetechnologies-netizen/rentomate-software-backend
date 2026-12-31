import { Router } from "express";
import { requireAdmin } from "../middlewares/requireAdmin";
import { listPlans, savePlan, getSpecialPlan, listSpecialPlans, createSpecialPlan, updateSpecialPlan } from "../controllers/plan.controller";

const router = Router();

router.get("/plans", listPlans);
router.put("/admin/plans/:planDuration", requireAdmin, savePlan);

router.get("/special-plans/:id", getSpecialPlan);
router.get("/admin/special-plans", requireAdmin, listSpecialPlans);
router.post("/admin/special-plans", requireAdmin, createSpecialPlan);
router.patch("/admin/special-plans/:id", requireAdmin, updateSpecialPlan);

export default router;
