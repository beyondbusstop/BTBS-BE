import type { Types } from "mongoose";
import { Business, type BusinessDocument, type SubscriptionStatus } from "../models/business.model";
import { Payment, type PaymentDocument } from "../models/payment.model";
import { PLANS, type PlanName } from "../lib/paystack";
import { addDays } from "../lib/time";
import { invalidate } from "../lib/cache";
import { logger } from "../lib/logger";
import { notify } from "./notification.service";
import { formatLagosTime } from "../lib/time";

/** True while a business's trial or paid Boosted Placement is running. */
export const isPlacementActive = (
    business: Pick<BusinessDocument, "subscriptionStatus" | "trialEndDate" | "subscriptionEndDate">,
    now = new Date()
): boolean => {
    if (business.subscriptionStatus === "trial") {
        return !business.trialEndDate || business.trialEndDate > now;
    }
    if (business.subscriptionStatus === "active") {
        return !business.subscriptionEndDate || business.subscriptionEndDate > now;
    }
    return false;
};

/** Flips a lapsed trial/subscription to "expired" (and persists it). */
export const refreshSubscriptionStatus = async (business: BusinessDocument): Promise<BusinessDocument> => {
    if (business.subscriptionStatus !== "expired" && !isPlacementActive(business)) {
        business.subscriptionStatus = "expired";
        business.isPremium = false;
        await business.save();
    }
    return business;
};

export const subscriptionSummary = (business: BusinessDocument, now = new Date()) => {
    let expiresAt: Date | null = null;

    if (business.subscriptionStatus === "trial") expiresAt = business.trialEndDate ?? null;
    if (business.subscriptionStatus === "active") expiresAt = business.subscriptionEndDate ?? null;

    const daysRemaining = expiresAt
        ? Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)))
        : 0;

    return {
        status: business.subscriptionStatus as SubscriptionStatus,
        isPremium: business.isPremium,
        expiresAt,
        daysRemaining,
    };
};

/**
 * Marks a payment successful and extends the business's Boosted Placement.
 * Safe to call from both the verify endpoint and the Paystack webhook: the
 * payment is claimed atomically, so it is applied exactly once.
 * Returns the claimed payment, or null if it had already been applied.
 */
export const applySuccessfulPayment = async (payment: PaymentDocument): Promise<PaymentDocument | null> => {
    const business = await Business.findById(payment.businessId);
    if (!business) {
        logger.warn({ paymentId: payment._id }, "Payment has no business account");
        return null;
    }

    const now = new Date();

    // If the vendor already has an active subscription, extend from its expiry
    const startDate =
        business.subscriptionStatus === "active" && business.subscriptionEndDate && business.subscriptionEndDate > now
            ? new Date(business.subscriptionEndDate)
            : now;

    const endDate = addDays(startDate, PLANS[payment.plan as PlanName].durationDays);

    const claimed = await Payment.findOneAndUpdate(
        { _id: payment._id, status: { $ne: "success" } },
        {
            $set: {
                status: "success",
                paidAt: now,
                subscriptionStartDate: startDate,
                subscriptionEndDate: endDate,
            },
        },
        { returnDocument: "after" }
    );

    if (!claimed) return null;

    await Business.updateOne(
        { _id: business._id },
        { $set: { isPremium: true, subscriptionStatus: "active", subscriptionEndDate: endDate } }
    );

    await invalidatePublicListings();

    logger.info({ businessId: business._id, plan: payment.plan, endDate }, "Boosted Placement activated");

    await notify(payment.userId as Types.ObjectId, {
        type: "payment_success",
        title: "Payment received",
        body: `Boosted Placement is active until ${formatLagosTime(endDate)}.`,
        url: "/vendor/subscription",
    });

    return claimed;
};

/** Called by the scheduled job: expire lapsed trials/subscriptions and tell the vendor. */
export const expireLapsedSubscriptions = async (): Promise<number> => {
    const now = new Date();

    const lapsed = await Business.find({
        $or: [
            { subscriptionStatus: "trial", trialEndDate: { $lte: now } },
            { subscriptionStatus: "active", subscriptionEndDate: { $lte: now } },
        ],
    })
        .select("_id ownerId subscriptionStatus")
        .limit(1000)
        .lean();

    if (lapsed.length === 0) return 0;

    await Business.updateMany(
        { _id: { $in: lapsed.map((b) => b._id) } },
        { $set: { subscriptionStatus: "expired", isPremium: false } }
    );
    await invalidatePublicListings();

    for (const business of lapsed) {
        await notify(business.ownerId, {
            type: "subscription_expired",
            title: business.subscriptionStatus === "trial" ? "Your free trial has ended" : "Boosted Placement has ended",
            body: "Your listing is no longer promoted to commuters. Renew for ₦1,500 a week to keep it visible.",
            url: "/vendor/subscription",
        });
    }

    return lapsed.length;
};

/** Called by the scheduled job: one reminder about a day before a trial or subscription ends. */
export const sendExpiryReminders = async (): Promise<number> => {
    const now = new Date();
    const soon = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const dueTrials = await Business.find({
        subscriptionStatus: "trial",
        trialEndDate: { $gt: now, $lte: soon },
        trialReminderSentAt: null,
    })
        .select("_id ownerId trialEndDate")
        .limit(1000)
        .lean();

    const dueSubscriptions = await Business.find({
        subscriptionStatus: "active",
        subscriptionEndDate: { $gt: now, $lte: soon },
    })
        .select("_id ownerId subscriptionEndDate subscriptionReminderFor")
        .limit(1000)
        .lean();

    let sent = 0;

    for (const business of dueTrials) {
        await Business.updateOne({ _id: business._id }, { $set: { trialReminderSentAt: now } });
        await notify(business.ownerId, {
            type: "trial_ending",
            title: "Your free trial ends tomorrow",
            body: "Keep your listing in front of commuters for ₦1,500 a week.",
            url: "/vendor/subscription",
        });
        sent++;
    }

    for (const business of dueSubscriptions) {
        // One reminder per paid period (keyed by its end date)
        if (business.subscriptionReminderFor?.getTime() === business.subscriptionEndDate?.getTime()) continue;
        await Business.updateOne(
            { _id: business._id },
            { $set: { subscriptionReminderFor: business.subscriptionEndDate } }
        );
        await notify(business.ownerId, {
            type: "subscription_ending",
            title: "Boosted Placement ends tomorrow",
            body: "Renew now so your listing stays at the top for commuters nearby.",
            url: "/vendor/subscription",
        });
        sent++;
    }

    return sent;
};

export const setBusinessSubscription = async (
    businessId: Types.ObjectId,
    status: SubscriptionStatus,
    endDate: Date | null
) => {
    const update: Record<string, unknown> = { subscriptionStatus: status, isPremium: status === "active" };

    if (status === "trial") {
        update.trialEndDate = endDate;
        update.trialReminderSentAt = null;
    }
    if (status === "active") update.subscriptionEndDate = endDate;

    const business = await Business.findByIdAndUpdate(businessId, { $set: update }, { returnDocument: "after" });
    await invalidatePublicListings();
    return business;
};

// Public listing responses embed sponsored status; drop the newest-listings
// cache entry so status changes show up immediately (location-keyed entries
// expire on their own within seconds).
export const invalidatePublicListings = (): Promise<void> => invalidate("listings:newest");
