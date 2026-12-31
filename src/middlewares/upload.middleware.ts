import multer from "multer";
import crypto from "crypto";
import fs from "fs";
import { env } from "../config/env";

// Uploaded documents (Aadhar/PAN/residence proof) are stored outside the repo,
// in a folder configured via env so it survives deploys and isn't committed to git.
if (!fs.existsSync(env.uploadDir)) {
  fs.mkdirSync(env.uploadDir, { recursive: true });
}

// Only document/photo types are accepted. The stored extension comes from
// this map (not the client's filename), so an upload can never land on disk
// as .html/.svg/.js and be rendered as a page.
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "application/pdf": ".pdf",
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export class UploadRejectedError extends Error {}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, env.uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = ALLOWED_TYPES[file.mimetype] ?? "";
    cb(null, `${file.fieldname}-${Date.now()}-${crypto.randomBytes(12).toString("hex")}${ext}`);
  },
});

export const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 10 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_TYPES[file.mimetype]) {
      cb(null, true);
      return;
    }
    cb(new UploadRejectedError("Only JPG, PNG, WEBP, HEIC images or PDF files can be uploaded."));
  },
});
