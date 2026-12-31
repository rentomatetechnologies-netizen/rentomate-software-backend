"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const requireCustomer_1 = require("../middlewares/requireCustomer");
const payment_controller_1 = require("../controllers/payment.controller");
const router = (0, express_1.Router)();
router.post("/create-order", requireCustomer_1.requireCustomer, payment_controller_1.createOrder);
// Left without requireCustomer on purpose: the payment has already been
// taken by the time this runs, so an expired OTP token must not stop the
// registration from completing. It's bound to the paid order's own notes
// instead (see finalizeRegistration).
router.post("/verify-payment", payment_controller_1.verifyPayment);
router.post("/verify-rental-payment", requireCustomer_1.requireCustomer, payment_controller_1.verifyRentalPayment);
router.post("/subscription/autopay/setup", requireCustomer_1.requireCustomer, payment_controller_1.setupAutopay);
router.post("/subscription/autopay/verify", requireCustomer_1.requireCustomer, payment_controller_1.verifyAutopaySetup);
exports.default = router;
//# sourceMappingURL=payment.routes.js.map