import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import multer from "multer";
import { AppError, isDuplicateKeyError } from "../lib/errors";
import { logger } from "../lib/logger";

export const notFoundHandler = (req: Request, res: Response): void => {
    res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.path}` });
};

// Central error handler: one response shape ({ success: false, message }),
// and internal error details are logged, never sent to the client.
export const errorHandler = (error: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;

    if (error instanceof AppError) {
        res.status(error.statusCode).json({
            success: false,
            message: error.message,
            ...(error.details !== undefined && { errors: error.details }),
        });
        return;
    }

    if (error instanceof mongoose.Error.ValidationError) {
        const first = Object.values(error.errors)[0];
        res.status(400).json({ success: false, message: first?.message ?? "Invalid data" });
        return;
    }

    if (error instanceof mongoose.Error.CastError) {
        res.status(400).json({ success: false, message: `Invalid ${error.path}` });
        return;
    }

    if (isDuplicateKeyError(error)) {
        res.status(409).json({ success: false, message: "That record already exists" });
        return;
    }

    if (error instanceof multer.MulterError) {
        const message = error.code === "LIMIT_FILE_SIZE" ? "Each image must be 5MB or smaller" : error.message;
        res.status(400).json({ success: false, message });
        return;
    }

    // Malformed JSON body
    if ((error as { type?: string }).type === "entity.parse.failed") {
        res.status(400).json({ success: false, message: "Request body is not valid JSON" });
        return;
    }

    if ((error as { type?: string }).type === "entity.too.large") {
        res.status(413).json({ success: false, message: "Request body is too large" });
        return;
    }

    logger.error({ err: error, method: req.method, url: req.originalUrl }, "Unhandled request error");
    res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
};
