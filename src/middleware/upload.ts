import path from "node:path";
import multer from "multer";
import { badRequest } from "../lib/errors";

const ALLOWED_EXTENSIONS = new Set([".jpeg", ".jpg", ".png", ".gif", ".webp"]);

// Images are held in memory only long enough to stream them to Cloudinary.
export const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 5 },
    fileFilter: (_req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        const isValidMime = file.mimetype.startsWith("image/") || file.mimetype === "application/octet-stream";

        if (ALLOWED_EXTENSIONS.has(extension) && isValidMime) {
            cb(null, true);
        } else {
            cb(badRequest("Only JPEG, JPG, PNG, GIF, and WEBP images are allowed"));
        }
    },
});
