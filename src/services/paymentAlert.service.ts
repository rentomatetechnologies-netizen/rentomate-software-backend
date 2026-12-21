import { prisma } from "../config/prisma";

export type AlertType = "PAYMENT_FAILED" | "UNMATCHED_PAYMENT" | "AUTOPAY" | "REFUND" | "DISPUTE" | "PAYMENT_LINK_EXPIRED";

interface RecordAlertInput {
  type: AlertType;
  referenceId: string; // the Razorpay object this is about — one row per object
  severity: "CRITICAL" | "WARNING" | "INFO";
  title: string;
  detail?: string | null;
  amountPaise?: number | null;
  paymentId?: string | null;
  customerId?: string | null;
  contact?: string | null;
  eventAt: Date;
  resolved?: boolean; // nothing for the admin to do, kept as a record
}

async function findCustomer(input: RecordAlertInput) {
  if (input.customerId) {
    const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
    if (customer) return customer;
  }
  if (input.paymentId) {
    const invoice = await prisma.invoice.findFirst({
      where: { transactionId: input.paymentId },
      include: { customer: true }
    });
    if (invoice) return invoice.customer;
  }
  const digits = input.contact?.replace(/\D/g, "").slice(-10);
  if (digits?.length === 10) {
    return prisma.customer.findFirst({ where: { mobileNumber: { endsWith: digits } } });
  }
  return null;
}

// One row per Razorpay object, updated as its story develops (dispute opened
// -> won). Razorpay doesn't guarantee delivery order, so an event older than
// what's already recorded is ignored rather than undoing the newer state.
export async function recordAlert(input: RecordAlertInput) {
  const key = { type_referenceId: { type: input.type, referenceId: input.referenceId } };
  const existing = await prisma.paymentAlert.findUnique({ where: key });
  if (existing && existing.eventAt > input.eventAt) return;

  const customer = await findCustomer(input);
  const data = {
    severity: input.severity,
    status: input.resolved ? "RESOLVED" : "OPEN",
    resolvedAt: input.resolved ? new Date() : null,
    title: input.title,
    detail: input.detail ?? null,
    amountPaise: input.amountPaise ?? null,
    customerId: customer?.id ?? null,
    customerName: customer?.fullName ?? null,
    contact: customer?.mobileNumber ?? input.contact ?? null,
    eventAt: input.eventAt
  };
  await prisma.paymentAlert.upsert({
    where: key,
    update: data,
    create: { type: input.type, referenceId: input.referenceId, ...data }
  });
}

export async function resolveAlerts(type: AlertType, referenceId: string | null | undefined) {
  if (!referenceId) return;
  await prisma.paymentAlert.updateMany({
    where: { type, referenceId, status: "OPEN" },
    data: { status: "RESOLVED", resolvedAt: new Date() }
  });
}
