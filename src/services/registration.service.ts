import { prisma } from "../config/prisma";
import { razorpay } from "../config/razorpay";
import { createInvoice } from "./invoice.service";
import { quoteForDraft } from "../utils/planPricing";

type FinalizeRegistrationResult =
  | { status: "already_finalized"; customer: Awaited<ReturnType<typeof prisma.customer.findFirst>>; invoiceId: string | null }
  | { status: "draft_not_found" }
  | { status: "order_mismatch" }
  | { status: "incomplete" }
  | { status: "mobile_conflict" }
  | { status: "email_conflict" }
  | { status: "created"; customer: Awaited<ReturnType<typeof prisma.customer.create>>; invoiceId: string };

// This is where a Draft actually becomes a Customer. Two independent paths
// can call this for the same payment — the customer's browser (verifyPayment,
// right after Razorpay's checkout callback) and the order.paid webhook
// (server-to-server, so it still lands even if the browser closes/loses
// connection right after paying). Whichever runs first does the real work;
// the other just reports back the same result instead of erroring or
// double-creating the customer.
export async function finalizeRegistration(
  draftId: string,
  razorpayOrderId: string,
  razorpayPaymentId: string
): Promise<FinalizeRegistrationResult> {
  const existingByOrder = await prisma.customer.findFirst({ where: { razorpayOrderId } });
  if (existingByOrder) {
    const invoice = await prisma.invoice.findFirst({
      where: { customerId: existingByOrder.id, type: "SECURITY_DEPOSIT" },
      orderBy: { createdAt: "desc" }
    });
    return { status: "already_finalized", customer: existingByOrder, invoiceId: invoice?.id ?? null };
  }

  const draft = await prisma.customerDraft.findUnique({ where: { id: draftId } });
  if (!draft) {
    return { status: "draft_not_found" };
  }
  if (!draft.fullName || !draft.mobileNumber || !draft.email || !draft.addressLine1 || !draft.city || !draft.state || !draft.pincode || !draft.planDuration || !draft.houseType) {
    return { status: "incomplete" };
  }

  // The paid order must have been created for THIS draft. Without this, one
  // payment could be used to register a different draft.
  const order = await razorpay.orders.fetch(razorpayOrderId);
  const notes = (order.notes ?? {}) as Record<string, string | undefined>;
  if (notes.draftId !== draftId) {
    console.error(`[registration] order ${razorpayOrderId} does not match draft ${draftId}`);
    return { status: "order_mismatch" };
  }

  // Lock in the terms this order was created with, so changing the draft's
  // plan after paying has no effect.
  const deposit = Number(order.amount) / 100;
  let monthlyRent = Number(notes.monthlyRent);
  let planDuration = Number(notes.planDuration) || draft.planDuration;
  let specialPlanName = notes.specialPlanName ?? null;
  let firstMonthRent = Number(notes.firstMonthRent) || null;
  if (!monthlyRent) {
    // An order created before its terms were stored on it: use the current
    // price, but only if it matches the deposit that was paid.
    const plan = await quoteForDraft(draft, { includeEnded: true });
    if (!plan || plan.securityDeposit !== deposit) {
      console.error(`[registration] order ${razorpayOrderId} amount does not match draft ${draftId}`);
      return { status: "order_mismatch" };
    }
    monthlyRent = plan.monthlyRent;
    planDuration = plan.planDuration;
    specialPlanName = plan.specialPlanName;
    firstMonthRent = plan.firstMonthRent;
  }

  const existingByMobile = await prisma.customer.findUnique({ where: { mobileNumber: draft.mobileNumber } });
  if (existingByMobile) {
    return { status: "mobile_conflict" };
  }

  // Belt-and-braces re-check: the draft-save step already rejects an email
  // that belongs to an existing Customer, but a draft created before that
  // check existed (or one that's simply been sitting around since) could
  // still reach here with a stale conflicting email — better to catch it
  // before payment than to let customer.create() throw after the money's
  // already moved.
  const existingByEmail = await prisma.customer.findUnique({ where: { email: draft.email } });
  if (existingByEmail) {
    return { status: "email_conflict" };
  }

  // Opportunistic — only present when the customer paid via UPI, and this
  // must never block registration if Razorpay's API hiccups (the payment
  // itself was already verified by the caller's signature check).
  let customerUpiVpa: string | undefined;
  try {
    const payment = await razorpay.payments.fetch(razorpayPaymentId);
    if (payment.method === "upi" && typeof (payment as any).vpa === "string") {
      customerUpiVpa = (payment as any).vpa;
    }
  } catch {
    // Not fatal — the admin can still type the UPI ID in manually later.
  }

  const customer = await prisma.customer.create({
    data: {
      fullName: draft.fullName,
      mobileNumber: draft.mobileNumber,
      email: draft.email,
      addressLine1: draft.addressLine1,
      addressLine2: draft.addressLine2,
      city: draft.city,
      state: draft.state,
      pincode: draft.pincode,
      planDuration,
      specialPlanName,
      firstMonthRent,
      securityDepositAmount: deposit,
      rentalAmount: monthlyRent,
      houseType: draft.houseType,
      aadharFrontImageUrl: draft.aadharFrontImageUrl,
      aadharBackImageUrl: draft.aadharBackImageUrl,
      panFrontImageUrl: draft.panFrontImageUrl,
      panBackImageUrl: draft.panBackImageUrl,
      residenceDocUrl: draft.residenceDocUrl,
      residenceDocType: draft.residenceDocType,
      paymentStatus: "COMPLETED",
      razorpayOrderId,
      razorpayPaymentId,
      customerUpiVpa
    }
  });

  // The draft has now become a real customer, so it must not keep lingering
  // around as a separate "incomplete registration". If the other path (client
  // or webhook) already deleted it in the race, that's fine — nothing to do.
  await prisma.customerDraft.delete({ where: { id: draftId } }).catch(() => {});

  const invoice = await createInvoice({
    type: "SECURITY_DEPOSIT",
    customerId: customer.id,
    productType: "Refundable Security Deposit",
    amount: deposit,
    paymentMethod: "Razorpay",
    transactionId: razorpayPaymentId,
    status: "FUNDED"
  });

  return { status: "created", customer, invoiceId: invoice.id };
}
