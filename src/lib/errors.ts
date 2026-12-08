/**
 * An error with an HTTP status. Throw it from any controller or service; the
 * central error handler turns it into `{ success: false, message }`.
 * Express 5 forwards rejected promises from async handlers automatically.
 */
export class AppError extends Error {
    constructor(
        public readonly statusCode: number,
        message: string,
        public readonly details?: unknown
    ) {
        super(message);
        this.name = "AppError";
    }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, message, details);
export const unauthorized = (message = "Not authorized") => new AppError(401, message);
export const forbidden = (message = "Not authorized to access this route") => new AppError(403, message);
export const notFound = (message = "Not found") => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);
export const tooManyRequests = (message: string) => new AppError(429, message);
export const serviceUnavailable = (message: string) => new AppError(503, message);

export const isDuplicateKeyError = (error: unknown): boolean =>
    typeof error === "object" && error !== null && (error as { code?: number }).code === 11000;
