"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.serveUploadedFile = serveUploadedFile;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const env_1 = require("../config/env");
// Admin-only access to uploaded documents (Aadhaar, PAN, proofs). The stored
// URLs still look like `${BASE_URL}/uploads/<filename>`; the dashboard takes
// the filename from them and fetches it here with its admin token.
function serveUploadedFile(req, res) {
    const filename = path_1.default.basename(String(req.params.filename || ""));
    if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.startsWith(".")) {
        return res.status(400).json({ success: false, message: "Invalid file name" });
    }
    const uploadRoot = path_1.default.resolve(env_1.env.uploadDir);
    const fullPath = path_1.default.join(uploadRoot, filename);
    if (!fullPath.startsWith(uploadRoot + path_1.default.sep) || !fs_1.default.existsSync(fullPath)) {
        return res.status(404).json({ success: false, message: "File not found" });
    }
    res.setHeader("Cache-Control", "private, no-store");
    // Even if an old (pre-filter) upload is HTML/SVG, never let it run script.
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.sendFile(fullPath);
}
//# sourceMappingURL=file.controller.js.map