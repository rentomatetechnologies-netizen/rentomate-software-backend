import { Request, Response } from "express";
import fs from "fs";
import path from "path";
import { env } from "../config/env";

// Admin-only access to uploaded documents (Aadhaar, PAN, proofs). The stored
// URLs still look like `${BASE_URL}/uploads/<filename>`; the dashboard takes
// the filename from them and fetches it here with its admin token.
export function serveUploadedFile(req: Request<{ filename: string }>, res: Response): any {
  const filename = path.basename(String(req.params.filename || ""));
  if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.startsWith(".")) {
    return res.status(400).json({ success: false, message: "Invalid file name" });
  }

  const uploadRoot = path.resolve(env.uploadDir);
  const fullPath = path.join(uploadRoot, filename);
  if (!fullPath.startsWith(uploadRoot + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  res.setHeader("Cache-Control", "private, no-store");
  // Even if an old (pre-filter) upload is HTML/SVG, never let it run script.
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.sendFile(fullPath);
}
