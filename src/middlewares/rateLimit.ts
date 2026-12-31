import { Request, Response, NextFunction } from "express";

interface RateLimitOptions {
  windowMs: number;
  max: number;
  // Bucket key for the request; return null to skip limiting it.
  key: (req: Request) => string | null;
  message: string;
}

// Small fixed-window, in-memory limiter. Good enough for a single backend
// instance; if this is ever scaled out horizontally, move the counters to a
// shared store (e.g. Redis) so the limits apply across instances.
export function rateLimit({ windowMs, max, key, message }: RateLimitOptions) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(k);
    }
  }, windowMs).unref();

  return (req: Request, res: Response, next: NextFunction): any => {
    const bucket = key(req);
    if (!bucket) return next();

    const now = Date.now();
    let entry = hits.get(bucket);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(bucket, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ success: false, message });
    }
    next();
  };
}

export const byIp = (prefix: string) => (req: Request) => `${prefix}:ip:${req.ip}`;

export const byMobile = (prefix: string) => (req: Request) => {
  const digits = String(req.body?.mobileNumber ?? "").replace(/\D/g, "").slice(-10);
  return digits ? `${prefix}:mobile:${digits}` : null;
};
