import type { Request, Response } from "express";
import { User, USER_ROLES, USER_STATUSES, type UserRole, type UserStatus } from "../models/user.model";
import { Business } from "../models/business.model";
import { Confirmation } from "../models/confirmation.model";
import { Report } from "../models/report.model";
import { Trip } from "../models/trip.model";
import { Review } from "../models/review.model";
import { PushSubscription } from "../models/pushSubscription.model";
import { badRequest, notFound } from "../lib/errors";
import { currentUser, objectIdParam, pagination, queryString } from "../lib/request";
import { containsRegex } from "../lib/search";
import { audit, reasonFrom } from "../lib/audit";
import { forgetAuthUser } from "../middleware/auth";

// Admin user management (portal v1: search, detail, verify, suspend).
// Trusted contacts, trip locations, passwords and OTPs are never returned.

const LIST_FIELDS = "fullName businessName email role isVerified status createdAt";
const DETAIL_FIELDS =
    "fullName businessName email role category businessAddress isVerified status suspendedReason suspendedAt profilePicture createdAt updatedAt";

const userLabel = (user: { email?: string | null }) => user.email ?? "user";

/** GET /api/admin/users?q=&role=&verified=&status=&page=&limit= */
export const listUsers = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const filter: Record<string, unknown> = {};

    const regex = containsRegex(queryString(req, "q"));
    if (regex) filter.$or = [{ fullName: regex }, { businessName: regex }, { email: regex }];

    const role = queryString(req, "role");
    if (role) {
        if (!(USER_ROLES as readonly string[]).includes(role)) throw badRequest("Invalid role filter");
        filter.role = role as UserRole;
    }

    const status = queryString(req, "status");
    if (status) {
        if (!(USER_STATUSES as readonly string[]).includes(status)) throw badRequest("Invalid status filter");
        // Accounts created before `status` existed count as active
        filter.status = status === "active" ? { $ne: "suspended" } : status;
    }

    const verified = queryString(req, "verified");
    if (verified === "true" || verified === "false") filter.isVerified = verified === "true";

    const [users, total] = await Promise.all([
        User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).select(LIST_FIELDS).lean(),
        User.countDocuments(filter),
    ]);

    res.status(200).json({
        success: true,
        count: users.length,
        total,
        page,
        limit,
        users: users.map((user) => ({ ...user, status: user.status ?? "active" })),
    });
};

/** GET /api/admin/users/:userId */
export const getUser = async (req: Request, res: Response) => {
    const userId = objectIdParam(req, "userId");

    const user = await User.findById(userId).select(`${DETAIL_FIELDS} +savedRoutes trustedContacts`).lean();
    if (!user) throw notFound("User not found");

    const [confirmations, reports, trips, reviews, pushDevices, business] = await Promise.all([
        Confirmation.countDocuments({ userId }),
        Report.countDocuments({ userId }),
        Trip.countDocuments({ userId }),
        Review.countDocuments({ userId }),
        PushSubscription.countDocuments({ userId }),
        user.role === "business"
            ? Business.findOne({ ownerId: userId })
                  .select("businessName category subscriptionStatus trialEndDate subscriptionEndDate")
                  .lean()
            : null,
    ]);

    const { savedRoutes, trustedContacts, ...profile } = user;

    res.status(200).json({
        success: true,
        user: { ...profile, status: profile.status ?? "active" },
        counts: {
            confirmations,
            reports,
            trips,
            reviews,
            pushDevices,
            savedRoutes: savedRoutes?.length ?? 0,
            // A count only: who the contacts are stays private
            trustedContacts: trustedContacts?.length ?? 0,
        },
        business,
    });
};

const USER_ACTIONS = ["verify", "suspend", "unsuspend"] as const;
type UserAction = (typeof USER_ACTIONS)[number];

/**
 * PATCH /api/admin/users/:userId
 * { action: "verify" | "suspend" | "unsuspend", reason?: string }
 * A reason is required to suspend.
 */
export const updateUser = async (req: Request, res: Response) => {
    const admin = currentUser(req);
    const userId = objectIdParam(req, "userId");
    const action = req.body.action as UserAction;
    const reason = reasonFrom(req);

    const user = await User.findById(userId).select("email role isVerified status suspendedReason").lean();
    if (!user) throw notFound("User not found");

    const before = { isVerified: user.isVerified, status: user.status ?? "active" };
    let $set: Record<string, unknown>;
    let $unset: Record<string, 1> | undefined;

    switch (action) {
        case "verify":
            if (user.isVerified) throw badRequest("This account is already verified");
            $set = { isVerified: true };
            $unset = { otp: 1, otpExpiry: 1, otpAttempts: 1 };
            break;
        case "suspend":
            if (String(userId) === String(admin._id)) throw badRequest("You can't suspend your own account");
            if (user.status === "suspended") throw badRequest("This account is already suspended");
            if (!reason) throw badRequest("Give a reason for suspending this account");
            $set = { status: "suspended" satisfies UserStatus, suspendedReason: reason, suspendedAt: new Date() };
            break;
        case "unsuspend":
            if (user.status !== "suspended") throw badRequest("This account is not suspended");
            $set = { status: "active" satisfies UserStatus };
            $unset = { suspendedReason: 1, suspendedAt: 1 };
            break;
        default:
            throw badRequest("Unknown action");
    }

    const updated = await User.findByIdAndUpdate(
        userId,
        { $set, ...($unset && { $unset }) },
        { returnDocument: "after", runValidators: true }
    )
        .select(DETAIL_FIELDS)
        .lean();
    if (!updated) throw notFound("User not found");

    // Takes effect on this instance at once; other instances within a minute
    forgetAuthUser(userId);

    await audit(req, {
        action: `user.${action}`,
        targetType: "user",
        targetId: userId,
        targetLabel: userLabel(user),
        before,
        after: { isVerified: updated.isVerified, status: updated.status ?? "active" },
        reason,
    });

    res.status(200).json({ success: true, message: "User updated", user: { ...updated, status: updated.status ?? "active" } });
};

export { USER_ACTIONS };
