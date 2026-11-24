import crypto from "crypto";
import { env } from "../config/env";

// Constant-time comparison so the expected signature can't be recovered
// byte-by-byte from response timing.
function signaturesMatch(received: unknown, expected: string): boolean {
  if (typeof received !== "string") return false;
  const a = Buffer.from(received, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyRazorpaySignature(orderId: string, paymentId: string, signature: string): boolean {
  if (!orderId || !paymentId) return false;
  const expectedSignature = crypto
    .createHmac("sha256", env.razorpay.keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  return signaturesMatch(signature, expectedSignature);
}

// Subscription (autopay mandate) checkout uses a different signature formula
// than one-time orders: paymentId|subscriptionId instead of orderId|paymentId.
export function verifyRazorpaySubscriptionSignature(subscriptionId: string, paymentId: string, signature: string): boolean {
  if (!subscriptionId || !paymentId) return false;
  const expectedSignature = crypto
    .createHmac("sha256", env.razorpay.keySecret)
    .update(`${paymentId}|${subscriptionId}`)
    .digest("hex");

  return signaturesMatch(signature, expectedSignature);
}
