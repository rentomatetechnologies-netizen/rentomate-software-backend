"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.upload = exports.UploadRejectedError = exports.MAX_UPLOAD_BYTES = void 0;
const multer_1 = __importDefault(require("multer"));
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const env_1 = require("../config/env");
// Uploaded documents (Aadhar/PAN/residence proof) are stored outside the repo,
// in a folder configured via env so it survives deploys and isn't committed to git.
if (!fs_1.default.existsSync(env_1.env.uploadDir)) {
    fs_1.default.mkdirSync(env_1.env.uploadDir, { recursive: true });
}
// Only document/photo types are accepted. The stored extension comes from
// this map (not the client's filename), so an upload can never land on disk
// as .html/.svg/.js and be rendered as a page.
const ALLOWED_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "application/pdf": ".pdf",
};
exports.MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
class UploadRejectedError extends Error {
}
exports.UploadRejectedError = UploadRejectedError;
const storage = multer_1.default.diskStorage({
    destination: (req, file, cb) => {
        cb(null, env_1.env.uploadDir);
    },
    filename: (req, file, cb) => {
        const ext = ALLOWED_TYPES[file.mimetype] ?? "";
        cb(null, `${file.fieldname}-${Date.now()}-${crypto_1.default.randomBytes(12).toString("hex")}${ext}`);
    },
});
exports.upload = (0, multer_1.default)({
    storage,
    limits: { fileSize: exports.MAX_UPLOAD_BYTES, files: 10 },
    fileFilter: (req, file, cb) => {
        if (ALLOWED_TYPES[file.mimetype]) {
            cb(null, true);
            return;
        }
        cb(new UploadRejectedError("Only JPG, PNG, WEBP, HEIC images or PDF files can be uploaded."));
    },
});
//# sourceMappingURL=upload.middleware.js.map