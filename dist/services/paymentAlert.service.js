"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.recordAlert = recordAlert;
exports.resolveAlerts = resolveAlerts;
const prisma_1 = require("../config/prisma");
async function findCustomer(input) {
    if (input.customerId) {
        const customer = await prisma_1.prisma.customer.findUnique({ where: { id: input.customerId } });
        if (customer)
            return customer;
    }
    if (input.paymentId) {
        const invoice = await prisma_1.prisma.invoice.findFirst({
            where: { transactionId: input.paymentId },
            include: { customer: true }
        });
        if (invoice)
            return invoice.customer;
    }
    const digits = input.contact?.replace(/\D/g, "").slice(-10);
    if (digits?.length === 10) {
        return prisma_1.prisma.customer.findFirst({ where: { mobileNumber: { endsWith: digits } } });
    }
    return null;
}
// One row per Razorpay object, updated as its story develops (dispute opened
// -> won). Razorpay doesn't guarantee delivery order, so an event older than
// what's already recorded is ignored rather than undoing the newer state.
async function recordAlert(input) {
    const key = { type_referenceId: { type: input.type, referenceId: input.referenceId } };
    const existing = await prisma_1.prisma.paymentAlert.findUnique({ where: key });
    if (existing && existing.eventAt > input.eventAt)
        return;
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
    await prisma_1.prisma.paymentAlert.upsert({
        where: key,
        update: data,
        create: { type: input.type, referenceId: input.referenceId, ...data }
    });
}
async function resolveAlerts(type, referenceId) {
    if (!referenceId)
        return;
    await prisma_1.prisma.paymentAlert.updateMany({
        where: { type, referenceId, status: "OPEN" },
        data: { status: "RESOLVED", resolvedAt: new Date() }
    });
}
//# sourceMappingURL=paymentAlert.service.js.map