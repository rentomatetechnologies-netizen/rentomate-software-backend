import { Router } from "express";
import { sendOtp, verifyOtp } from "../controllers/otp.controller";
import { rateLimit, byIp, byMobile } from "../middlewares/rateLimit";

const router = Router();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

// Every send-otp is a paid SMS — cap it per number (stops SMS bombing a
// victim) and per IP (stops one client cycling through numbers).
router.post(
  "/send-otp",
  rateLimit({ windowMs: FIFTEEN_MINUTES, max: 5, key: byMobile("send-otp"), message: "Too many OTP requests for this number. Please try again later." }),
  rateLimit({ windowMs: ONE_HOUR, max: 30, key: byIp("send-otp"), message: "Too many OTP requests. Please try again later." }),
  sendOtp
);
router.post(
  "/verify-otp",
  rateLimit({ windowMs: FIFTEEN_MINUTES, max: 10, key: byMobile("verify-otp"), message: "Too many attempts. Please request a new OTP later." }),
  rateLimit({ windowMs: FIFTEEN_MINUTES, max: 50, key: byIp("verify-otp"), message: "Too many attempts. Please try again later." }),
  verifyOtp
);

export default router;
