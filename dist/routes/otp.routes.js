"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const otp_controller_1 = require("../controllers/otp.controller");
const rateLimit_1 = require("../middlewares/rateLimit");
const router = (0, express_1.Router)();
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;
// Every send-otp is a paid SMS — cap it per number (stops SMS bombing a
// victim) and per IP (stops one client cycling through numbers).
router.post("/send-otp", (0, rateLimit_1.rateLimit)({ windowMs: FIFTEEN_MINUTES, max: 5, key: (0, rateLimit_1.byMobile)("send-otp"), message: "Too many OTP requests for this number. Please try again later." }), (0, rateLimit_1.rateLimit)({ windowMs: ONE_HOUR, max: 30, key: (0, rateLimit_1.byIp)("send-otp"), message: "Too many OTP requests. Please try again later." }), otp_controller_1.sendOtp);
router.post("/verify-otp", (0, rateLimit_1.rateLimit)({ windowMs: FIFTEEN_MINUTES, max: 10, key: (0, rateLimit_1.byMobile)("verify-otp"), message: "Too many attempts. Please request a new OTP later." }), (0, rateLimit_1.rateLimit)({ windowMs: FIFTEEN_MINUTES, max: 50, key: (0, rateLimit_1.byIp)("verify-otp"), message: "Too many attempts. Please try again later." }), otp_controller_1.verifyOtp);
exports.default = router;
//# sourceMappingURL=otp.routes.js.map