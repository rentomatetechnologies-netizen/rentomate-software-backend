"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_TOKEN_AUDIENCE = void 0;
exports.requireAdmin = requireAdmin;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
exports.ADMIN_TOKEN_AUDIENCE = "akvinz-admin";
function requireAdmin(req, res, next) {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!token) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    try {
        // Pinning the algorithm and audience keeps a customer OTP token (signed
        // with the same secret when CUSTOMER_JWT_SECRET is unset) from ever
        // being accepted as an admin token.
        const payload = jsonwebtoken_1.default.verify(token, env_1.env.admin.jwtSecret, {
            algorithms: ["HS256"],
            audience: exports.ADMIN_TOKEN_AUDIENCE,
        });
        if (payload.role !== "admin") {
            throw new Error("Not an admin token");
        }
        next();
    }
    catch (error) {
        return res.status(401).json({ success: false, message: "Invalid or expired token" });
    }
}
//# sourceMappingURL=requireAdmin.js.map