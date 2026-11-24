import { Router } from "express";
import { requireCustomer } from "../middlewares/requireCustomer";
import { createOrder, verifyPayment, verifyRentalPayment, setupAutopay, verifyAutopaySetup } from "../controllers/payment.controller";

const router = Router();

router.post("/create-order", requireCustomer, createOrder);
// Left without requireCustomer on purpose: the payment has already been
// taken by the time this runs, so an expired OTP token must not stop the
// registration from completing. It's bound to the paid order's own notes
// instead (see finalizeRegistration).
router.post("/verify-payment", verifyPayment);
router.post("/verify-rental-payment", requireCustomer, verifyRentalPayment);
router.post("/subscription/autopay/setup", requireCustomer, setupAutopay);
router.post("/subscription/autopay/verify", requireCustomer, verifyAutopaySetup);

export default router;
