import express, { Request, Response, NextFunction } from "express";
import multer from "multer";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import morgan from "morgan";
import { env } from "./config/env";
import routes from "./routes";
import { razorpayWebhook, razorpayxWebhook } from "./controllers/webhook.controller";
import { UploadRejectedError } from "./middlewares/upload.middleware";

const app = express();
app.set("trust proxy", env.trustProxy);

app.use(cors({
  origin(origin, callback) {
    if (!origin || env.corsOrigins.includes("*") || env.corsOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true,
}));
app.use(helmet());
app.use(compression());
app.use(morgan("dev"));

// Registered ahead of express.json() with a raw-body parser: Razorpay's
// webhook signature is an HMAC over the exact request bytes, which the JSON
// parser would otherwise consume and reserialize (breaking the signature).
app.post("/api/webhooks/razorpay", express.raw({ type: "application/json" }), razorpayWebhook);
app.post("/api/webhooks/razorpayx/payout", express.raw({ type: "application/json" }), razorpayxWebhook);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

// Uploaded KYC documents are NOT served publicly any more — admins fetch
// them through the authenticated GET /api/admin/files/:filename route.

app.use("/api", routes);

// Turns upload rejections (wrong type, too large) and any other uncaught
// error into a JSON response instead of Express's default HTML page, which
// in development would include a stack trace.
app.use((err: any, _req: Request, res: Response, next: NextFunction): any => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE" ? "File is too large (max 10 MB)." : err.message;
    return res.status(400).json({ success: false, message });
  }
  if (err instanceof UploadRejectedError) {
    return res.status(400).json({ success: false, message: err.message });
  }
  console.error("Unhandled error:", err);
  return res.status(500).json({ success: false, message: "Something went wrong" });
});

export default app;
