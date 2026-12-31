"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOrder = createOrder;
exports.verifyPayment = verifyPayment;
exports.verifyRentalPayment = verifyRentalPayment;
exports.setupAutopay = setupAutopay;
exports.verifyAutopaySetup = verifyAutopaySetup;
const prisma_1 = require("../config/prisma");
const razorpay_1 = require("../config/razorpay");
const payment_service_1 = require("../services/payment.service");
const autopay_service_1 = require("../services/autopay.service");
const registration_service_1 = require("../services/registration.service");
const planPricing_1 = require("../utils/planPricing");
const requireCustomer_1 = require("../middlewares/requireCustomer");
const customer_controller_1 = require("./customer.controller");
// The amount is never taken from the client — it's a financial document
// (deposit or rent), so it's derived here from the plan duration via
// planPricing.ts, the one place those prices are read. Two callers today:
// the registration flow (draftId — deposit, priced off the draft's chosen
// plan) and the rent-payment flow (customerId — monthly rent, priced off the
// customer's own plan, not a plan length the browser picks).
//
// The order's notes are built here too (never copied from the request), and
// the verify endpoints check against them, so a payment made for one
// draft/customer/plan can't be replayed to credit a different one.
async function createOrder(req, res) {
    try {
        const { notes, customerId } = req.body;
        const draftId = req.body.draftId ?? notes?.draftId;
        let amount;
        let orderNotes;
        if (draftId) {
            const draft = await prisma_1.prisma.customerDraft.findUnique({ where: { id: String(draftId) } });
            if (!draft || !draft.planDuration || !(0, requireCustomer_1.ownsMobile)(res, draft.mobileNumber)) {
                return res.status(400).json({ success: false, message: "Registration draft not found or incomplete" });
            }
            // The form says which variant it is showing, so a customer is never
            // charged a price other than the one on their screen.
            const { specialPlanId } = req.body;
            if (typeof specialPlanId === "string" && (specialPlanId || null) !== draft.specialPlanId) {
                draft.specialPlanId = specialPlanId || null;
                await prisma_1.prisma.customerDraft.update({ where: { id: draft.id }, data: { specialPlanId: draft.specialPlanId } });
            }
            const plan = await (0, planPricing_1.quoteForDraft)(draft);
            if (!plan) {
                return res.status(400).json({ success: false, code: "OFFER_ENDED", message: "This special offer has ended. The regular price now applies." });
            }
            amount = plan.securityDeposit;
            // The terms quoted at this moment, so finalizeRegistration locks in the
            // same figures even if prices change before the payment lands. Notes sent
            // by the browser are never copied here, since these set the rent.
            orderNotes = {
                purpose: "REGISTRATION",
                draftId: draft.id,
                planDuration: String(plan.planDuration),
                monthlyRent: String(plan.monthlyRent),
                ...(plan.specialPlanName ? { specialPlanName: plan.specialPlanName } : {}),
                ...(plan.firstMonthRent !== null ? { firstMonthRent: String(plan.firstMonthRent) } : {})
            };
        }
        else if (customerId) {
            const customer = await (0, customer_controller_1.findOwnedCustomer)(res, customerId);
            if (!customer) {
                return res.status(404).json({ success: false, message: "Customer not found" });
            }
            const rentalPlanDuration = customer.planDuration;
            amount = await (0, planPricing_1.rentDueNow)(customer, rentalPlanDuration);
            // Lets the order.paid webhook record this rent even if the browser
            // never reports back.
            orderNotes = { purpose: "RENT", customerId: customer.id, rentalPlanDuration: String(rentalPlanDuration) };
        }
        else {
            return res.status(400).json({ success: false, message: "draftId or customerId is required" });
        }
        const options = {
            amount: amount * 100, // amount in smallest currency unit (paise)
            currency: "INR",
            receipt: `receipt_order_${Date.now()}`,
            // Attached so the order.paid webhook can identify what this order was
            // for (e.g. { draftId }) without depending on the customer's browser
            // to report back — see webhook.controller.ts.
            notes: orderNotes
        };
        const order = await razorpay_1.razorpay.orders.create(options);
        res.json({ success: true, order });
    }
    catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
}
// This is where a Draft actually becomes a Customer. Registration itself
// (customer.controller.register) only ever writes a Draft; nothing shows up
// under Customers until the security-deposit payment is verified here. If
// the signature is invalid (payment failed/cancelled/tampered), the Draft is
// left untouched so the person can be followed up with or retry later.
//
// finalizeRegistration is idempotent and shared with the order.paid webhook
// (webhook.controller.ts) — if that already finished this same payment
// (e.g. the customer's browser closed right after paying), this just reports
// back the same customer/invoice instead of erroring or double-creating.
async function verifyPayment(req, res) {
    try {
        const { draftId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        const isValid = (0, payment_service_1.verifyRazorpaySignature)(razorpay_order_id, razorpay_payment_id, razorpay_signature);
        if (!isValid) {
            return res.status(400).json({ success: false, message: "Invalid signature sent!" });
        }
        if (!draftId) {
            return res.status(400).json({ success: false, message: "draftId is required" });
        }
        const result = await (0, registration_service_1.finalizeRegistration)(draftId, razorpay_order_id, razorpay_payment_id);
        if (result.status === "draft_not_found") {
            return res.status(404).json({ success: false, message: "Registration draft not found. Please fill the form again." });
        }
        if (result.status === "order_mismatch") {
            return res.status(400).json({ success: false, message: "This payment does not match your registration. Please contact support." });
        }
        if (result.status === "incomplete") {
            return res.status(400).json({ success: false, message: "Registration details are incomplete." });
        }
        if (result.status === "mobile_conflict") {
            return res.status(400).json({ success: false, message: "A customer with this mobile number is already registered." });
        }
        if (result.status === "email_conflict") {
            return res.status(400).json({ success: false, message: "A customer with this email is already registered." });
        }
        return res.json({
            success: true,
            message: "Payment verified successfully",
            customerId: result.customer.id,
            invoiceId: result.invoiceId ?? undefined
        });
    }
    catch (error) {
        if (error.code === 'P2002') {
            return res.status(400).json({ success: false, message: "A customer with this mobile number or email is already registered." });
        }
        res.status(500).json({ success: false, error: error.message });
    }
}
async function verifyRentalPayment(req, res) {
    try {
        const { customerId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        const isValid = (0, payment_service_1.verifyRazorpaySignature)(razorpay_order_id, razorpay_payment_id, razorpay_signature);
        if (!isValid) {
            return res.status(400).json({ success: false, message: "Invalid signature sent!" });
        }
        const customer = await (0, customer_controller_1.findOwnedCustomer)(res, customerId);
        if (!customer) {
            return res.status(404).json({ success: false, message: "Customer not found" });
        }
        // The plan and customer this payment counts for come from the order
        // createOrder made (read back from Razorpay), never from this request —
        // so a cheaper plan's payment can't be claimed as another plan's rent,
        // nor one customer's payment credited to someone else.
        const order = await razorpay_1.razorpay.orders.fetch(razorpay_order_id);
        const orderNotes = (order.notes ?? {});
        const rentalPlanDuration = Number(orderNotes.rentalPlanDuration);
        if (orderNotes.customerId !== customer.id || !rentalPlanDuration) {
            return res.status(400).json({ success: false, message: "This payment does not match your account. Please contact support." });
        }
        // A valid signature only proves this order_id/payment_id pair genuinely
        // came from Razorpay — it does NOT prove the payment was captured.
        // Razorpay's checkout can call this success path in states its own
        // backend later resolves as failed (a known gap for UPI intent, where
        // the bank's confirmation can arrive late or never) — see the "delay in
        // response from the UPI app" failure reason. Confirming status here
        // directly against Razorpay's API is what actually stops a failed
        // payment from producing a receipt.
        const payment = await razorpay_1.razorpay.payments.fetch(razorpay_payment_id);
        if (payment.status !== "captured") {
            return res.status(400).json({ success: false, message: `Payment not captured (status: ${payment.status}). No receipt was created.` });
        }
        const { invoice } = await (0, autopay_service_1.activateRentalCycle)(customer.id, {
            rentalPlanDuration,
            // What this order actually charged, not today's price.
            rentalAmount: Number(order.amount) / 100,
            transactionId: razorpay_payment_id,
            orderId: razorpay_order_id,
            paymentMethod: "Razorpay"
        });
        return res.json({ success: true, message: "Rental Payment verified successfully", invoiceId: invoice.id });
    }
    catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
}
// Step 1 of setting up rent autopay: creates the Razorpay Plan + Subscription
// for this customer's rental plan and returns the subscription id, so
// the frontend can open Razorpay Checkout in subscription mode (the customer
// authorizes the mandate via GPay/PhonePe/Paytm/any UPI app, card, or NACH).
async function setupAutopay(req, res) {
    try {
        const { customerId } = req.body;
        const customer = await (0, customer_controller_1.findOwnedCustomer)(res, customerId);
        if (!customer) {
            return res.status(404).json({ success: false, message: "Customer not found" });
        }
        // Priced off the customer's own plan, not a plan length sent by the browser.
        const subscription = await (0, autopay_service_1.createAutopaySubscription)(customer.id, customer.planDuration);
        res.json({ success: true, subscriptionId: subscription.id });
    }
    catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
}
// Step 2: called once the customer authorizes the mandate in Razorpay
// Checkout. This first authorization charge activates the subscription the
// same way a manual rental payment does (activateRentalCycle) — every charge
// after this one arrives automatically via the subscription.charged webhook.
async function verifyAutopaySetup(req, res) {
    try {
        const { customerId, razorpay_payment_id, razorpay_subscription_id, razorpay_signature } = req.body;
        const isValid = (0, payment_service_1.verifyRazorpaySubscriptionSignature)(razorpay_subscription_id, razorpay_payment_id, razorpay_signature);
        if (!isValid) {
            return res.status(400).json({ success: false, message: "Invalid signature sent!" });
        }
        const customer = await (0, customer_controller_1.findOwnedCustomer)(res, customerId);
        if (!customer) {
            return res.status(404).json({ success: false, message: "Customer not found" });
        }
        // The subscription must be the one setupAutopay created for THIS
        // customer — otherwise a mandate payment could be replayed onto another
        // account, or reused to extend the same account more than once.
        if (!customer.razorpaySubscriptionId || customer.razorpaySubscriptionId !== razorpay_subscription_id) {
            return res.status(400).json({ success: false, message: "This autopay mandate does not match your account." });
        }
        const subscription = await razorpay_1.razorpay.subscriptions.fetch(razorpay_subscription_id);
        const subNotes = (subscription.notes ?? {});
        const rentalPlanDuration = Number(subNotes.rentalPlanDuration) || customer.planDuration;
        await prisma_1.prisma.customer.update({
            where: { id: customer.id },
            data: { autopayStatus: "ACTIVE" }
        });
        const { invoice } = await (0, autopay_service_1.activateRentalCycle)(customer.id, {
            rentalPlanDuration,
            rentalAmount: await (0, planPricing_1.rentDueNow)(customer, rentalPlanDuration),
            transactionId: razorpay_payment_id,
            paymentMethod: "Razorpay"
        });
        return res.json({ success: true, message: "Autopay set up successfully", invoiceId: invoice.id });
    }
    catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
}
//# sourceMappingURL=payment.controller.js.map