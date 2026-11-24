import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { env } from "../config/env";

export const ADMIN_TOKEN_AUDIENCE = "akvinz-admin";

export function requireAdmin(req: Request, res: Response, next: NextFunction): any {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    // Pinning the algorithm and audience keeps a customer OTP token (signed
    // with the same secret when CUSTOMER_JWT_SECRET is unset) from ever
    // being accepted as an admin token.
    const payload = jwt.verify(token, env.admin.jwtSecret, {
      algorithms: ["HS256"],
      audience: ADMIN_TOKEN_AUDIENCE,
    }) as JwtPayload;
    if (payload.role !== "admin") {
      throw new Error("Not an admin token");
    }
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: "Invalid or expired token" });
  }
}
