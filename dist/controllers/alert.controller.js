"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listAlerts = listAlerts;
exports.resolveAlert = resolveAlert;
const prisma_1 = require("../config/prisma");
async function listAlerts(_req, res) {
    try {
        // "OPEN" sorts before "RESOLVED", so nothing open is pushed off the list.
        const [alerts, openCount] = await Promise.all([
            prisma_1.prisma.paymentAlert.findMany({ orderBy: [{ status: "asc" }, { eventAt: "desc" }], take: 200 }),
            prisma_1.prisma.paymentAlert.count({ where: { status: "OPEN" } })
        ]);
        res.json({ success: true, alerts, openCount });
    }
    catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
}
async function resolveAlert(req, res) {
    try {
        const { count } = await prisma_1.prisma.paymentAlert.updateMany({
            where: { id: req.params.id },
            data: { status: "RESOLVED", resolvedAt: new Date() }
        });
        if (count === 0)
            return res.status(404).json({ success: false, message: "Alert not found" });
        res.json({ success: true });
    }
    catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
}
//# sourceMappingURL=alert.controller.js.map