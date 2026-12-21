"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const requireAdmin_1 = require("../middlewares/requireAdmin");
const plan_controller_1 = require("../controllers/plan.controller");
const router = (0, express_1.Router)();
router.get("/plans", plan_controller_1.listPlans);
router.put("/admin/plans/:planDuration", requireAdmin_1.requireAdmin, plan_controller_1.savePlan);
exports.default = router;
//# sourceMappingURL=plan.routes.js.map