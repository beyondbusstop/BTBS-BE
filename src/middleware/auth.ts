import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import { LRUCache } from "lru-cache";
import { env } from "../config/env";
import { User, type UserRole, type UserStatus } from "../models/user.model";
import { forbidden, unauthorized } from "../lib/errors";

/** The signed-in user attached to `req.user`. Never contains secrets. */
export interface AuthUser {
    _id: Types.ObjectId;
    role: UserRole;
    email: string;
    fullName?: string | null;
    businessName?: string | null;
    category?: string | null;
    businessAddress?: string | null;
    isVerified?: boolean | null;
    status?: UserStatus | null;
    profilePicture?: string | null;
    trustedContacts?: { name: string; email: string }[];
    timestamp?: Date | null;
    createdAt?: Date;
    updatedAt?: Date;
}

const PUBLIC_USER_FIELDS =
    "fullName businessName email category businessAddress role isVerified status profilePicture trustedContacts timestamp createdAt updatedAt";

// Every authenticated request used to cost a database round trip. A short
// in-process cache removes that for active users; profile changes call
// forgetAuthUser() so this instance is never stale, and other instances
// catch up within the TTL.
const userCache = new LRUCache<string, AuthUser>({ max: 20_000, ttl: 60_000 });

export const forgetAuthUser = (userId: Types.ObjectId | string): void => {
    userCache.delete(String(userId));
};

const loadAuthUser = async (userId: string): Promise<AuthUser | null> => {
    const cachedUser = userCache.get(userId);
    if (cachedUser) return cachedUser;

    if (!Types.ObjectId.isValid(userId)) return null;

    const user = await User.findById(userId).select(PUBLIC_USER_FIELDS).lean<AuthUser>();
    if (user) userCache.set(userId, user);
    return user;
};

// Admin sessions are shorter than commuter sessions (admin portal PRD)
const ADMIN_TOKEN_EXPIRES_IN = "8h";

export const signToken = (userId: Types.ObjectId | string, role: UserRole): string =>
    jwt.sign({ id: String(userId), role }, env.jwtSecret, {
        expiresIn: (role === "admin" ? ADMIN_TOKEN_EXPIRES_IN : env.jwtExpiresIn) as jwt.SignOptions["expiresIn"],
    });

export const SUSPENDED_MESSAGE = "This account has been suspended. Contact support if you think this is a mistake.";

export const isSuspended = (user: { status?: string | null }): boolean => user.status === "suspended";

/** Returns the user id in a valid token, or null. Throws nothing. */
export const verifyTokenSafely = (token: string | undefined): string | null => {
    if (!token) return null;
    try {
        const decoded = jwt.verify(token, env.jwtSecret) as { id?: unknown };
        return typeof decoded.id === "string" ? decoded.id : null;
    } catch {
        return null;
    }
};

const bearerToken = (req: Request): string | undefined => {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
        return header.slice(7).trim() || undefined;
    }
    return undefined;
};

export const protect = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = bearerToken(req);
    if (!token) throw unauthorized("Not authorized, no token");

    let decoded: { id?: unknown };
    try {
        decoded = jwt.verify(token, env.jwtSecret) as { id?: unknown };
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            throw unauthorized("Session expired, please log in again");
        }
        throw unauthorized("Not authorized, token failed");
    }

    const user = typeof decoded.id === "string" ? await loadAuthUser(decoded.id) : null;
    if (!user) throw unauthorized("User not found");
    if (isSuspended(user)) throw forbidden(SUSPENDED_MESSAGE);

    req.user = user;
    next();
};

/** Attaches req.user when a valid token is present; anonymous access otherwise. */
export const optionalAuth = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const userId = verifyTokenSafely(bearerToken(req));
    if (userId) {
        const user = await loadAuthUser(userId);
        if (user && !isSuspended(user)) req.user = user;
    }
    next();
};

export const authorize =
    (...roles: UserRole[]) =>
    (req: Request, _res: Response, next: NextFunction): void => {
        if (!req.user) throw unauthorized();
        if (!roles.includes(req.user.role)) throw forbidden();
        next();
    };
