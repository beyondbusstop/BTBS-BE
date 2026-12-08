import * as webpush from "web-push";
import { WebPushError } from "web-push";
import type { Types } from "mongoose";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { Notification, type NotificationType } from "../models/notification.model";
import { PushSubscription } from "../models/pushSubscription.model";

export const isPushConfigured = Boolean(env.webPush.publicKey && env.webPush.privateKey);

if (isPushConfigured) {
    webpush.setVapidDetails(env.webPush.subject, env.webPush.publicKey!, env.webPush.privateKey!);
}

export interface NotifyInput {
    type: NotificationType;
    title: string;
    body: string;
    /** Frontend path to open on tap, e.g. "/routes/123?confirm=1" */
    url?: string;
    /** Set for announcements sent from the admin portal */
    announcementId?: Types.ObjectId;
}

export interface NotifyResult {
    id?: unknown;
    /** Devices that accepted the push */
    pushed: number;
    /** Devices that rejected it (revoked or unreachable) */
    failed: number;
    /** Whether the inbox item was stored */
    stored: boolean;
}

const sendPush = async (
    userId: Types.ObjectId,
    payload: Record<string, unknown>
): Promise<{ delivered: number; failed: number }> => {
    if (!isPushConfigured) return { delivered: 0, failed: 0 };

    const subscriptions = await PushSubscription.find({ userId }).lean();
    if (subscriptions.length === 0) return { delivered: 0, failed: 0 };

    const message = JSON.stringify(payload);
    let delivered = 0;
    let failed = 0;

    await Promise.all(
        subscriptions.map(async (sub) => {
            if (!sub.keys) {
                failed++;
                return;
            }
            try {
                await webpush.sendNotification(
                    { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
                    message,
                    // Keep it for a day if the phone is offline; "high" wakes Android
                    { TTL: 24 * 60 * 60, urgency: "high", timeout: 10_000 }
                );
                delivered++;
                await PushSubscription.updateOne({ _id: sub._id }, { $set: { lastSuccessAt: new Date() } });
            } catch (error) {
                failed++;
                // 404/410: the browser revoked the subscription (app removed,
                // permission withdrawn). Drop it so we stop trying.
                if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
                    await PushSubscription.deleteOne({ _id: sub._id });
                } else {
                    logger.warn({ err: error, userId }, "Push delivery failed");
                }
            }
        })
    );

    return { delivered, failed };
};

/**
 * Stores a notification in the user's inbox and pushes it to every device they
 * enabled. Never throws: a notification failure must not fail the action that
 * triggered it.
 */
export const notify = async (userId: Types.ObjectId, input: NotifyInput): Promise<NotifyResult> => {
    try {
        const notification = await Notification.create({ userId, ...input, url: input.url ?? "/" });

        const { delivered, failed } = await sendPush(userId, {
            id: String(notification._id),
            type: input.type,
            title: input.title,
            body: input.body,
            url: notification.url,
            // Same tag replaces an older notification of the same kind on the device
            tag: input.announcementId ? `announcement:${String(input.announcementId)}` : `${input.type}:${input.url ?? ""}`,
        });

        return { id: notification._id, pushed: delivered, failed, stored: true };
    } catch (error) {
        logger.error({ err: error, userId, type: input.type }, "Failed to send notification");
        return { pushed: 0, failed: 0, stored: false };
    }
};

/** Fire-and-forget variant for use inside request handlers. */
export const notifyLater = (userId: Types.ObjectId, input: NotifyInput): void => {
    void notify(userId, input);
};
