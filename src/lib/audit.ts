import type { Request } from "express";
import type { Types } from "mongoose";
import { AuditLog, type AuditTargetType } from "../models/auditLog.model";
import { currentUser } from "./request";

export interface AuditInput {
    action: string;
    targetType: AuditTargetType;
    targetId: Types.ObjectId | string;
    targetLabel?: string;
    before?: unknown;
    after?: unknown;
    reason?: string;
}

/**
 * Records an admin change. Awaited (not fire-and-forget) so a change is never
 * reported as done without its audit entry.
 */
export const audit = async (req: Request, input: AuditInput): Promise<void> => {
    await AuditLog.create({ adminId: currentUser(req)._id, ...input });
};

/** Copies only the named fields, so audit entries hold what changed and nothing else. */
export const pick = <T extends object>(source: T | null | undefined, fields: readonly string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (!source) return out;
    for (const field of fields) {
        const value = (source as Record<string, unknown>)[field];
        if (value !== undefined) out[field] = value;
    }
    return out;
};

/** Optional free-text reason from the request body, trimmed and capped. */
export const reasonFrom = (req: Request): string | undefined => {
    const raw = (req.body as { reason?: unknown } | undefined)?.reason;
    if (typeof raw !== "string") return undefined;
    const reason = raw.trim().slice(0, 500);
    return reason || undefined;
};
