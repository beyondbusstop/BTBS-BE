import crypto from "node:crypto";
import { env } from "../config/env";

export const OTP_TTL_MINUTES = 5;
export const MAX_OTP_ATTEMPTS = 5;

/** Cryptographically secure 6-digit OTP (Math.random is predictable). */
export const generateOtp = (): { otp: string; expiresAt: Date } => ({
    otp: crypto.randomInt(100_000, 1_000_000).toString(),
    expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
});

/** OTPs are stored hashed so a database leak doesn't expose live codes. */
export const hashOtp = (otp: string): string =>
    crypto.createHmac("sha256", env.jwtSecret).update(String(otp)).digest("hex");

export const otpMatches = (candidate: unknown, storedHash: string | null | undefined): boolean => {
    if (typeof candidate !== "string" || !storedHash) return false;

    const a = Buffer.from(hashOtp(candidate.trim()), "hex");
    const b = Buffer.from(storedHash, "hex");

    return a.length === b.length && crypto.timingSafeEqual(a, b);
};
