import type { Request, Response } from "express";
import { Types } from "mongoose";
import { AuditLog, AUDIT_TARGET_TYPES } from "../models/auditLog.model";
import { containsRegex, escapeRegex } from "../lib/search";
import { Business, SUBSCRIPTION_STATUSES, type SubscriptionStatus } from "../models/business.model";
import { User } from "../models/user.model";
import { Route } from "../models/route.model";
import { Confirmation } from "../models/confirmation.model";
import { Report } from "../models/report.model";
import { Trip } from "../models/trip.model";
import { Payment } from "../models/payment.model";
import { badRequest, notFound } from "../lib/errors";
import { objectIdParam, pagination, queryString } from "../lib/request";
import { addDays } from "../lib/time";
import { setBusinessSubscription, subscriptionSummary } from "../services/subscription.service";
import { audit, pick, reasonFrom } from "../lib/audit";

const SUBSCRIPTION_FIELDS = ["subscriptionStatus", "trialEndDate", "subscriptionEndDate"] as const;

// Team-managed advertiser operations (PRD: "the team can add, update or remove
// a business listing's trial/paid status without a redeploy").

export const listBusinesses = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const status = queryString(req, "status");
    const filter: { subscriptionStatus?: SubscriptionStatus; businessName?: RegExp } = {};
    if (status) {
        if (!(SUBSCRIPTION_STATUSES as readonly string[]).includes(status)) throw badRequest("Invalid status filter");
        filter.subscriptionStatus = status as SubscriptionStatus;
    }
    const name = containsRegex(queryString(req, "q"));
    if (name) filter.businessName = name;

    const [businesses, total] = await Promise.all([
        Business.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate("ownerId", "email").lean(),
        Business.countDocuments(filter),
    ]);

    res.status(200).json({ success: true, count: businesses.length, total, page, limit, businesses });
};

/**
 * PATCH /api/admin/businesses/:businessId/subscription
 * { status: "trial" | "active" | "expired", days?: number, endDate?: ISO date }
 */
export const updateBusinessSubscription = async (req: Request, res: Response) => {
    const businessId = objectIdParam(req, "businessId");
    const status = req.body.status as SubscriptionStatus;

    let endDate: Date | null = null;
    if (status !== "expired") {
        if (req.body.endDate) endDate = new Date(req.body.endDate);
        else if (req.body.days) endDate = addDays(new Date(), Number(req.body.days));
        else throw badRequest("Provide days or endDate for a trial or active placement");

        if (endDate <= new Date()) throw badRequest("End date must be in the future");
    }

    const before = await Business.findById(businessId).select("businessName subscriptionStatus trialEndDate subscriptionEndDate").lean();
    if (!before) throw notFound("Business not found");

    const business = await setBusinessSubscription(businessId, status, endDate);
    if (!business) throw notFound("Business not found");

    await audit(req, {
        action: "business.subscription",
        targetType: "business",
        targetId: business._id,
        targetLabel: business.businessName,
        before: pick(before, SUBSCRIPTION_FIELDS),
        after: pick(business.toObject(), SUBSCRIPTION_FIELDS),
        reason: reasonFrom(req),
    });

    res.status(200).json({
        success: true,
        message: "Subscription updated",
        business: { id: business._id, businessName: business.businessName },
        subscription: subscriptionSummary(business),
    });
};

/** Headline numbers for the PRD's success metrics. */
export const getStats = async (_req: Request, res: Response) => {
    const now = new Date();
    const weekAgo = addDays(now, -7);
    const quarterAgo = addDays(now, -90);

    const [
        commuters,
        businesses,
        routes,
        highConfidenceRoutes,
        confirmationsThisWeek,
        pendingReports,
        activeTrips,
        activeAdvertisers,
        revenue,
    ] = await Promise.all([
        User.countDocuments({ role: "commuter" }),
        Business.estimatedDocumentCount(),
        Route.estimatedDocumentCount(),
        Route.countDocuments({ confidenceLevel: "High" }),
        Confirmation.countDocuments({ confirmedAt: { $gte: weekAgo } }),
        Report.countDocuments({ status: "pending" }),
        Trip.countDocuments({ status: "active" }),
        Business.countDocuments({ subscriptionStatus: "active", subscriptionEndDate: { $gt: now } }),
        Payment.aggregate<{ total: number; count: number }>([
            { $match: { status: "success", paidAt: { $gte: quarterAgo } } },
            { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
        ]),
    ]);

    res.status(200).json({
        success: true,
        stats: {
            commuters,
            businesses,
            routes,
            highConfidenceRoutes,
            confirmationsThisWeek,
            pendingReports,
            activeTrips,
            activeAdvertisers,
            revenueLast90Days: {
                amountInNaira: (revenue[0]?.total ?? 0) / 100,
                paidWeeksOrMonths: revenue[0]?.count ?? 0,
            },
        },
    });
};

// ==========================================
// PAYMENTS
// ==========================================

const PAYMENT_STATUSES = ["pending", "success", "failed"] as const;
const PAYMENT_PLANS = ["weekly", "monthly"] as const;

/** GET /api/admin/payments?status=&plan=&q=&page=&limit= (q matches the reference) */
export const listPayments = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const filter: Record<string, unknown> = {};

    const status = queryString(req, "status");
    if (status) {
        if (!(PAYMENT_STATUSES as readonly string[]).includes(status)) throw badRequest("Invalid status filter");
        filter.status = status;
    }
    const plan = queryString(req, "plan");
    if (plan) {
        if (!(PAYMENT_PLANS as readonly string[]).includes(plan)) throw badRequest("Invalid plan filter");
        filter.plan = plan;
    }
    const reference = containsRegex(queryString(req, "q"));
    if (reference) filter.reference = reference;

    const now = new Date();
    const revenueSince = (since: Date) =>
        Payment.aggregate<{ total: number }>([
            { $match: { status: "success", paidAt: { $gte: since } } },
            { $group: { _id: null, total: { $sum: "$amount" } } },
        ]).then((rows) => (rows[0]?.total ?? 0) / 100);

    const [payments, total, week, month, quarter] = await Promise.all([
        Payment.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select("reference amount currency plan status paidAt businessId userId createdAt")
            .populate("businessId", "businessName")
            .populate("userId", "email")
            .lean(),
        Payment.countDocuments(filter),
        revenueSince(addDays(now, -7)),
        revenueSince(addDays(now, -30)),
        revenueSince(addDays(now, -90)),
    ]);

    res.status(200).json({
        success: true,
        count: payments.length,
        total,
        page,
        limit,
        summary: { last7DaysNaira: week, last30DaysNaira: month, last90DaysNaira: quarter },
        payments: payments.map((payment) => ({ ...payment, amountInNaira: payment.amount / 100 })),
    });
};

// ==========================================
// AUDIT LOG (read-only)
// ==========================================

/** GET /api/admin/audit-log?adminId=&action=&targetType=&targetId=&page=&limit= */
export const listAuditLog = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const filter: Record<string, unknown> = {};

    for (const field of ["adminId", "targetId"] as const) {
        const value = queryString(req, field);
        if (value) {
            if (!Types.ObjectId.isValid(value)) throw badRequest(`Invalid ${field}`);
            filter[field] = new Types.ObjectId(value);
        }
    }
    const targetType = queryString(req, "targetType");
    if (targetType) {
        if (!(AUDIT_TARGET_TYPES as readonly string[]).includes(targetType)) throw badRequest("Invalid targetType");
        filter.targetType = targetType;
    }
    const action = queryString(req, "action")?.trim();
    // "route" matches every route.* action; "route.hide" matches exactly
    if (action) filter.action = action.includes(".") ? action : new RegExp(`^${escapeRegex(action)}\\.`);

    const [entries, total] = await Promise.all([
        AuditLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select("-expiresAt")
            .populate("adminId", "fullName email")
            .lean(),
        AuditLog.countDocuments(filter),
    ]);

    res.status(200).json({ success: true, count: entries.length, total, page, limit, entries });
};
