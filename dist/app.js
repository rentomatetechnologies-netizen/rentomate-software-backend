"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const multer_1 = __importDefault(require("multer"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const compression_1 = __importDefault(require("compression"));
const morgan_1 = __importDefault(require("morgan"));
const env_1 = require("./config/env");
const routes_1 = __importDefault(require("./routes"));
const webhook_controller_1 = require("./controllers/webhook.controller");
const upload_middleware_1 = require("./middlewares/upload.middleware");
const app = (0, express_1.default)();
app.set("trust proxy", env_1.env.trustProxy);
app.use((0, cors_1.default)({
    origin(origin, callback) {
        if (!origin || env_1.env.corsOrigins.includes("*") || env_1.env.corsOrigins.includes(origin)) {
            callback(null, true);
            return;
        }
        callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
}));
app.use((0, helmet_1.default)());
app.use((0, compression_1.default)());
app.use((0, morgan_1.default)("dev"));
// Registered ahead of express.json() with a raw-body parser: Razorpay's
// webhook signature is an HMAC over the exact request bytes, which the JSON
// parser would otherwise consume and reserialize (breaking the signature).
app.post("/api/webhooks/razorpay", express_1.default.raw({ type: "application/json" }), webhook_controller_1.razorpayWebhook);
app.post("/api/webhooks/razorpayx/payout", express_1.default.raw({ type: "application/json" }), webhook_controller_1.razorpayxWebhook);
app.use(express_1.default.json());
app.use(express_1.default.urlencoded({ extended: true }));
app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
});
// Uploaded KYC documents are NOT served publicly any more — admins fetch
// them through the authenticated GET /api/admin/files/:filename route.
app.use("/api", routes_1.default);
// Turns upload rejections (wrong type, too large) and any other uncaught
// error into a JSON response instead of Express's default HTML page, which
// in development would include a stack trace.
app.use((err, _req, res, next) => {
    if (res.headersSent)
        return next(err);
    if (err instanceof multer_1.default.MulterError) {
        const message = err.code === "LIMIT_FILE_SIZE" ? "File is too large (max 10 MB)." : err.message;
        return res.status(400).json({ success: false, message });
    }
    if (err instanceof upload_middleware_1.UploadRejectedError) {
        return res.status(400).json({ success: false, message: err.message });
    }
    console.error("Unhandled error:", err);
    return res.status(500).json({ success: false, message: "Something went wrong" });
});
exports.default = app;
//# sourceMappingURL=app.js.map