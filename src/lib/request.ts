import type { Request } from "express";
import { Types } from "mongoose";
import { badRequest, unauthorized } from "./errors";
import type { AuthUser } from "../middleware/auth";

/** The authenticated user. Use only on routes behind `protect`. */
export const currentUser = (req: Request): AuthUser => {
    if (!req.user) throw unauthorized();
    return req.user;
};

export const param = (req: Request, name: string): string => {
    const value = req.params[name];
    if (typeof value !== "string" || value.length === 0) {
        throw badRequest(`${name} is required`);
    }
    return value;
};

export const objectIdParam = (req: Request, name: string): Types.ObjectId => {
    const value = param(req, name);
    if (!Types.ObjectId.isValid(value)) {
        throw badRequest(`Invalid ${name} format`);
    }
    return new Types.ObjectId(value);
};

/** First string value of a query parameter (Express may give string | string[]). */
export const queryString = (req: Request, name: string): string | undefined => {
    const raw = req.query[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === "string" ? value : undefined;
};

export const queryNumber = (req: Request, name: string): number | undefined => {
    const value = queryString(req, name);
    if (value === undefined || value.trim() === "") return undefined;
    return Number(value);
};

/** Bounded `page`/`limit` pagination from the query string. */
export const pagination = (req: Request, defaultLimit: number, maxLimit: number) => {
    const rawLimit = queryNumber(req, "limit");
    const rawPage = queryNumber(req, "page");

    if (rawLimit !== undefined && (!Number.isInteger(rawLimit) || rawLimit <= 0)) {
        throw badRequest("Limit must be a positive whole number");
    }
    if (rawPage !== undefined && (!Number.isInteger(rawPage) || rawPage <= 0)) {
        throw badRequest("Page must be a positive whole number");
    }

    const limit = Math.min(rawLimit ?? defaultLimit, maxLimit);
    const page = rawPage ?? 1;

    return { limit, page, skip: (page - 1) * limit };
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
