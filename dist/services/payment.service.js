"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyRazorpaySignature = verifyRazorpaySignature;
exports.verifyRazorpaySubscriptionSignature = verifyRazorpaySubscriptionSignature;
const crypto_1 = __importDefault(require("crypto"));
const env_1 = require("../config/env");
// Constant-time comparison so the expected signature can't be recovered
// byte-by-byte from response timing.
function signaturesMatch(received, expected) {
    if (typeof received !== "string")
        return false;
    const a = Buffer.from(received, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && crypto_1.default.timingSafeEqual(a, b);
}
function verifyRazorpaySignature(orderId, paymentId, signature) {
    if (!orderId || !paymentId)
        return false;
    const expectedSignature = crypto_1.default
        .createHmac("sha256", env_1.env.razorpay.keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");
    return signaturesMatch(signature, expectedSignature);
}
// Subscription (autopay mandate) checkout uses a different signature formula
// than one-time orders: paymentId|subscriptionId instead of orderId|paymentId.
function verifyRazorpaySubscriptionSignature(subscriptionId, paymentId, signature) {
    if (!subscriptionId || !paymentId)
        return false;
    const expectedSignature = crypto_1.default
        .createHmac("sha256", env_1.env.razorpay.keySecret)
        .update(`${paymentId}|${subscriptionId}`)
        .digest("hex");
    return signaturesMatch(signature, expectedSignature);
}
//# sourceMappingURL=payment.service.js.map