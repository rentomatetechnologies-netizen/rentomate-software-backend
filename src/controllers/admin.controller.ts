import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { razorpay } from "../config/razorpay";
import { twilioClient } from "../config/twilio";
import { processRenewals } from "../services/billing.service";
import { markPaymentLinkPaid, syncCustomerPaymentLinks } from "../services/paymentLink.service";
import { applyPlanChange } from "../services/planChange.service";
import { createInvoice } from "../services/invoice.service";
import { refundSecurityDeposit, refundPlanChangeDeposit } from "../services/refund.service";
import { depositHeldFor, getPlanPricing, isPlanDuration, PLAN_DURATION_ERROR, quoteForDraft } from "../utils/planPricing";
import { buildFileUrl } from "../utils/fileUrl";
import { ADMIN_TOKEN_AUDIENCE } from "../middlewares/requireAdmin";
import crypto from "crypto";

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function login(req: Request, res: Response): any {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required" });
  }

  // Both compared in constant time (hashing first evens out the lengths) and
  // both always evaluated, so response timing reveals nothing about which
  // part was wrong or how much of it matched.
  const emailOk = safeEqual(String(email), env.admin.email);
  const passwordOk = safeEqual(String(password), env.admin.password);
  if (!emailOk || !passwordOk) {
    return res.status(401).json({ success: false, message: "Invalid credentials" });
  }

  const token = jwt.sign({ email, role: "admin" }, env.admin.jwtSecret, {
    algorithm: "HS256",
    audience: ADMIN_TOKEN_AUDIENCE,
    expiresIn: "12h"
  });
  res.json({ success: true, token });
}

// Second contact number, stored as 10 digits. Accepts spaces, dashes and a
// leading +91 or 0; blank clears it.
function parseAlternateNumber(value: unknown, mobileNumber: string): { value: string | null; error?: string } {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!String(value ?? "").trim()) return { value: null };
  const number = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  if (number.length !== 10) return { value: null, error: "Alternate number must be 10 digits" };
  if (number === mobileNumber.replace(/\D/g, "").slice(-10)) {
    return { value: null, error: "Alternate number must be different from the mobile number" };
  }
  return { value: number };
}

// Builds a Prisma date-range filter for a `from`/`to` query pair (both
// optional, either can be omitted). Returns undefined entirely when neither
// is set, so callers can spread it into a `where` clause without adding an
// empty {gte: undefined, lte: undefined} object. `to` is treated as
// inclusive of the whole day. Days are India days (IST), whatever timezone the
// server runs in, so they match the dates shown in the dashboard.
function dateRangeFilter(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  if (!from && !to) return undefined;
  const filter: { gte?: Date; lte?: Date } = {};
  if (from) filter.gte = new Date(`${from}T00:00:00+05:30`);
  if (to) filter.lte = new Date(`${to}T23:59:59.999+05:30`);
  return filter;
}

// "Assets Received" has no single-query answer: it's the count of customers
// whose MOST RECENT MACHINE_RECEIVED_WAREHOUSE return-process event is
// COMPLETED. Fetches that step's events (small volume — one rental
// company's returns) and reduces to the latest per customer in JS, since
// Prisma has no "latest row per group" aggregate.
async function countAssetsReceived(range?: { gte?: Date; lte?: Date }): Promise<number> {
  const events = await prisma.returnProcessEvent.findMany({
    where: { step: "MACHINE_RECEIVED_WAREHOUSE" },
    orderBy: { createdAt: "desc" },
    select: { customerId: true, status: true, eventDate: true }
  });

  const latestByCustomer = new Map<string, { status: string; eventDate: Date }>();
  for (const event of events) {
    if (!latestByCustomer.has(event.customerId)) {
      latestByCustomer.set(event.customerId, { status: event.status, eventDate: event.eventDate });
    }
  }

  let count = 0;
  for (const { status, eventDate } of latestByCustomer.values()) {
    if (status !== "COMPLETED") continue;
    if (range?.gte && eventDate < range.gte) continue;
    if (range?.lte && eventDate > range.lte) continue;
    count += 1;
  }
  return count;
}

export async function getStats(req: Request, res: Response): Promise<any> {
  try {
    const { from, to } = req.query as { from?: string; to?: string };
    const range = dateRangeFilter(from, to);

    // A Subscriber = paid the security deposit (every Customer row implies
    // this — see finalizeRegistration/createCustomer, a row only exists
    // once payment succeeds) and hasn't finally been refunded/closed yet.
    // paymentStatus is COMPLETED -> PENDING_REFUND (return requested) ->
    // REFUNDED (closeAccount, the final step) — so "not REFUNDED" is the
    // whole condition. Deliberately NOT keyed off subscriptionStatus or
    // Invoice rows: subscriptionStatus flips to CANCELLED the moment a
    // return is *requested*, well before any refund happens, so it can't
    // tell an in-progress return apart from a completed one; and customers
    // created before createCustomer started generating a SECURITY_DEPOSIT
    // invoice for offline signups have no Invoice row at all, so relying on
    // Invoice rows would silently exclude them.
    const subscriberWhere = { paymentStatus: { not: "REFUNDED" } };

    const [
      totalCustomers,
      totalSubscribers,
      sixMonthCustomers,
      twelveMonthCustomers,
      twentyFourMonthCustomers,
      rentalPaidInvoices,
      rentalDue,
      returnsInitiated,
      refundedInvoices,
      rentalRevenueAgg,
      totalDepositsAgg,
      assetsReceived
    ] = await Promise.all([
      prisma.customer.count({ where: { createdAt: range } }),
      prisma.customer.count({ where: { ...subscriberWhere, createdAt: range } }),
      prisma.customer.count({ where: { ...subscriberWhere, planDuration: 6, createdAt: range } }),
      prisma.customer.count({ where: { ...subscriberWhere, planDuration: 12, createdAt: range } }),
      prisma.customer.count({ where: { ...subscriberWhere, planDuration: 24, createdAt: range } }),
      prisma.invoice.findMany({
        where: { type: "RENTAL", status: "FUNDED", createdAt: range },
        select: { customerId: true },
        distinct: ["customerId"]
      }),
      prisma.customer.count({ where: { subscriptionStatus: "PENDING_DUE", nextRentDueDate: range } }),
      prisma.customer.count({ where: { returnRequested: true, returnRequestedAt: range } }),
      prisma.invoice.findMany({
        where: { type: "REFUND", productType: "Security Deposit Refund", status: "REFUNDED", createdAt: range },
        select: { customerId: true },
        distinct: ["customerId"]
      }),
      prisma.invoice.aggregate({ where: { type: "RENTAL", status: "FUNDED", createdAt: range }, _sum: { amount: true } }),
      prisma.invoice.aggregate({ where: { type: "SECURITY_DEPOSIT", status: "FUNDED", createdAt: range }, _sum: { amount: true } }),
      countAssetsReceived(range)
    ]);

    res.json({
      success: true,
      stats: {
        totalCustomers,
        totalSubscribers,
        sixMonthCustomers,
        twelveMonthCustomers,
        twentyFourMonthCustomers,
        rentalPaid: rentalPaidInvoices.length,
        rentalDue,
        returnsInitiated,
        customersRefunded: refundedInvoices.length,
        rentalRevenue: Number(rentalRevenueAgg._sum.amount) || 0,
        totalDeposits: Number(totalDepositsAgg._sum.amount) || 0,
        assetsReceived
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function listCustomers(req: Request, res: Response): Promise<any> {
  try {
    const { search, paymentStatus, subscriptionStatus, returnRequested, from, to, page = "1", limit = "20" } = req.query as Record<string, string>;

    const pageNum = Math.max(parseInt(page) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit) || 20, 1), 100);

    const where: any = {};

    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { mobileNumber: { contains: search, mode: "insensitive" } },
        { alternateNumber: { contains: search } }
      ];
    }

    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (subscriptionStatus) where.subscriptionStatus = subscriptionStatus;
    if (returnRequested) where.returnRequested = returnRequested === "true";
    const joined = dateRangeFilter(from, to);
    if (joined) where.createdAt = joined;

    const [customers, total] = await Promise.all([
      prisma.customer.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum
      }),
      prisma.customer.count({ where })
    ]);

    res.json({
      success: true,
      customers,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function listDrafts(req: Request, res: Response): Promise<any> {
  try {
    const { search, page = "1", limit = "20" } = req.query as Record<string, string>;

    const pageNum = Math.max(parseInt(page) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit) || 20, 1), 100);

    const where: any = {};

    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { mobileNumber: { contains: search, mode: "insensitive" } }
      ];
    }

    const [drafts, total] = await Promise.all([
      prisma.customerDraft.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum
      }),
      prisma.customerDraft.count({ where })
    ]);

    res.json({
      success: true,
      drafts,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function deleteDraft(req: Request, res: Response): Promise<any> {
  try {
    await prisma.customerDraft.delete({ where: { id: req.params.id as string } });
    res.json({ success: true, message: "Draft deleted" });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Draft not found" });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

// Must match RESIDENCE_PROOFS in the frontend's lib/residence.ts.
const RESIDENCE_PROOFS: Record<string, string[]> = {
  permanent: ["EB Bill", "Gas Bill"],
  rent: ["Rental Agreement", "Employee ID", "Student ID"]
};

const DEPOSIT_PAYMENT_METHODS = ["UPI", "Bank Transfer"]; // digital only

// Lets an admin add a customer directly — no OTP, no draft, no payment
// flow. Used for entries that happened outside the normal online journey
// (e.g. an offline signup). paymentStatus is set to COMPLETED since
// there's no real online payment to leave PENDING against; PENDING isn't a
// selectable option in the admin edit form's Payment Status dropdown, so
// leaving it there would strand the customer with no way to change it via
// the UI.
export async function createCustomer(req: Request, res: Response): Promise<any> {
  try {
    const {
      fullName, mobileNumber, alternateNumber, email,
      addressLine1, addressLine2, city, state, pincode,
      planDuration, specialPlanId, houseType, residenceDocType,
      depositPaymentMethod, depositTransactionId
    } = req.body;

    if (!fullName || !mobileNumber || !email || !addressLine1 || !city || !state || !pincode || !planDuration || !houseType) {
      return res.status(400).json({ success: false, message: "Please fill in all required fields." });
    }

    if (!DEPOSIT_PAYMENT_METHODS.includes(depositPaymentMethod)) {
      return res.status(400).json({ success: false, message: `Deposit payment method must be ${DEPOSIT_PAYMENT_METHODS.join(" or ")}` });
    }

    const alternate = parseAlternateNumber(alternateNumber, mobileNumber);
    if (alternate.error) return res.status(400).json({ success: false, message: alternate.error });

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const residenceDocUrl = files ? buildFileUrl(files, "residenceFile") : null;
    if (residenceDocUrl && !RESIDENCE_PROOFS[houseType]?.includes(residenceDocType)) {
      return res.status(400).json({ success: false, message: "Choose which residence proof you are uploading." });
    }

    const parsedPlanDuration = parseInt(planDuration);
    if (!isPlanDuration(parsedPlanDuration)) {
      return res.status(400).json({ success: false, message: PLAN_DURATION_ERROR });
    }
    const plan = await quoteForDraft({ planDuration: parsedPlanDuration, specialPlanId: specialPlanId || null });
    if (!plan || plan.planDuration !== parsedPlanDuration) {
      return res.status(400).json({ success: false, code: "OFFER_ENDED", message: "That special plan is not running now. The default price is selected instead; check it and save again." });
    }

    const customer = await prisma.customer.create({
      data: {
        fullName,
        mobileNumber,
        alternateNumber: alternate.value,
        email,
        addressLine1,
        addressLine2: addressLine2 || null,
        city,
        state,
        pincode,
        planDuration: parsedPlanDuration,
        securityDepositAmount: plan.securityDeposit,
        rentalAmount: plan.monthlyRent,
        specialPlanName: plan.specialPlanName,
        firstMonthRent: plan.firstMonthRent,
        houseType,
        paymentStatus: "COMPLETED",
        aadharFrontImageUrl: files ? buildFileUrl(files, "aadharFrontFile") : null,
        aadharBackImageUrl: files ? buildFileUrl(files, "aadharBackFile") : null,
        panFrontImageUrl: files ? buildFileUrl(files, "panFrontFile") : null,
        residenceDocUrl,
        residenceDocType: residenceDocUrl ? residenceDocType : null,
        installationProofUrl: files ? buildFileUrl(files, "installationProofFile") : null
      }
    });

    // paymentStatus is set to COMPLETED above (the admin is recording a
    // deposit already collected offline), so a matching SECURITY_DEPOSIT
    // invoice must be created here too — otherwise this customer would have
    // no receipt at all, unlike the online Razorpay flow (registration.service).
    const invoice = await createInvoice({
      type: "SECURITY_DEPOSIT",
      customerId: customer.id,
      productType: "Refundable Security Deposit",
      amount: plan.securityDeposit,
      paymentMethod: depositPaymentMethod,
      transactionId: depositTransactionId || null,
      status: "FUNDED"
    });

    res.json({ success: true, customer, invoiceId: invoice.id });
  } catch (error: any) {
    if (error.code === "P2002") {
      return res.status(400).json({ success: false, message: "A customer with this mobile number or email already exists." });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

// Upload field name -> Customer column, shared by both document endpoints
// below and matching the same upload field names /register already uses.
const DOCUMENT_UPLOAD_FIELDS: Record<string, string> = {
  aadharFrontFile: "aadharFrontImageUrl",
  aadharBackFile: "aadharBackImageUrl",
  panFrontFile: "panFrontImageUrl",
  panBackFile: "panBackImageUrl",
  residenceFile: "residenceDocUrl",
  planChangeRefundProofFile: "planChangeRefundProofUrl",
  installationProofFile: "installationProofUrl",
  customerPhotoFile: "customerPhotoUrl",
  signedAgreementFile: "signedAgreementUrl"
};
const DOCUMENT_DB_FIELDS = new Set(Object.values(DOCUMENT_UPLOAD_FIELDS));

// Lets an admin upload or replace a customer's KYC documents after the
// fact (e.g. a blurry scan, or one collected later than the others).
// Accepts any subset of the 5 file fields — only the ones present are
// updated, the rest are left as-is.
export async function uploadCustomerDocuments(req: Request, res: Response): Promise<any> {
  try {
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    if (!files || Object.keys(files).length === 0) {
      return res.status(400).json({ success: false, message: "No file uploaded" });
    }

    const customerId = req.params.id as string;
    const existingCustomer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!existingCustomer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    const data: Record<string, string | null> = {};
    for (const [uploadField, dbField] of Object.entries(DOCUMENT_UPLOAD_FIELDS)) {
      const url = buildFileUrl(files, uploadField);
      if (url) data[dbField] = url;
    }
    // The replacement may be a different kind of proof, so drop the old label.
    if (data.residenceDocUrl) data.residenceDocType = null;

    // Exclusivity check: reject manual proof if Razorpay refund has been initiated
    if (data.planChangeRefundProofUrl && (existingCustomer.planChangeRazorpayRefundId || existingCustomer.planChangeRefundStatus === "REFUND_SUCCESS" || existingCustomer.planChangeRefundStatus === "REFUND_PROCESSING")) {
      return res.status(400).json({
        success: false,
        message: "Cannot upload manual proof because a Razorpay refund has already been initiated/processed."
      });
    }

    const customer = await prisma.customer.update({
      where: { id: customerId },
      data
    });

    res.json({ success: true, customer });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function deleteCustomerDocument(req: Request, res: Response): Promise<any> {
  try {
    const field = req.params.field as string;
    if (!DOCUMENT_DB_FIELDS.has(field)) {
      return res.status(400).json({ success: false, message: "Invalid document field" });
    }

    const customer = await prisma.customer.update({
      where: { id: req.params.id as string },
      data: { [field]: null, ...(field === "residenceDocUrl" ? { residenceDocType: null } : {}) }
    });

    res.json({ success: true, customer });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getCustomer(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    await syncCustomerPaymentLinks(customerId);
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    res.json({ success: true, customer });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Looks up a customer's UPI VPA from their original security-deposit
// payment on demand, for customers who registered before customerUpiVpa
// started being captured automatically (registration.service.ts) — every
// customer already has razorpayPaymentId on file regardless of when they
// registered, so this works retroactively. Only returns something if that
// original payment was actually made via UPI; caches a hit back onto the
// customer so future lookups (and other admins) skip the Razorpay call.
export async function getCustomerUpiVpa(req: Request, res: Response): Promise<any> {
  try {
    const customer = await prisma.customer.findUnique({ where: { id: req.params.id as string } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    if (customer.customerUpiVpa) {
      return res.json({ success: true, upiVpa: customer.customerUpiVpa });
    }
    if (!customer.razorpayPaymentId) {
      return res.json({ success: true, upiVpa: null });
    }

    try {
      const payment = await razorpay.payments.fetch(customer.razorpayPaymentId);
      const upiVpa = payment.method === "upi" && typeof (payment as any).vpa === "string" ? (payment as any).vpa : null;
      if (upiVpa) {
        await prisma.customer.update({ where: { id: customer.id }, data: { customerUpiVpa: upiVpa } });
      }
      res.json({ success: true, upiVpa });
    } catch {
      // Old/archived payment, API hiccup, etc. — not fatal, admin can still type it in.
      res.json({ success: true, upiVpa: null });
    }
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function updateCustomer(req: Request, res: Response): Promise<any> {
  try {
    const allowedFields = [
      "fullName", "mobileNumber", "email", "addressLine1", "addressLine2",
      "city", "state", "pincode", "planDuration", "houseType",
      "paymentStatus", "rentalPlanDuration", "rentalAmount",
      "subscriptionStatus", "billingDay",
      // planStartDate/planEndDate: the fixed whole-term contract dates.
      // currentRentStartDate/nextRentDueDate: the current billing cycle —
      // currentRentEndDate is intentionally NOT directly editable here, it's
      // always derived from nextRentDueDate below so the two can't drift out
      // of sync with each other.
      "planStartDate", "planEndDate", "currentRentStartDate", "nextRentDueDate",
      "returnRequested", "refundAmount", "modelName", "machineSerialNumber",
      "bankAccountHolderName", "bankName", "bankIfscCode", "bankAccountNumber"
    ];

    const data: any = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) data[field] = req.body[field];
    }

    if (data.planStartDate) data.planStartDate = new Date(data.planStartDate);
    if (data.planEndDate) data.planEndDate = new Date(data.planEndDate);
    if (data.currentRentStartDate) data.currentRentStartDate = new Date(data.currentRentStartDate);
    if (data.nextRentDueDate) {
      data.nextRentDueDate = new Date(data.nextRentDueDate);
      const currentRentEndDate = new Date(data.nextRentDueDate);
      currentRentEndDate.setDate(currentRentEndDate.getDate() - 1);
      data.currentRentEndDate = currentRentEndDate;
    }
    if (data.planDuration !== undefined) data.planDuration = parseInt(data.planDuration);
    if (data.rentalPlanDuration !== undefined) data.rentalPlanDuration = parseInt(data.rentalPlanDuration);
    if (data.rentalAmount !== undefined) data.rentalAmount = parseInt(data.rentalAmount);
    if (data.billingDay !== undefined) data.billingDay = data.billingDay === "" ? null : parseInt(data.billingDay);
    if (data.refundAmount !== undefined) data.refundAmount = data.refundAmount === "" ? null : parseInt(data.refundAmount);
    if (data.returnRequested !== undefined) data.returnRequested = data.returnRequested === true || data.returnRequested === "true";

    if (req.body.alternateNumber !== undefined) {
      const current = await prisma.customer.findUnique({ where: { id: req.params.id as string }, select: { mobileNumber: true } });
      const alternate = parseAlternateNumber(req.body.alternateNumber, data.mobileNumber ?? current?.mobileNumber ?? "");
      if (alternate.error) return res.status(400).json({ success: false, message: alternate.error });
      data.alternateNumber = alternate.value;
    }

    const customer = await prisma.customer.update({
      where: { id: req.params.id as string },
      data
    });

    res.json({ success: true, customer });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    if (error.code === "P2002") {
      return res.status(400).json({ success: false, message: "A customer with this email already exists." });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function deleteCustomer(req: Request, res: Response): Promise<any> {
  const customerId = req.params.id as string;
  try {
    // Deleting a customer also permanently erases their invoices, payment
    // links, payouts, and return-process history — there's no FK cascade in
    // the schema (invoices are normally kept as permanent billing records),
    // so it's done explicitly here in one transaction.
    await prisma.$transaction([
      prisma.invoice.deleteMany({ where: { customerId } }),
      prisma.returnProcessEvent.deleteMany({ where: { customerId } }),
      prisma.paymentLinkRequest.deleteMany({ where: { customerId } }),
      prisma.customerPayout.deleteMany({ where: { customerId } }),
      prisma.moneyTransaction.deleteMany({ where: { customerId } }),
      prisma.locationChangeRequest.deleteMany({ where: { customerId } }),
      prisma.customer.delete({ where: { id: customerId } }),
    ]);
    res.json({ success: true, message: "Customer deleted" });
  } catch (error: any) {
    if (error.code === "P2025") {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function createPaymentLink(req: Request, res: Response): Promise<any> {
  try {
    // Set only when this link is generated from "Change Plan" as a deposit
    // top-up — once it's paid, the plan change applies automatically
    // instead of needing a separate manual confirmation.
    const planChangeTargetDuration = Number(req.body.planChangeTargetDuration);
    const hasPlanChangeTarget = isPlanDuration(planChangeTargetDuration);

    // The plan-change top-up link is self-explanatory and generated
    // programmatically, so it gets a fixed reason instead of asking the
    // admin to type one; every other "Collect From Customer" link requires
    // an explicit reason.
    const reason = hasPlanChangeTarget
      ? `Plan change top-up (${planChangeTargetDuration} months)`
      : typeof req.body.reason === "string" ? req.body.reason.trim() : "";
    if (!reason) {
      return res.status(400).json({ success: false, message: "A reason is required" });
    }

    const customer = await prisma.customer.findUnique({ where: { id: req.params.id as string } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    // For a plan-change top-up, the amount is never taken from the
    // dashboard's own state — this link gets sent straight to a real
    // customer to pay, so it's derived here from the two plans' deposits via
    // planPricing.ts, the same way every other pricing-derived charge is.
    // Any other "Collect From Customer" link is a manual, admin-typed amount
    // (not plan-priced), so that one is still taken from the request.
    const amount = hasPlanChangeTarget
      ? (await getPlanPricing(planChangeTargetDuration)).securityDeposit - (await depositHeldFor(customer))
      : Number(req.body.amount);
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: "A valid amount is required" });
    }

    const contact = customer.mobileNumber.startsWith("+")
      ? customer.mobileNumber
      : `+91${customer.mobileNumber.replace(/^0+/, "")}`;

    const paymentLink = await razorpay.paymentLink.create({
      amount: Math.round(amount * 100),
      currency: "INR",
      description: `Payment for ${customer.fullName}`,
      customer: {
        name: customer.fullName,
        email: customer.email,
        contact
      },
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 3600
    });

    await prisma.paymentLinkRequest.create({
      data: {
        customerId: customer.id,
        amount,
        reason,
        razorpayPaymentLinkId: paymentLink.id,
        shortUrl: paymentLink.short_url,
        expireBy: new Date((paymentLink.expire_by as number) * 1000),
        planChangeTargetDuration: hasPlanChangeTarget ? planChangeTargetDuration : null
      }
    });

    res.json({ success: true, shortUrl: paymentLink.short_url, expireBy: paymentLink.expire_by });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.error?.description || error.message });
  }
}

// Admin-triggered: creates a fresh Razorpay Subscription (never a
// reactivation of an old cancelled one — Razorpay doesn't support that) and
// hands back its short_url, the same way createPaymentLink above hands back
// a shareable link for a one-time payment. Autopay only flips to ACTIVE once
// the customer opens that link, authorizes it themselves, and Razorpay
// confirms via webhook (see webhook.controller.ts) — this call just starts
// that process, it does not activate anything itself.
export async function listCustomerPaymentLinks(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    await syncCustomerPaymentLinks(customerId);
    const paymentLinks = await prisma.paymentLinkRequest.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" }
    });
    // amount is a Prisma Decimal — JSON.stringify would otherwise serialize
    // it as a string (e.g. "3.50") instead of a number.
    res.json({ success: true, paymentLinks: paymentLinks.map((p) => ({ ...p, amount: Number(p.amount) })) });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function syncCustomerPaymentLinksEndpoint(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    await syncCustomerPaymentLinks(customerId);
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    const paymentLinks = await prisma.paymentLinkRequest.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" }
    });
    res.json({
      success: true,
      customer,
      paymentLinks: paymentLinks.map((p) => ({ ...p, amount: Number(p.amount) }))
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// "Pay Customer" — a manual, immediate payout with no Razorpay involved.
// Always Completed the moment it's recorded (there's nothing to wait on).
// Also produces a downloadable REFUND-type invoice (see Receipts) carrying
// the admin's typed reason, so every manual payout stays auditable.
export async function createPayout(req: Request, res: Response): Promise<any> {
  try {
    const amount = Number(req.body.amount);
    const reason = String(req.body.reason || "").trim();
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: "A valid amount is required" });
    }
    if (!reason) {
      return res.status(400).json({ success: false, message: "A reason is required" });
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const proofUrl = files ? buildFileUrl(files, "proofFile") : null;
    if (!proofUrl) {
      return res.status(400).json({ success: false, message: "Payment proof is required" });
    }

    const customer = await prisma.customer.findUnique({ where: { id: req.params.id as string } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    const payout = await prisma.customerPayout.create({
      data: { customerId: customer.id, amount, reason, proofUrl }
    });

    const invoice = await createInvoice({
      type: "REFUND",
      customerId: customer.id,
      productType: reason,
      amount,
      paymentMethod: "Manual",
      status: "REFUNDED",
      reason,
      proofUrl
    });

    res.json({ success: true, payout, invoice });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function listCustomerPayouts(req: Request, res: Response): Promise<any> {
  try {
    const payouts = await prisma.customerPayout.findMany({
      where: { customerId: req.params.id as string },
      orderBy: { createdAt: "desc" }
    });
    res.json({ success: true, payouts });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Admin-triggered equivalent of the customer confirming on /closeForm —
// refunds the security deposit via Razorpay immediately instead of waiting
// on the customer to accept the fixed amount themselves.
export async function refundNow(req: Request, res: Response): Promise<any> {
  try {
    const customer = await prisma.customer.findUnique({ where: { id: req.params.id as string } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    if (customer.paymentStatus !== "PENDING_REFUND") {
      return res.status(400).json({ success: false, message: "No pending refund found for this account" });
    }
    if (customer.refundAmount === null) {
      return res.status(400).json({ success: false, message: "Refund amount has not been finalized yet" });
    }

    const { invoice } = await refundSecurityDeposit(
      customer.id,
      customer.refundAmount,
      "Refund of security deposit following product return (admin-initiated)"
    );

    const updated = await prisma.customer.update({
      where: { id: customer.id },
      data: { paymentStatus: "REFUNDED" }
    });

    res.json({ success: true, customer: updated, invoiceId: invoice.id });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.error?.description || error.message });
  }
}

// Fallback for when the Razorpay webhook hasn't fired (e.g. local dev, where
// Razorpay can't reach localhost) or is delayed — admin confirms payment
// after checking the Razorpay dashboard themselves.
export async function markPaymentLinkAsPaid(req: Request, res: Response): Promise<any> {
  try {
    const updated = await markPaymentLinkPaid(req.params.linkId as string, null);
    if (!updated) {
      return res.status(404).json({ success: false, message: "Payment link not found" });
    }
    const customer = await prisma.customer.findUnique({ where: { id: updated.customerId } });
    res.json({ success: true, paymentLink: updated, customer });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Switches a customer between plan lengths (amounts per
// planPricing.ts). The deposit difference is recorded as a top-up invoice
// (upgrade) or a refund invoice (downgrade) so it stays auditable alongside
// the customer's other receipts.
export async function changePlan(req: Request, res: Response): Promise<any> {
  try {
    const newPlanDuration = Number(req.body.newPlanDuration);
    if (newPlanDuration !== 12 && newPlanDuration !== 24) {
      return res.status(400).json({ success: false, message: PLAN_DURATION_ERROR });
    }

    const customerId = req.params.id as string;
    await syncCustomerPaymentLinks(customerId);

    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    const difference = (await getPlanPricing(newPlanDuration)).securityDeposit - (await depositHeldFor(customer));
    if (difference < 0) {
      if (!customer.planChangeRefundProofUrl && customer.planChangeRefundStatus !== "REFUND_SUCCESS" && !customer.planChangeRazorpayRefundId) {
        return res.status(400).json({
          success: false,
          message: "Refund the deposit via Razorpay, or upload proof it was sent, before confirming this downgrade."
        });
      }
      
      // Verify Razorpay refund state if it exists
      if (customer.planChangeRazorpayRefundId) {
        try {
          const refundObj = await razorpay.refunds.fetch(customer.planChangeRazorpayRefundId);
          if (refundObj.status === "failed") {
            return res.status(400).json({
              success: false,
              message: "The Razorpay refund failed. Please retry the refund or settle manually."
            });
          }
        } catch (err: any) {
          // If we fail to fetch (e.g. network issue), reject to prevent applying unpaid plan
          return res.status(400).json({
            success: false,
            message: `Could not verify Razorpay refund status: ${err.message}`
          });
        }
      }
    }
    if (difference > 0) {
      const paidTopUpLink = await prisma.paymentLinkRequest.findFirst({
        where: { customerId, status: "PAID", planChangeTargetDuration: newPlanDuration }
      });
      if (!paidTopUpLink) {
        return res.status(400).json({
          success: false,
          message: "Generate a top-up link and mark it as paid before confirming this upgrade."
        });
      }
    }

    const requestedAmount = Number(req.body.amountHandled);
    const result = await applyPlanChange({
      customerId,
      newPlanDuration,
      amountHandled: Number.isFinite(requestedAmount) && requestedAmount >= 0 ? requestedAmount : undefined,
      // A Razorpay auto-refund (see refundPlanChangeViaRazorpay below)
      // already has a real transaction id to attribute this receipt to;
      // otherwise it's the admin's manual proof-upload path.
      paymentMethod: customer.planChangeRazorpayRefundId ? "Razorpay" : "Manual",
      transactionId: customer.planChangeRazorpayRefundId
    });

    if (result.status === "not_found") {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }
    if (result.status === "already_on_plan") {
      return res.status(400).json({ success: false, message: "Customer is already on this plan" });
    }

    res.json({ success: true, customer: result.customer, invoice: result.invoice, difference: result.difference, recordedAmount: result.recordedAmount });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// Issues the deposit-difference refund for a plan downgrade directly
// through Razorpay, against the customer's original deposit payment —
// instead of the admin having to pay them some other way and upload proof.
// Only records the Razorpay refund id here; the actual receipt is created
// once "Confirm & Apply Plan Change" runs (see changePlan above), so this
// alone doesn't change the customer's plan yet.
export async function refundPlanChangeViaRazorpay(req: Request, res: Response): Promise<any> {
  try {
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: "A valid amount is required" });
    }

    const customer = await prisma.customer.findUnique({ where: { id: req.params.id as string } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    // Exclusivity check: reject Razorpay refund if manual proof exists
    if (customer.planChangeRefundProofUrl) {
      return res.status(400).json({
        success: false,
        message: "Cannot refund via Razorpay because a manual refund proof has already been uploaded."
      });
    }

    // Idempotency check: if Razorpay refund was already created/initiated, return it
    if (customer.planChangeRazorpayRefundId) {
      try {
        const existingRefund = await razorpay.refunds.fetch(customer.planChangeRazorpayRefundId);
        return res.json({ success: true, customer, refund: existingRefund });
      } catch {
        return res.json({
          success: true,
          customer,
          refund: { id: customer.planChangeRazorpayRefundId, status: "processed" }
        });
      }
    }

    const refund = await refundPlanChangeDeposit(customer.id, amount);

    const updated = await prisma.customer.update({
      where: { id: customer.id },
      data: { planChangeRazorpayRefundId: refund.id }
    });

    res.json({ success: true, customer: updated, refund });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.error?.description || error.message });
  }
}

export async function requestRefundOtp(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    // Exclusivity: reject if manual refund proof has been uploaded
    if (customer.planChangeRefundProofUrl) {
      return res.status(400).json({
        success: false,
        message: "Cannot refund via Razorpay because a manual refund proof has already been uploaded."
      });
    }

    // Check existing status
    if (customer.planChangeRefundStatus === "REFUND_SUCCESS" || customer.planChangeRazorpayRefundId) {
      return res.status(400).json({
        success: false,
        message: "Refund has already been successfully processed."
      });
    }
    if (customer.planChangeRefundStatus === "REFUND_PROCESSING") {
      return res.status(400).json({
        success: false,
        message: "A refund is currently processing for this customer."
      });
    }

    // Calculate required refund amount (original plan deposit - new plan deposit)
    const newPlanDuration = Number(req.body.newPlanDuration);
    if (newPlanDuration !== 12 && newPlanDuration !== 24) {
      return res.status(400).json({ success: false, message: PLAN_DURATION_ERROR });
    }
    const difference = (await getPlanPricing(newPlanDuration)).securityDeposit - (await depositHeldFor(customer));
    if (difference >= 0) {
      return res.status(400).json({ success: false, message: "This operation is only for plan downgrades (refunds)." });
    }
    const refundAmount = Math.abs(difference);

    // Call Twilio Verify API to send OTP
    const verification = await twilioClient.verify.v2
      .services(env.twilio.verifyServiceSid)
      .verifications.create({
        to: env.admin.mobile,
        channel: "sms",
      });

    // Save status and calculated amount in the database
    const updated = await prisma.customer.update({
      where: { id: customer.id },
      data: {
        planChangeRefundStatus: "OTP_PENDING",
        planChangeRefundAmount: refundAmount,
      }
    });

    // Derive masked mobile number from env.admin.mobile (e.g. "••••3210")
    const rawMobile = env.admin.mobile;
    const maskedMobile = `••••${rawMobile.slice(-4)}`;

    res.json({
      success: true,
      maskedMobile,
      expiresIn: 300,
      customer: updated
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function verifyRefundOtpAndExecute(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, message: "OTP code is required" });
    }

    // Twilio Verification Check
    const verificationCheck = await twilioClient.verify.v2
      .services(env.twilio.verifyServiceSid)
      .verificationChecks.create({
        to: env.admin.mobile,
        code,
      });

    if (verificationCheck.status !== "approved") {
      return res.status(400).json({
        success: false,
        message: "Invalid verification code. Please try again."
      });
    }

    // Re-fetch customer
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    // Check database state hasn't changed
    if (customer.planChangeRefundStatus !== "OTP_PENDING") {
      return res.status(400).json({
        success: false,
        message: "Invalid or expired OTP context."
      });
    }
    if (!customer.planChangeRefundAmount || customer.planChangeRefundAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: "No valid refund amount has been calculated."
      });
    }

    // Exclusivity: reject if manual refund proof has been uploaded
    if (customer.planChangeRefundProofUrl) {
      return res.status(400).json({
        success: false,
        message: "Cannot refund via Razorpay because a manual refund proof has already been uploaded."
      });
    }

    // Set state to REFUND_PROCESSING to lock concurrent updates
    let updated = await prisma.customer.update({
      where: { id: customer.id },
      data: { planChangeRefundStatus: "REFUND_PROCESSING" }
    });

    try {
      // Execute Razorpay refund
      const refund = await refundPlanChangeDeposit(customer.id, customer.planChangeRefundAmount);

      // Set state to REFUND_SUCCESS
      updated = await prisma.customer.update({
        where: { id: customer.id },
        data: {
          planChangeRefundStatus: "REFUND_SUCCESS",
          planChangeRazorpayRefundId: refund.id
        }
      });

      res.json({ success: true, customer: updated, refund });
    } catch (refundError: any) {
      // If refund failed, revert to REFUND_FAILED
      updated = await prisma.customer.update({
        where: { id: customer.id },
        data: { planChangeRefundStatus: "REFUND_FAILED" }
      });
      res.status(500).json({
        success: false,
        message: refundError.error?.description || refundError.message,
        customer: updated
      });
    }
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function cancelRefundOtp(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    if (customer.planChangeRefundStatus === "REFUND_PROCESSING" || customer.planChangeRefundStatus === "REFUND_SUCCESS") {
      return res.status(400).json({ success: false, message: "Cannot cancel a refund that is processing or succeeded." });
    }

    const updated = await prisma.customer.update({
      where: { id: customer.id },
      data: {
        planChangeRefundStatus: "NOT_STARTED",
        planChangeRefundAmount: null
      }
    });

    res.json({ success: true, customer: updated });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

// A UPI VPA is "<handle>@<psp bank/app name>" — e.g. name@okhdfcbank, 9999999999@ybl.
const VPA_PATTERN = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

export async function requestPayoutOtp(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    const amountPaise = Number(req.body.amountPaise);
    const { reason } = req.body;
    // "bank" (default, backward-compatible) pays into the customer's saved
    // bank details; "upi" pays a UPI ID the admin types in for this payout,
    // so a payment doesn't have to wait on the customer submitting bank
    // details first.
    const payoutMethod = req.body.payoutMethod === "upi" ? "upi" : "bank";

    if (!amountPaise || amountPaise <= 0) {
      return res.status(400).json({ success: false, message: "Valid amount in paise is required" });
    }
    if (!reason) {
      return res.status(400).json({ success: false, message: "Reason is required" });
    }

    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    let recipientNameSnapshot: string;
    let recipientIdentifierSnapshot: string;
    let payoutDestinationType: string;
    let payoutVpa: string | null = null;

    if (payoutMethod === "upi") {
      const upiId = typeof req.body.upiId === "string" ? req.body.upiId.trim() : "";
      if (!VPA_PATTERN.test(upiId)) {
        return res.status(400).json({ success: false, message: "Enter a valid UPI ID (e.g. name@bank)" });
      }
      payoutDestinationType = "VPA";
      payoutVpa = upiId;
      recipientNameSnapshot = customer.fullName;
      recipientIdentifierSnapshot = upiId;
    } else {
      // Verify recipient details are present
      const bankAccountNumber = customer.bankAccountNumber || customer.refundBankAccountNumber;
      const bankIfscCode = customer.bankIfscCode || customer.refundBankIfscCode;
      const bankAccountHolderName = customer.bankAccountHolderName || customer.refundBankAccountHolderName;

      if (!bankAccountNumber || !bankIfscCode || !bankAccountHolderName) {
        return res.status(400).json({
          success: false,
          message: "Customer bank account details (account number, IFSC, name) must be saved first."
        });
      }

      // Mask bank account number for safety snapshot
      const maskedAccount = `••••${bankAccountNumber.slice(-4)}`;
      payoutDestinationType = "BANK_ACCOUNT";
      recipientNameSnapshot = bankAccountHolderName;
      recipientIdentifierSnapshot = `${customer.bankName || customer.refundBankName || "Bank"} (${maskedAccount})`;
    }

    // Generate unique idempotency key
    const idempotencyKey = crypto.randomUUID();

    // Call Twilio Verify API to send OTP
    const verification = await twilioClient.verify.v2
      .services(env.twilio.verifyServiceSid)
      .verifications.create({
        to: env.admin.mobile,
        channel: "sms",
      });

    // Create MoneyTransaction record in DRAFT/OTP_PENDING status
    const otpChallengeId = verification.sid;
    const otpExpiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    const transaction = await prisma.moneyTransaction.create({
      data: {
        customerId: customer.id,
        direction: "PAY_TO_CUSTOMER",
        amountPaise,
        reason,
        method: "RAZORPAY_PAYOUT",
        status: "OTP_PENDING",
        recipientNameSnapshot,
        recipientIdentifierSnapshot,
        payoutDestinationType,
        payoutVpa,
        idempotencyKey,
        otpChallengeId,
        otpExpiresAt,
        createdBy: env.admin.email,
      }
    });

    const rawMobile = env.admin.mobile;
    const maskedMobile = `••••${rawMobile.slice(-4)}`;

    res.json({
      success: true,
      transactionId: transaction.id,
      maskedMobile,
      expiresIn: 300,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function verifyPayoutOtpAndExecute(req: Request, res: Response): Promise<any> {
  try {
    const { transactionId, code } = req.body;
    if (!transactionId || !code) {
      return res.status(400).json({ success: false, message: "Transaction ID and OTP code are required" });
    }

    // Fetch the transaction
    const transaction = await prisma.moneyTransaction.findUnique({
      where: { id: transactionId },
      include: { customer: true }
    });

    if (!transaction) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    if (!env.razorpay.accountNumberX) {
      return res.status(503).json({ success: false, message: "RazorpayX payouts are not configured on this server" });
    }

    if (transaction.status !== "OTP_PENDING") {
      return res.status(400).json({ success: false, message: "Transaction is not in OTP_PENDING status" });
    }

    if (transaction.otpExpiresAt && transaction.otpExpiresAt < new Date()) {
      return res.status(400).json({ success: false, message: "OTP has expired" });
    }

    // Verify OTP via Twilio
    const verificationCheck = await twilioClient.verify.v2
      .services(env.twilio.verifyServiceSid)
      .verificationChecks.create({
        to: env.admin.mobile,
        code,
      });

    if (verificationCheck.status !== "approved") {
      await prisma.moneyTransaction.update({
        where: { id: transactionId },
        data: { otpAttempts: { increment: 1 } }
      });
      return res.status(400).json({ success: false, message: "Invalid OTP code" });
    }

    // Transition state to PROCESSING to lock transaction
    await prisma.moneyTransaction.update({
      where: { id: transactionId },
      data: { status: "PROCESSING" }
    });

    const customer = transaction.customer;
    let contactId = customer.razorpayXContactId;
    let fundAccountId = customer.razorpayXFundAccountId;

    const basicAuth = Buffer.from(`${env.razorpay.keyId}:${env.razorpay.keySecret}`).toString("base64");

    // 1. Create contact if not exists
    if (!contactId) {
      const contactRes = await fetch("https://api.razorpay.com/v1/contacts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Basic ${basicAuth}`
        },
        body: JSON.stringify({
          name: customer.fullName,
          email: customer.email,
          contact: customer.mobileNumber,
          type: "customer",
          reference_id: customer.id
        })
      });
      const contactData: any = await contactRes.json();
      if (!contactRes.ok) {
        throw new Error(contactData.error?.description || "Failed to create RazorpayX Contact");
      }
      contactId = contactData.id;
      await prisma.customer.update({
        where: { id: customer.id },
        data: { razorpayXContactId: contactId }
      });
    }

    // 2. Create fund account if not exists.
    // UPI payouts always create a fresh fund account for the VPA the admin
    // typed in for this specific transaction — it isn't cached on the
    // customer, since (unlike bank details) it isn't a stored profile field
    // and could be different on the next payout.
    if (transaction.payoutDestinationType === "VPA" && transaction.payoutVpa) {
      const faRes = await fetch("https://api.razorpay.com/v1/fund_accounts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Basic ${basicAuth}`
        },
        body: JSON.stringify({
          contact_id: contactId,
          account_type: "vpa",
          vpa: { address: transaction.payoutVpa }
        })
      });
      const faData: any = await faRes.json();
      if (!faRes.ok) {
        throw new Error(faData.error?.description || "Failed to create RazorpayX Fund Account");
      }
      fundAccountId = faData.id;
    } else if (!fundAccountId) {
      const bankAccountNumber = customer.bankAccountNumber || customer.refundBankAccountNumber;
      const bankIfscCode = customer.bankIfscCode || customer.refundBankIfscCode;
      const bankAccountHolderName = customer.bankAccountHolderName || customer.refundBankAccountHolderName;

      const faRes = await fetch("https://api.razorpay.com/v1/fund_accounts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Basic ${basicAuth}`
        },
        body: JSON.stringify({
          contact_id: contactId,
          account_type: "bank_account",
          bank_account: {
            name: bankAccountHolderName,
            ifsc: bankIfscCode,
            account_number: bankAccountNumber
          }
        })
      });
      const faData: any = await faRes.json();
      if (!faRes.ok) {
        throw new Error(faData.error?.description || "Failed to create RazorpayX Fund Account");
      }
      fundAccountId = faData.id;
      await prisma.customer.update({
        where: { id: customer.id },
        data: { razorpayXFundAccountId: fundAccountId }
      });
    }

    // 3. Create payout
    const payoutRes = await fetch("https://api.razorpay.com/v1/payouts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Basic ${basicAuth}`,
        "X-Payout-Idempotency": transaction.idempotencyKey
      },
      body: JSON.stringify({
        account_number: env.razorpay.accountNumberX,
        fund_account_id: fundAccountId,
        amount: transaction.amountPaise,
        currency: "INR",
        // Razorpay requires the payout mode to match the fund account type —
        // UPI for a vpa fund account, IMPS for a bank_account one.
        mode: transaction.payoutDestinationType === "VPA" ? "UPI" : "IMPS",
        purpose: "refund",
        narration: transaction.reason.substring(0, 30),
        reference_id: transaction.id
      })
    });

    const payoutData: any = await payoutRes.json();
    if (!payoutRes.ok) {
      const updatedTx = await prisma.moneyTransaction.update({
        where: { id: transactionId },
        data: {
          status: "FAILED",
          razorpayStatusReason: payoutData.error?.description || "Payout creation failed",
        }
      });
      return res.status(400).json({
        success: false,
        message: payoutData.error?.description || "Failed to create RazorpayX Payout",
        transaction: updatedTx
      });
    }

    let initialStatus = "PROCESSING";
    const rpStatus = payoutData.status;
    if (rpStatus === "queued") {
      initialStatus = "QUEUED";
    } else if (rpStatus === "pending") {
      initialStatus = "PENDING";
    } else if (rpStatus === "rejected") {
      initialStatus = "REJECTED";
    } else if (rpStatus === "processed") {
      initialStatus = "SUCCESS";
    } else if (rpStatus === "reversed") {
      initialStatus = "REVERSED";
    } else if (rpStatus === "failed") {
      initialStatus = "FAILED";
    }

    const finalTx = await prisma.moneyTransaction.update({
      where: { id: transactionId },
      data: {
        status: initialStatus,
        razorpayPayoutId: payoutData.id,
        razorpayPayoutStatus: rpStatus,
        razorpayUtr: payoutData.utr || null,
        razorpayStatusReason: payoutData.status_details?.reason || null,
        razorpayStatusDescription: payoutData.status_details?.description || null,
      }
    });

    res.json({ success: true, transaction: finalTx });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function cancelPayout(req: Request, res: Response): Promise<any> {
  try {
    const { transactionId } = req.body;
    if (!transactionId) {
      return res.status(400).json({ success: false, message: "Transaction ID is required" });
    }

    const transaction = await prisma.moneyTransaction.findUnique({
      where: { id: transactionId }
    });

    if (!transaction) {
      return res.status(404).json({ success: false, message: "Transaction not found" });
    }

    if (transaction.status !== "DRAFT" && transaction.status !== "OTP_PENDING") {
      return res.status(400).json({ success: false, message: "Cannot cancel transaction in current status." });
    }

    const updated = await prisma.moneyTransaction.update({
      where: { id: transactionId },
      data: { status: "CANCELLED" }
    });

    res.json({ success: true, transaction: updated });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function getCustomerMoneyTransactions(req: Request, res: Response): Promise<any> {
  try {
    const customerId = req.params.id as string;
    const transactions = await prisma.moneyTransaction.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" }
    });
    res.json({ success: true, transactions });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function triggerRenewals(_req: Request, res: Response): Promise<any> {
  try {
    const result = await processRenewals();
    res.json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}
