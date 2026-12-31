"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const requireAdmin_1 = require("../middlewares/requireAdmin");
const plan_controller_1 = require("../controllers/plan.controller");
const router = (0, express_1.Router)();
router.get("/plans", plan_controller_1.listPlans);
router.put("/admin/plans/:planDuration", requireAdmin_1.requireAdmin, plan_controller_1.savePlan);
router.get("/special-plans/:id", plan_controller_1.getSpecialPlan);
router.get("/admin/special-plans", requireAdmin_1.requireAdmin, plan_controller_1.listSpecialPlans);
router.post("/admin/special-plans", requireAdmin_1.requireAdmin, plan_controller_1.createSpecialPlan);
router.patch("/admin/special-plans/:id", requireAdmin_1.requireAdmin, plan_controller_1.updateSpecialPlan);
exports.default = router;
//# sourceMappingURL=plan.routes.js.map