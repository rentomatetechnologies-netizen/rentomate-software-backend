"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleRazorpayEvent = handleRazorpayEvent;
const prisma_1 = require("../config/prisma");
const razorpay_1 = require("../config/razorpay");
const planPricing_1 = require("../utils/planPricing");
const paymentLink_service_1 = require("./paymentLink.service");
const registration_service_1 = require("./registration.service");
const autopay_service_1 = require("./autopay.service");
const paymentAlert_service_1 = require("./paymentAlert.service");
const entity = (payload, name) => payload.payload?.[name]?.entity;
// Covers both kinds of order the site creates. This is the server-to-server
// confirmation, so a payment still counts if the customer's browser closes
// before it can call /verify-payment or /verify-rental-payment.
const onOrderPaid = async (payload, eventAt) => {
    const order = entity(payload, "order");
    const payment = entity(payload, "payment");
    if (!order?.id || !payment?.id)
        return;
    await (0, paymentAlert_service_1.resolveAlerts)("PAYMENT_FAILED", order.id);
    const { draftId, customerId, rentalPlanDuration } = order.notes ?? {};
    if (draftId) {
        const result = await (0, registration_service_1.finalizeRegistration)(draftId, order.id, payment.id);
        if (result.status === "created" || result.status === "already_finalized")
            return;
        // The browser may have finished this same registration a moment ago.
        const recorded = await prisma_1.prisma.invoice.findFirst({ where: { transactionId: payment.id } });
        if (recorded)
            return;
        // Money was taken but no customer could be created.
        await (0, paymentAlert_service_1.recordAlert)({
            type: "UNMATCHED_PAYMENT",
            referenceId: payment.id,
            severity: "CRITICAL",
            title: "Deposit paid but registration not completed",
            detail: `Reason: ${result.status.replace(/_/g, " ")}. Add the customer manually or refund payment ${payment.id}.`,
            amountPaise: payment.amount,
            contact: payment.contact,
            eventAt
        });
        return;
    }
    if (customerId && rentalPlanDuration) {
        if (!(await prisma_1.prisma.customer.findUnique({ where: { id: customerId } }))) {
            await (0, paymentAlert_service_1.recordAlert)({
                type: "UNMATCHED_PAYMENT",
                referenceId: payment.id,
                severity: "CRITICAL",
                title: "Rent paid for a customer that no longer exists",
                detail: `Refund payment ${payment.id} or add the customer again.`,
                amountPaise: payment.amount,
                contact: payment.contact,
                eventAt
            });
            return;
        }
        await (0, autopay_service_1.activateRentalCycle)(customerId, {
            rentalPlanDuration: Number(rentalPlanDuration),
            rentalAmount: Number(order.amount) / 100,
            transactionId: payment.id,
            orderId: order.id,
            paymentMethod: "Razorpay"
        });
    }
};
const onPaymentLinkPaid = async (payload) => {
    const link = entity(payload, "payment_link");
    const payment = entity(payload, "payment");
    if (!link?.id)
        return;
    await (0, paymentAlert_service_1.resolveAlerts)("PAYMENT_FAILED", payment?.order_id);
    const record = await prisma_1.prisma.paymentLinkRequest.findUnique({ where: { razorpayPaymentLinkId: link.id } });
    if (record)
        await (0, paymentLink_service_1.markPaymentLinkPaid)(record.id, payment?.id ?? null);
};
const onPaymentLinkExpired = async (payload, eventAt) => {
    const link = entity(payload, "payment_link");
    if (!link?.id)
        return;
    const record = await prisma_1.prisma.paymentLinkRequest.findUnique({ where: { razorpayPaymentLinkId: link.id } });
    if (!record || record.status === "PAID")
        return;
    await prisma_1.prisma.paymentLinkRequest.updateMany({
        where: { id: record.id, status: "CREATED" },
        data: { status: "EXPIRED" }
    });
    await (0, paymentAlert_service_1.recordAlert)({
        type: "PAYMENT_LINK_EXPIRED",
        referenceId: link.id,
        severity: "INFO",
        title: "Payment link expired unpaid",
        detail: `${record.reason ?? "Payment link"}. Send a new link if the amount is still due.`,
        amountPaise: Math.round(Number(record.amount) * 100),
        customerId: record.customerId,
        eventAt
    });
};
const setAutopayStatus = (autopayStatus) => async (payload) => {
    const subscription = entity(payload, "subscription");
    if (!subscription?.id)
        return;
    await prisma_1.prisma.customer.updateMany({
        where: { razorpaySubscriptionId: subscription.id },
        data: { autopayStatus }
    });
};
const recordAutopayAlert = async (payload, eventAt, severity, title, detail) => {
    const subscription = entity(payload, "subscription");
    if (!subscription?.id)
        return;
    const customer = await prisma_1.prisma.customer.findUnique({ where: { razorpaySubscriptionId: subscription.id } });
    // Not one of our current mandates (e.g. replaced by a newer one).
    if (!customer)
        return;
    await (0, paymentAlert_service_1.recordAlert)({
        type: "AUTOPAY",
        referenceId: subscription.id,
        severity,
        title,
        detail,
        amountPaise: customer.rentalAmount ? customer.rentalAmount * 100 : null,
        customerId: customer.id,
        eventAt
    });
};
// autopayStatus is deliberately left alone: the mandate still exists and
// Razorpay is retrying. Marking it anything but ACTIVE would let the customer
// set up a second mandate and be charged twice.
const onSubscriptionPending = (payload, eventAt) => recordAutopayAlert(payload, eventAt, "WARNING", "Autopay rent charge failed", "Razorpay will retry automatically. Remind the customer to keep enough balance.");
const onSubscriptionHalted = async (payload, eventAt) => {
    await setAutopayStatus("FAILED")(payload, eventAt);
    await recordAutopayAlert(payload, eventAt, "CRITICAL", "Autopay stopped after repeated failures", "Collect this month's rent with a payment link, then ask the customer to set up autopay again.");
};
const onSubscriptionCharged = async (payload) => {
    const subscription = entity(payload, "subscription");
    const payment = entity(payload, "payment");
    if (!subscription?.id || !payment?.id)
        return;
    const customer = await prisma_1.prisma.customer.findUnique({ where: { razorpaySubscriptionId: subscription.id } });
    if (!customer)
        return;
    await prisma_1.prisma.customer.update({ where: { id: customer.id }, data: { autopayStatus: "ACTIVE" } });
    // This races the browser's own /subscription/autopay/verify call for the
    // same charge. Both go through activateRentalCycle, whose transactionId
    // check makes the second one a no-op.
    //
    // rentalPlanDuration comes from the subscription's notes (set in
    // createAutopaySubscription), falling back to the plan on file for
    // subscriptions created before that note existed.
    const rentalPlanDuration = Number(subscription.notes?.rentalPlanDuration) || customer.rentalPlanDuration || customer.planDuration;
    await (0, autopay_service_1.activateRentalCycle)(customer.id, {
        rentalPlanDuration,
        rentalAmount: Math.round((payment.amount ?? 0) / 100),
        transactionId: payment.id,
        paymentMethod: "Razorpay"
    });
    await (0, paymentAlert_service_1.resolveAlerts)("AUTOPAY", subscription.id);
    await (0, paymentAlert_service_1.resolveAlerts)("PAYMENT_FAILED", payment.order_id);
};
// The customer approved the mandate. Only matters for a discounted first
// month: its upfront payment isn't guaranteed to arrive as
// subscription.charged, so it is recorded here in case the browser closed
// before calling /subscription/autopay/verify. Any other mandate is charged
// immediately and handled by onSubscriptionCharged.
const onSubscriptionAuthenticated = async (payload) => {
    const subscription = entity(payload, "subscription");
    if (!subscription?.id)
        return;
    const customer = await prisma_1.prisma.customer.findUnique({ where: { razorpaySubscriptionId: subscription.id } });
    if (!customer || !(0, planPricing_1.isFirstMonthOfferDue)(customer))
        return;
    let paymentId = entity(payload, "payment")?.id;
    if (!paymentId) {
        const invoices = await razorpay_1.razorpay.invoices.all({ subscription_id: subscription.id });
        paymentId = invoices.items?.find((i) => i.status === "paid" && i.payment_id)?.payment_id;
    }
    // Fail so Razorpay retries, rather than losing the payment.
    if (!paymentId)
        throw new Error(`No upfront payment found yet for subscription ${subscription.id}`);
    await prisma_1.prisma.customer.update({ where: { id: customer.id }, data: { autopayStatus: "ACTIVE" } });
    await (0, autopay_service_1.activateRentalCycle)(customer.id, {
        rentalPlanDuration: Number(subscription.notes?.rentalPlanDuration) || customer.planDuration,
        rentalAmount: customer.firstMonthRent,
        transactionId: paymentId,
        paymentMethod: "Razorpay"
    });
};
const onPaymentFailed = async (payload, eventAt) => {
    const payment = entity(payload, "payment");
    if (!payment?.id)
        return;
    // Customers often fail once and succeed on the next try. Skip the alert if
    // that order has already gone through.
    if (payment.order_id && (await prisma_1.prisma.customer.findFirst({ where: { razorpayOrderId: payment.order_id } })))
        return;
    await (0, paymentAlert_service_1.recordAlert)({
        type: "PAYMENT_FAILED",
        referenceId: payment.order_id ?? payment.id,
        severity: "INFO",
        title: "Payment failed",
        detail: payment.error_description || payment.error_reason || "No reason given by Razorpay.",
        amountPaise: payment.amount,
        contact: payment.contact,
        eventAt
    });
};
const onRefundProcessed = async (payload, eventAt) => {
    const refund = entity(payload, "refund");
    if (!refund?.id)
        return;
    await (0, paymentAlert_service_1.recordAlert)({
        type: "REFUND",
        referenceId: refund.id,
        severity: "INFO",
        title: "Refund completed",
        detail: `Refund ${refund.id}`,
        amountPaise: refund.amount,
        customerId: refund.notes?.customerId,
        paymentId: refund.payment_id,
        eventAt,
        resolved: true
    });
};
const onRefundFailed = async (payload, eventAt) => {
    const refund = entity(payload, "refund");
    if (!refund?.id)
        return;
    // A plan-change refund that hasn't been applied yet: release it so the
    // admin can retry, instead of the plan change going through unrefunded.
    await prisma_1.prisma.customer.updateMany({
        where: { planChangeRazorpayRefundId: refund.id },
        data: { planChangeRefundStatus: "REFUND_FAILED", planChangeRazorpayRefundId: null }
    });
    await (0, paymentAlert_service_1.recordAlert)({
        type: "REFUND",
        referenceId: refund.id,
        severity: "CRITICAL",
        title: "Refund failed",
        detail: `The customer has not received this money. Retry the refund or pay them another way. Refund ${refund.id}`,
        amountPaise: refund.amount,
        customerId: refund.notes?.customerId,
        paymentId: refund.payment_id,
        eventAt
    });
};
const onDispute = (title, advice, resolved = false) => async (payload, eventAt) => {
    const dispute = entity(payload, "dispute");
    if (!dispute?.id)
        return;
    const respondBy = !resolved && dispute.respond_by
        ? ` Respond by ${new Date(dispute.respond_by * 1000).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}.`
        : "";
    await (0, paymentAlert_service_1.recordAlert)({
        type: "DISPUTE",
        referenceId: dispute.id,
        severity: resolved ? "INFO" : "CRITICAL",
        title,
        detail: `${advice}${respondBy}${dispute.reason_code ? ` Reason: ${String(dispute.reason_code).replace(/_/g, " ")}.` : ""}`,
        amountPaise: dispute.amount,
        paymentId: dispute.payment_id,
        contact: entity(payload, "payment")?.contact,
        eventAt,
        resolved
    });
};
const HANDLERS = {
    "order.paid": onOrderPaid,
    "payment_link.paid": onPaymentLinkPaid,
    "payment_link.expired": onPaymentLinkExpired,
    "payment.failed": onPaymentFailed,
    "subscription.authenticated": onSubscriptionAuthenticated,
    "subscription.activated": setAutopayStatus("ACTIVE"),
    "subscription.charged": onSubscriptionCharged,
    "subscription.pending": onSubscriptionPending,
    "subscription.halted": onSubscriptionHalted,
    "subscription.paused": setAutopayStatus("PAUSED"),
    "subscription.resumed": setAutopayStatus("ACTIVE"),
    "subscription.cancelled": setAutopayStatus("CANCELLED"),
    "subscription.completed": setAutopayStatus("CANCELLED"),
    "refund.processed": onRefundProcessed,
    "refund.failed": onRefundFailed,
    "payment.dispute.created": onDispute("New payment dispute", "Review it in the Razorpay dashboard."),
    "payment.dispute.action_required": onDispute("Dispute needs your response", "Upload evidence in the Razorpay dashboard."),
    "payment.dispute.won": onDispute("Dispute won", "You keep the money.", true),
    "payment.dispute.lost": onDispute("Dispute lost", "The amount has been returned to the customer.")
};
// Returns false when there is no handler for this event (it is still logged).
async function handleRazorpayEvent(payload) {
    const handler = Object.hasOwn(HANDLERS, payload.event) ? HANDLERS[payload.event] : undefined;
    if (!handler)
        return false;
    await handler(payload, payload.created_at ? new Date(payload.created_at * 1000) : new Date());
    return true;
}
//# sourceMappingURL=razorpayEvents.service.js.map