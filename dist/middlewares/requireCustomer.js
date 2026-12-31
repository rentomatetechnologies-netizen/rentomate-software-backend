"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeMobile = normalizeMobile;
exports.mobileVariants = mobileVariants;
exports.signCustomerToken = signCustomerToken;
exports.requireCustomer = requireCustomer;
exports.ownsMobile = ownsMobile;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
// Customer-facing endpoints are only usable after the person proves they own
// a mobile number via OTP. verifyOtp hands back this token; every customer
// route then checks that the record it touches belongs to that number.
const CUSTOMER_TOKEN_AUDIENCE = "akvinz-customer";
const CUSTOMER_TOKEN_TTL = "1h";
function normalizeMobile(value) {
    return String(value ?? "").replace(/\D/g, "").slice(-10);
}
// Mobile numbers are stored both as bare 10 digits (self-registration) and
// with a country code (admin-created customers), so lookups try every form.
function mobileVariants(mobile10) {
    return [mobile10, `+91${mobile10}`, `91${mobile10}`];
}
function signCustomerToken(mobileNumber) {
    return jsonwebtoken_1.default.sign({ mobile: normalizeMobile(mobileNumber) }, env_1.env.customer.jwtSecret, {
        algorithm: "HS256",
        audience: CUSTOMER_TOKEN_AUDIENCE,
        expiresIn: CUSTOMER_TOKEN_TTL,
    });
}
function requireCustomer(req, res, next) {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!token) {
        return res.status(401).json({ success: false, message: "Please verify your mobile number with OTP first." });
    }
    try {
        const payload = jsonwebtoken_1.default.verify(token, env_1.env.customer.jwtSecret, {
            algorithms: ["HS256"],
            audience: CUSTOMER_TOKEN_AUDIENCE,
        });
        const mobile = normalizeMobile(payload.mobile);
        if (mobile.length !== 10) {
            throw new Error("Malformed token");
        }
        res.locals.customerMobile = mobile;
        next();
    }
    catch {
        return res.status(401).json({ success: false, message: "Your OTP verification has expired. Please verify again." });
    }
}
// True when `mobileNumber` (as stored on a Customer/Draft) is the number the
// current request's OTP token was issued for.
function ownsMobile(res, mobileNumber) {
    return !!mobileNumber && normalizeMobile(mobileNumber) === res.locals.customerMobile;
}
//# sourceMappingURL=requireCustomer.js.map