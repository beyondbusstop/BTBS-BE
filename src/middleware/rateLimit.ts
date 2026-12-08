import type { Request } from "express";
import { rateLimit, ipKeyGenerator, type Options } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { getRedis } from "../config/redis";
import { verifyTokenSafely } from "./auth";

// Rate limits protect the API (and the paid Google / email APIs behind it)
// from abuse. With REDIS_URL set the counters are shared by every instance;
// otherwise each instance counts on its own.

const clientIp = (req: Request): string => ipKeyGenerator(req.ip ?? "unknown");

// Many Nigerian mobile users share a carrier IP (CGNAT), so signed-in traffic
// is limited per user rather than per IP where possible.
const userOrIpKey = (req: Request): string => {
    const header = req.headers.authorization;
    const userId = header?.startsWith("Bearer ") ? verifyTokenSafely(header.slice(7)) : null;
    return userId ? `user:${userId}` : `ip:${clientIp(req)}`;
};

const emailAndIpKey = (req: Request): string => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    return `${clientIp(req)}:${email}`;
};

const createLimiter = (name: string, options: Partial<Options>) => {
    const redis = getRedis();

    return rateLimit({
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (_req, res, _next, opts) => {
            res.status(opts.statusCode).json({
                success: false,
                message: typeof opts.message === "string" ? opts.message : "Too many requests. Please try again later.",
            });
        },
        ...(redis && {
            store: new RedisStore({
                prefix: `btbs:rl:${name}:`,
                sendCommand: (command: string, ...args: string[]) =>
                    redis.call(command, ...args) as Promise<RedisReply>,
            }),
            // Keep serving if Redis is briefly unavailable
            passOnStoreError: true,
        }),
        ...options,
    });
};

/** Broad ceiling for all API traffic. */
export const apiLimiter = createLimiter("api", {
    windowMs: 60_000,
    limit: 300,
    keyGenerator: userOrIpKey,
    message: "Too many requests. Please slow down and try again shortly.",
});

/** Login, registration and OTP sending: slows credential stuffing and email spam. */
export const authLimiter = createLimiter("auth", {
    windowMs: 15 * 60_000,
    limit: 20,
    keyGenerator: emailAndIpKey,
    message: "Too many attempts. Please wait a few minutes and try again.",
});

/** OTP checks: a 6-digit code must not be brute-forceable. */
export const otpLimiter = createLimiter("otp", {
    windowMs: 15 * 60_000,
    limit: 10,
    keyGenerator: emailAndIpKey,
    message: "Too many attempts. Please wait a few minutes and try again.",
});

/** Endpoints that call paid Google Maps APIs. */
export const mapsLimiter = createLimiter("maps", {
    windowMs: 60_000,
    limit: 60,
    keyGenerator: userOrIpKey,
    message: "Too many location searches. Please wait a moment and try again.",
});

/** Writes from commuters (confirmations, reports, reviews, trip notifications). */
export const writeLimiter = createLimiter("write", {
    windowMs: 60 * 60_000,
    limit: 60,
    keyGenerator: userOrIpKey,
    message: "You're doing that too often. Please try again later.",
});

/** Admin portal writes: 60 a minute per admin (PRD). Reads are not limited here. */
export const adminWriteLimiter = createLimiter("admin-write", {
    windowMs: 60_000,
    limit: 60,
    keyGenerator: userOrIpKey,
    skip: (req) => req.method === "GET" || req.method === "HEAD",
    message: "Too many changes in a minute. Please wait a moment.",
});
