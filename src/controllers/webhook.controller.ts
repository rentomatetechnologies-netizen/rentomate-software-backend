import { Request, Response } from "express";
import crypto from "crypto";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { handleRazorpayEvent } from "../services/razorpayEvents.service";

// Razorpay sends a unique id per event in this header, unchanged on retries.
// The body hash is a stand-in should it ever be missing.
function webhookEventId(req: Request, rawBody: Buffer): string {
  const header = req.headers["x-razorpay-event-id"];
  return typeof header === "string" && header ? header : crypto.createHash("sha256").update(rawBody).digest("hex");
}

// Razorpay calls this with the raw request body (see app.ts, which mounts
// this route with express.raw() ahead of the global express.json()) so the
// HMAC signature can be verified against the exact bytes Razorpay signed.
export async function razorpayWebhook(req: Request, res: Response): Promise<any> {
  const signature = req.headers["x-razorpay-signature"] as string | undefined;
  const rawBody = req.body as Buffer;

  if (!signature) {
    return res.status(400).json({ success: false, message: "Missing signature" });
  }

  const expectedSignature = crypto
    .createHmac("sha256", env.razorpay.webhookSecret)
    .update(rawBody)
    .digest("hex");

  if (signature !== expectedSignature) {
    return res.status(400).json({ success: false, message: "Invalid signature" });
  }

  const payload = JSON.parse(rawBody.toString("utf8"));

  const eventId = webhookEventId(req, rawBody);
  const eventType = String(payload.event);

  const existing = await prisma.razorpayWebhookEvent.findUnique({ where: { eventId } });
  if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) {
    return res.json({ success: true, message: "Duplicate event skipped" });
  }

  // Logged before processing, so an event that crashes a handler is still on
  // record along with its error.
  await prisma.razorpayWebhookEvent.upsert({
    where: { eventId },
    update: { status: "RECEIVED", attempts: { increment: 1 } },
    create: { eventId, eventType, payload, status: "RECEIVED" }
  });

  try {
    const handled = await handleRazorpayEvent(payload);
    await prisma.razorpayWebhookEvent.update({
      where: { eventId },
      data: { status: handled ? "PROCESSED" : "IGNORED", error: null, processedAt: new Date() }
    });
    res.json({ success: true });
  } catch (error: any) {
    console.error(`[webhook] ${eventType} (${eventId}) failed`, error);
    await prisma.razorpayWebhookEvent.update({
      where: { eventId },
      data: { status: "FAILED", error: String(error?.message ?? error), processedAt: new Date() }
    });
    // A non-2xx response is what makes Razorpay deliver the event again.
    res.status(500).json({ success: false, message: "Event processing failed" });
  }
}

export async function razorpayxWebhook(req: Request, res: Response): Promise<any> {
  if (!env.razorpay.webhookSecretX) {
    return res.status(503).json({ success: false, message: "RazorpayX payouts are not configured on this server" });
  }

  const signature = req.headers["x-razorpay-signature"] as string | undefined;
  const rawBody = req.body as Buffer;

  if (!signature) {
    return res.status(400).json({ success: false, message: "Missing signature" });
  }

  const expectedSignature = crypto
    .createHmac("sha256", env.razorpay.webhookSecretX)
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
    const existingEvent = await prisma.razorpayWebhookEvent.findUnique({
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
  } else if (razorpayStatus === "reversed") {
    internalStatus = "REVERSED";
  } else if (razorpayStatus === "failed") {
    internalStatus = "FAILED";
  } else if (razorpayStatus === "rejected") {
    internalStatus = "REJECTED";
  } else if (razorpayStatus === "queued") {
    internalStatus = "QUEUED";
  } else if (razorpayStatus === "pending") {
    internalStatus = "PENDING";
  } else if (razorpayStatus === "cancelled") {
    internalStatus = "CANCELLED";
  }

  const transaction = await prisma.moneyTransaction.findUnique({
    where: { razorpayPayoutId: payoutId }
  });

  if (transaction) {
    await prisma.moneyTransaction.update({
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
    await prisma.razorpayWebhookEvent.create({
      data: {
        eventId,
        eventType,
        payoutId,
      }
    });
  }

  res.json({ success: true });
}
