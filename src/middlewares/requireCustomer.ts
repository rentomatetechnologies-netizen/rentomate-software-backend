import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { env } from "../config/env";

// Customer-facing endpoints are only usable after the person proves they own
// a mobile number via OTP. verifyOtp hands back this token; every customer
// route then checks that the record it touches belongs to that number.
const CUSTOMER_TOKEN_AUDIENCE = "akvinz-customer";
const CUSTOMER_TOKEN_TTL = "1h";

export function normalizeMobile(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "").slice(-10);
}

// Mobile numbers are stored both as bare 10 digits (self-registration) and
// with a country code (admin-created customers), so lookups try every form.
export function mobileVariants(mobile10: string): string[] {
  return [mobile10, `+91${mobile10}`, `91${mobile10}`];
}

export function signCustomerToken(mobileNumber: string): string {
  return jwt.sign({ mobile: normalizeMobile(mobileNumber) }, env.customer.jwtSecret, {
    algorithm: "HS256",
    audience: CUSTOMER_TOKEN_AUDIENCE,
    expiresIn: CUSTOMER_TOKEN_TTL,
  });
}

export function requireCustomer(req: Request, res: Response, next: NextFunction): any {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({ success: false, message: "Please verify your mobile number with OTP first." });
  }

  try {
    const payload = jwt.verify(token, env.customer.jwtSecret, {
      algorithms: ["HS256"],
      audience: CUSTOMER_TOKEN_AUDIENCE,
    }) as JwtPayload;
    const mobile = normalizeMobile(payload.mobile);
    if (mobile.length !== 10) {
      throw new Error("Malformed token");
    }
    res.locals.customerMobile = mobile;
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Your OTP verification has expired. Please verify again." });
  }
}

// True when `mobileNumber` (as stored on a Customer/Draft) is the number the
// current request's OTP token was issued for.
export function ownsMobile(res: Response, mobileNumber: string | null | undefined): boolean {
  return !!mobileNumber && normalizeMobile(mobileNumber) === res.locals.customerMobile;
}
