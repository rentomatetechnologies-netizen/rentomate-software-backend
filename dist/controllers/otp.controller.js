"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendOtp = sendOtp;
exports.verifyOtp = verifyOtp;
const twilio_1 = require("../config/twilio");
const env_1 = require("../config/env");
const requireCustomer_1 = require("../middlewares/requireCustomer");
// Only Indian mobile numbers are ever used by the app. Rejecting anything else
// stops the OTP endpoint from being abused to send paid SMS to arbitrary
// (e.g. premium-rate international) numbers.
const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;
async function sendOtp(req, res) {
    const { mobileNumber } = req.body;
    if (typeof mobileNumber !== "string" || !INDIAN_MOBILE.test(mobileNumber)) {
        return res.status(400).json({
            success: false,
            message: "Please enter a valid 10-digit Indian mobile number.",
        });
    }
    try {
        const verification = await twilio_1.twilioClient.verify.v2
            .services(env_1.env.twilio.verifyServiceSid)
            .verifications.create({
            to: mobileNumber,
            channel: "sms",
        });
        return res.json({
            success: true,
            status: verification.status,
        });
    }
    catch (error) {
        console.error("❌ Twilio OTP ERROR");
        console.error("Message:", error?.message);
        console.error("Code:", error?.code);
        console.error("Status:", error?.status);
        console.error("More info:", error?.moreInfo);
        // Provider error details stay in the server log, not the response.
        return res.status(500).json({
            success: false,
            message: "Failed to send OTP. Please try again.",
        });
    }
}
async function verifyOtp(req, res) {
    const { mobileNumber, code } = req.body;
    if (typeof mobileNumber !== "string" || !INDIAN_MOBILE.test(mobileNumber) || typeof code !== "string" || !/^\d{4,8}$/.test(code)) {
        return res.status(400).json({
            success: false,
            message: "A valid mobile number and numeric OTP are required",
        });
    }
    try {
        const verificationCheck = await twilio_1.twilioClient.verify.v2
            .services(env_1.env.twilio.verifyServiceSid)
            .verificationChecks.create({
            to: mobileNumber,
            code,
        });
        if (verificationCheck.status === "approved") {
            // Proof of OTP for every later customer call (see requireCustomer).
            return res.json({
                success: true,
                verified: true,
                token: (0, requireCustomer_1.signCustomerToken)(mobileNumber),
            });
        }
        return res.status(400).json({
            success: false,
            verified: false,
            message: "Invalid OTP",
        });
    }
    catch (error) {
        console.error("❌ Twilio Verify OTP ERROR");
        console.error("Message:", error?.message);
        console.error("Code:", error?.code);
        console.error("Status:", error?.status);
        return res.status(500).json({
            success: false,
            message: "OTP verification failed. Please try again.",
        });
    }
}
//# sourceMappingURL=otp.controller.js.map