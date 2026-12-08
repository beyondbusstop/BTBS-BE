import type { Request, Response } from "express";
import { Notification } from "../models/notification.model";
import { PushSubscription } from "../models/pushSubscription.model";
import { badRequest, serviceUnavailable } from "../lib/errors";
import { currentUser, objectIdParam, pagination } from "../lib/request";
import { env } from "../config/env";
import { isPushConfigured } from "../services/notification.service";

/** GET /api/notifications/vapid-public-key (public): needed by the browser to subscribe */
export const getVapidPublicKey = (_req: Request, res: Response) => {
    if (!isPushConfigured) throw serviceUnavailable("Push notifications are not configured");
    res.status(200).json({ success: true, publicKey: env.webPush.publicKey });
};

/** POST /api/notifications/subscriptions { subscription: PushSubscriptionJSON } */
export const subscribe = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const sub = req.body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };

    if (
        typeof sub?.endpoint !== "string" ||
        !/^https:\/\//.test(sub.endpoint) ||
        typeof sub.keys?.p256dh !== "string" ||
        typeof sub.keys?.auth !== "string"
    ) {
        throw badRequest("A valid push subscription is required");
    }

    // Upsert by endpoint: if another account used this device before, the
    // device now belongs to whoever is signed in.
    await PushSubscription.updateOne(
        { endpoint: sub.endpoint },
        {
            $set: {
                userId: user._id,
                keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
                userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
            },
        },
        { upsert: true }
    );

    res.status(201).json({ success: true, message: "Notifications turned on for this device" });
};

/** DELETE /api/notifications/subscriptions { endpoint } */
export const unsubscribe = async (req: Request, res: Response) => {
    const user = currentUser(req);
    if (typeof req.body.endpoint !== "string") throw badRequest("endpoint is required");

    await PushSubscription.deleteOne({ endpoint: req.body.endpoint, userId: user._id });
    res.status(200).json({ success: true, message: "Notifications turned off for this device" });
};

export const listNotifications = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const { limit, page, skip } = pagination(req, 30, 100);

    const [notifications, unreadCount] = await Promise.all([
        Notification.find({ userId: user._id }).sort({ createdAt: -1 }).skip(skip).limit(limit).select("-__v -expiresAt").lean(),
        Notification.countDocuments({ userId: user._id, readAt: null }),
    ]);

    res.status(200).json({ success: true, page, limit, unreadCount, notifications });
};

export const getUnreadCount = async (req: Request, res: Response) => {
    const unreadCount = await Notification.countDocuments({ userId: currentUser(req)._id, readAt: null });
    res.status(200).json({ success: true, unreadCount });
};

export const markRead = async (req: Request, res: Response) => {
    await Notification.updateOne(
        { _id: objectIdParam(req, "notificationId"), userId: currentUser(req)._id, readAt: null },
        { $set: { readAt: new Date() } }
    );
    res.status(200).json({ success: true });
};

export const markAllRead = async (req: Request, res: Response) => {
    await Notification.updateMany({ userId: currentUser(req)._id, readAt: null }, { $set: { readAt: new Date() } });
    res.status(200).json({ success: true });
};
