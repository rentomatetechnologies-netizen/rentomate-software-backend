"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createInvoice = createInvoice;
const prisma_1 = require("../config/prisma");
const billNumber_1 = require("../utils/billNumber");
// Pass `outerTx` to create the invoice as part of a larger transaction.
async function createInvoice(input, outerTx) {
    const create = async (tx) => {
        const billNumber = await (0, billNumber_1.generateBillNumber)(tx, input.type);
        return tx.invoice.create({
            data: {
                billNumber,
                type: input.type,
                customerId: input.customerId,
                productType: input.productType,
                amount: input.amount,
                paymentMethod: input.paymentMethod,
                transactionId: input.transactionId ?? null,
                status: input.status,
                reason: input.reason ?? null,
                rentStartDate: input.rentStartDate ?? null,
                rentEndDate: input.rentEndDate ?? null,
                proofUrl: input.proofUrl ?? null
            }
        });
    };
    return outerTx ? create(outerTx) : prisma_1.prisma.$transaction(create);
}
//# sourceMappingURL=invoice.service.js.map