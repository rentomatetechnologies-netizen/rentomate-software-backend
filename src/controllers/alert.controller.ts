import { Request, Response } from "express";
import { prisma } from "../config/prisma";

export async function listAlerts(_req: Request, res: Response): Promise<any> {
  try {
    // "OPEN" sorts before "RESOLVED", so nothing open is pushed off the list.
    const [alerts, openCount] = await Promise.all([
      prisma.paymentAlert.findMany({ orderBy: [{ status: "asc" }, { eventAt: "desc" }], take: 200 }),
      prisma.paymentAlert.count({ where: { status: "OPEN" } })
    ]);
    res.json({ success: true, alerts, openCount });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}

export async function resolveAlert(req: Request, res: Response): Promise<any> {
  try {
    const { count } = await prisma.paymentAlert.updateMany({
      where: { id: req.params.id as string },
      data: { status: "RESOLVED", resolvedAt: new Date() }
    });
    if (count === 0) return res.status(404).json({ success: false, message: "Alert not found" });
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}
