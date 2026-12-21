import { Router } from "express";
import { requireAdmin } from "../middlewares/requireAdmin";
import { listPlans, savePlan } from "../controllers/plan.controller";

const router = Router();

router.get("/plans", listPlans);
router.put("/admin/plans/:planDuration", requireAdmin, savePlan);

export default router;
