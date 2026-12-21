"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.razorpayWebhook = razorpayWebhook;
exports.razorpayxWebhook = razorpayxWebhook;
const crypto_1 = __importDefault(require("crypto"));
const prisma_1 = require("../config/prisma");
const env_1 = require("../config/env");
const razorpayEvents_service_1 = require("../services/razorpayEvents.service");
// Razorpay sends a unique id per event in this header, unchanged on retries.
// The body hash is a stand-in should it ever be missing.
function webhookEventId(req, rawBody) {
    const header = req.headers["x-razorpay-event-id"];
    return typeof header === "string" && header ? header : crypto_1.default.createHash("sha256").update(rawBody).digest("hex");
}
// Razorpay calls this with the raw request body (see app.ts, which mounts
// this route with express.raw() ahead of the global express.json()) so the
// HMAC signature can be verified against the exact bytes Razorpay signed.
async function razorpayWebhook(req, res) {
    const signature = req.headers["x-razorpay-signature"];
    const rawBody = req.body;
    if (!signature) {
        return res.status(400).json({ success: false, message: "Missing signature" });
    }
    const expectedSignature = crypto_1.default
        .createHmac("sha256", env_1.env.razorpay.webhookSecret)
        .update(rawBody)
        .digest("hex");
    if (signature !== expectedSignature) {
        return res.status(400).json({ success: false, message: "Invalid signature" });
    }
    const payload = JSON.parse(rawBody.toString("utf8"));
    const eventId = webhookEventId(req, rawBody);
    const eventType = String(payload.event);
    const existing = await prisma_1.prisma.razorpayWebhookEvent.findUnique({ where: { eventId } });
    if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) {
        return res.json({ success: true, message: "Duplicate event skipped" });
    }
    // Logged before processing, so an event that crashes a handler is still on
    // record along with its error.
    await prisma_1.prisma.razorpayWebhookEvent.upsert({
        where: { eventId },
        update: { status: "RECEIVED", attempts: { increment: 1 } },
        create: { eventId, eventType, payload, status: "RECEIVED" }
    });
    try {
        const handled = await (0, razorpayEvents_service_1.handleRazorpayEvent)(payload);
        await prisma_1.prisma.razorpayWebhookEvent.update({
            where: { eventId },
            data: { status: handled ? "PROCESSED" : "IGNORED", error: null, processedAt: new Date() }
        });
        res.json({ success: true });
    }
    catch (error) {
        console.error(`[webhook] ${eventType} (${eventId}) failed`, error);
        await prisma_1.prisma.razorpayWebhookEvent.update({
            where: { eventId },
            data: { status: "FAILED", error: String(error?.message ?? error), processedAt: new Date() }
        });
        // A non-2xx response is what makes Razorpay deliver the event again.
        res.status(500).json({ success: false, message: "Event processing failed" });
    }
}
async function razorpayxWebhook(req, res) {
    if (!env_1.env.razorpay.webhookSecretX) {
        return res.status(503).json({ success: false, message: "RazorpayX payouts are not configured on this server" });
    }
    const signature = req.headers["x-razorpay-signature"];
    const rawBody = req.body;
    if (!signature) {
        return res.status(400).json({ success: false, message: "Missing signature" });
    }
    const expectedSignature = crypto_1.default
        .createHmac("sha256", env_1.env.razorpay.webhookSecretX)
        .update(rawBody)
        .digest("hex");
    if (signature !== expectedSignature) {
        return res.status(400).json({ success: false, message: "Invalid signature" });
    }
    const payload = JSON.parse(rawBody.toString("utf8"));
    const eventId = webhookEventId(req, rawBody);
    const eventType = payload.event;
    // Deduplication check
    if (eventId) {
        const existingEvent = await prisma_1.prisma.razorpayWebhookEvent.findUnique({
            where: { eventId }
        });
        if (existingEvent) {
            return res.json({ success: true, message: "Duplicate event skipped" });
        }
    }
    const payoutEntity = payload.payload?.payout?.entity;
    if (!payoutEntity || !payoutEntity.id) {
        return res.status(400).json({ success: false, message: "Invalid payout payload" });
    }
    const payoutId = payoutEntity.id;
    const razorpayStatus = payoutEntity.status; // e.g. 'processed', 'reversed', 'failed', 'rejected', 'queued', 'pending'
    const utr = payoutEntity.utr || null;
    const failureReason = payoutEntity.failure_reason || null;
    const statusDetails = payoutEntity.status_details || {};
    const statusReason = statusDetails.reason || failureReason || null;
    const statusDescription = statusDetails.description || null;
    // Map RazorpayX status to internal MoneyTransaction status
    let internalStatus = "PROCESSING";
    if (razorpayStatus === "processed") {
        internalStatus = "SUCCESS";
    }
    else if (razorpayStatus === "reversed") {
        internalStatus = "REVERSED";
    }
    else if (razorpayStatus === "failed") {
        internalStatus = "FAILED";
    }
    else if (razorpayStatus === "rejected") {
        internalStatus = "REJECTED";
    }
    else if (razorpayStatus === "queued") {
        internalStatus = "QUEUED";
    }
    else if (razorpayStatus === "pending") {
        internalStatus = "PENDING";
    }
    else if (razorpayStatus === "cancelled") {
        internalStatus = "CANCELLED";
    }
    const transaction = await prisma_1.prisma.moneyTransaction.findUnique({
        where: { razorpayPayoutId: payoutId }
    });
    if (transaction) {
        await prisma_1.prisma.moneyTransaction.update({
            where: { id: transaction.id },
            data: {
                status: internalStatus,
                razorpayPayoutStatus: razorpayStatus,
                razorpayUtr: utr || transaction.razorpayUtr,
                razorpayStatusReason: statusReason || transaction.razorpayStatusReason,
                razorpayStatusDescription: statusDescription || transaction.razorpayStatusDescription
            }
        });
    }
    // Save webhook event to prevent duplicate processing
    if (eventId) {
        await prisma_1.prisma.razorpayWebhookEvent.create({
            data: {
                eventId,
                eventType,
                payoutId,
            }
        });
    }
    res.json({ success: true });
}
//# sourceMappingURL=webhook.controller.js.map