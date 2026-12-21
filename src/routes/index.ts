import { Router } from "express";
import otpRoutes from "./otp.routes";
import customerRoutes from "./customer.routes";
import paymentRoutes from "./payment.routes";
import adminRoutes from "./admin.routes";
import planRoutes from "./plan.routes";

const router = Router();

router.use(otpRoutes);
router.use(customerRoutes);
router.use(paymentRoutes);
router.use(adminRoutes);
router.use(planRoutes);

export default router;
