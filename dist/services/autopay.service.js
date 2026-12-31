"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activateRentalCycle = activateRentalCycle;
exports.createAutopaySubscription = createAutopaySubscription;
exports.cancelAutopay = cancelAutopay;
const prisma_1 = require("../config/prisma");
const razorpay_1 = require("../config/razorpay");
const invoice_service_1 = require("./invoice.service");
const billing_1 = require("../utils/billing");
const planPricing_1 = require("../utils/planPricing");
// Used by the one-time monthly rent payment (verifyRentalPayment) and the
// autopay recurring charges (subscription.charged webhook) — marks the
// subscription active, extends the rental period by one month, and records one
// RENTAL invoice.
//
// The browser and the webhook can report the same payment at the same instant,
// so the customer row is locked first: the second caller waits, then finds the
// invoice below and stops, instead of extending the rent by two months.
async function activateRentalCycle(customerId, input) {
    return prisma_1.prisma.$transaction(async (tx) => {
        await tx.$queryRaw `SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
        return recordRentalCycle(tx, customerId, input);
    });
}
async function recordRentalCycle(tx, customerId, input) {
    // Idempotent: a duplicate client call (retry, double-submit, or a race
    // between the checkout handler and a webhook) for the same Razorpay
    // payment must not record it — and therefore charge the customer's plan
    // dates/invoice — twice. Mirrors the same guard already used on the
    // subscription.charged webhook handler.
    const existingInvoice = await tx.invoice.findFirst({ where: { transactionId: input.transactionId } });
    if (existingInvoice) {
        const existingCustomer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
        return { customer: existingCustomer, invoice: existingInvoice };
    }
    const existingCustomer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
    // The discounted first month of a special plan. It must never become the
    // customer's ongoing rent.
    const isFirstMonthOffer = existingCustomer.firstMonthRent !== null &&
        input.rentalAmount === existingCustomer.firstMonthRent &&
        existingCustomer.rentalAmount !== null &&
        existingCustomer.rentalAmount > existingCustomer.firstMonthRent;
    // Paid twice, e.g. from two checkouts opened before the first went through.
    // Keep a receipt, but the discounted price only buys one month.
    if (isFirstMonthOffer && existingCustomer.planStartDate) {
        const invoice = await (0, invoice_service_1.createInvoice)({
            type: "RENTAL",
            customerId,
            productType: "Water Purifier",
            amount: input.rentalAmount,
            paymentMethod: input.paymentMethod,
            transactionId: input.transactionId,
            status: "FUNDED",
            reason: "First-month offer already used. This payment did not extend the rental period."
        }, tx);
        return { customer: existingCustomer, invoice };
    }
    const now = new Date();
    const isFirstActivation = !existingCustomer.planStartDate;
    let billingDay;
    let planStartDate;
    let planEndDate;
    let cycleStartDate;
    let cycleEndDate;
    let nextRentDueDate;
    let currentRentStartDate;
    if (isFirstActivation) {
        billingDay = now.getDate();
        planStartDate = now;
        planEndDate = (0, billing_1.addBillingMonths)(planStartDate, input.rentalPlanDuration, billingDay);
        cycleStartDate = now;
        nextRentDueDate = (0, billing_1.calculateNextBillingDate)(cycleStartDate, billingDay, "MONTHLY");
        cycleEndDate = new Date(nextRentDueDate);
        cycleEndDate.setDate(cycleEndDate.getDate() - 1);
        currentRentStartDate = cycleStartDate;
    }
    else {
        billingDay = existingCustomer.billingDay ?? existingCustomer.planStartDate?.getDate() ?? now.getDate();
        planStartDate = existingCustomer.planStartDate;
        planEndDate = existingCustomer.planEndDate;
        currentRentStartDate = existingCustomer.currentRentStartDate ?? existingCustomer.planStartDate ?? now;
        // For an existing active customer:
        // If nextRentDueDate is set, the new monthly coverage begins on nextRentDueDate
        // (i.e. the day immediately following currentRentEndDate).
        // This allows consecutive/advance payments to sequentially extend month-by-month.
        if (existingCustomer.nextRentDueDate) {
            cycleStartDate = new Date(existingCustomer.nextRentDueDate);
        }
        else if (existingCustomer.currentRentEndDate) {
            cycleStartDate = new Date(existingCustomer.currentRentEndDate);
            cycleStartDate.setDate(cycleStartDate.getDate() + 1);
        }
        else {
            cycleStartDate = now;
        }
        nextRentDueDate = (0, billing_1.calculateNextBillingDate)(cycleStartDate, billingDay, "MONTHLY");
        cycleEndDate = new Date(nextRentDueDate);
        cycleEndDate.setDate(cycleEndDate.getDate() - 1);
    }
    const customer = await tx.customer.update({
        where: { id: customerId },
        data: {
            rentalPlanDuration: input.rentalPlanDuration,
            rentalAmount: isFirstMonthOffer ? existingCustomer.rentalAmount : input.rentalAmount,
            subscriptionStatus: "ACTIVE",
            currentRentStartDate,
            currentRentEndDate: cycleEndDate,
            nextRentDueDate,
            billingDay,
            lastPaymentDate: now,
            razorpayPaymentId: input.transactionId,
            ...(isFirstActivation ? { planStartDate, planEndDate } : {}),
            ...(input.orderId ? { razorpayOrderId: input.orderId } : {})
        }
    });
    const invoice = await (0, invoice_service_1.createInvoice)({
        type: "RENTAL",
        customerId,
        productType: "Water Purifier",
        amount: input.rentalAmount,
        paymentMethod: input.paymentMethod,
        transactionId: input.transactionId,
        status: "FUNDED",
        rentStartDate: cycleStartDate,
        rentEndDate: cycleEndDate
    }, tx);
    return { customer, invoice };
}
// Creates a Razorpay Plan + Subscription for this customer's rent. The
// mandate is UPI-app-agnostic (GPay/PhonePe/Paytm/etc.) — Razorpay Checkout
// (or the subscription's own short_url authorization page) presents whatever
// the customer's bank supports. total_count=100 monthly cycles (~8 years)
// comfortably covers the 12/24-month committed plans plus the contract's
// month-to-month auto-renewal; a customer who somehow outlasts that would
// need a fresh mandate, which is an acceptable edge case for now.
//
// Always creates a brand-new subscription — a cancelled Razorpay mandate can
// never be turned back on, so "activate autopay again" after a return is
// always a fresh mandate, not a reactivation. The one thing this guards
// against is creating a SECOND mandate on top of one that's already ACTIVE;
// a stale PENDING (an earlier attempt that was abandoned before
// authorization) is left retryable on purpose — this just overwrites it.
async function createAutopaySubscription(customerId, rentalPlanDuration) {
    const customer = await prisma_1.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
        throw new Error("Customer not found");
    }
    if (customer.autopayStatus === "ACTIVE") {
        throw new Error("Autopay is already active for this customer");
    }
    const rentalAmount = await (0, planPricing_1.rentFor)(customer, rentalPlanDuration);
    const plan = await razorpay_1.razorpay.plans.create({
        period: "monthly",
        interval: 1,
        item: {
            name: `Rentomate Rental Autopay - ${rentalPlanDuration} Month Plan`,
            amount: rentalAmount * 100,
            currency: "INR"
        }
    });
    // Special plan with a discounted first month: collect the discount now, as
    // the upfront amount on the mandate, and start the full monthly charge one
    // month from today. The customer approves once; Razorpay does the rest.
    const now = new Date();
    const firstMonthOffer = (0, planPricing_1.isFirstMonthOfferDue)(customer)
        ? {
            start_at: Math.floor((0, billing_1.addBillingMonths)(now, 1, now.getDate()).getTime() / 1000),
            addons: [{ item: { name: "First month rent", amount: customer.firstMonthRent * 100, currency: "INR" } }]
        }
        : {};
    const subscription = await razorpay_1.razorpay.subscriptions.create({
        ...firstMonthOffer,
        plan_id: plan.id,
        customer_notify: 1,
        total_count: 100,
        // rentalPlanDuration is echoed back on every subscription.charged webhook
        // (see webhook.controller.ts) — that's a separate, faster delivery path
        // than the browser's own verify call, and has no other way to know which
        // plan this mandate is for.
        notes: { customerId, rentalPlanDuration: String(rentalPlanDuration) }
    });
    await prisma_1.prisma.customer.update({
        where: { id: customerId },
        data: {
            razorpayPlanId: plan.id,
            razorpaySubscriptionId: subscription.id,
            autopayStatus: "PENDING"
        }
    });
    return subscription;
}
// Cancels the customer's autopay mandate, if one exists. Safe to call even
// when there is none (e.g. a return request from a customer who never set
// up autopay) — it's a no-op in that case.
async function cancelAutopay(customerId) {
    const customer = await prisma_1.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer?.razorpaySubscriptionId)
        return;
    try {
        await razorpay_1.razorpay.subscriptions.cancel(customer.razorpaySubscriptionId);
    }
    catch (error) {
        // Already cancelled/expired on Razorpay's side — still clear our local
        // status so the dashboard doesn't keep showing it as active.
        if (error?.statusCode !== 400)
            throw error;
    }
    await prisma_1.prisma.customer.update({
        where: { id: customerId },
        data: { autopayStatus: "CANCELLED" }
    });
}
//# sourceMappingURL=autopay.service.js.map