"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.byMobile = exports.byIp = void 0;
exports.rateLimit = rateLimit;
// Small fixed-window, in-memory limiter. Good enough for a single backend
// instance; if this is ever scaled out horizontally, move the counters to a
// shared store (e.g. Redis) so the limits apply across instances.
function rateLimit({ windowMs, max, key, message }) {
    const hits = new Map();
    setInterval(() => {
        const now = Date.now();
        for (const [k, entry] of hits) {
            if (entry.resetAt <= now)
                hits.delete(k);
        }
    }, windowMs).unref();
    return (req, res, next) => {
        const bucket = key(req);
        if (!bucket)
            return next();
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
const byIp = (prefix) => (req) => `${prefix}:ip:${req.ip}`;
exports.byIp = byIp;
const byMobile = (prefix) => (req) => {
    const digits = String(req.body?.mobileNumber ?? "").replace(/\D/g, "").slice(-10);
    return digits ? `${prefix}:mobile:${digits}` : null;
};
exports.byMobile = byMobile;
//# sourceMappingURL=rateLimit.js.map