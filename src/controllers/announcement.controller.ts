import type { Request, Response } from "express";
import { Types } from "mongoose";
import { Announcement, type AnnouncementAudience } from "../models/announcement.model";
import { Notification } from "../models/notification.model";
import { PushSubscription } from "../models/pushSubscription.model";
import { User } from "../models/user.model";
import { notFound, tooManyRequests } from "../lib/errors";
import { currentUser, objectIdParam, pagination } from "../lib/request";
import { audit } from "../lib/audit";
import { addDays } from "../lib/time";
import { audienceFilter } from "../services/announcement.service";
import { runJobNow } from "../jobs";

// Admin announcements: delivered in the app only (inbox + push), never email.

/** Stops accidental spam: announcements one admin can send in 24 hours. */
const DAILY_LIMIT_PER_ADMIN = 6;

const PUBLIC_FIELDS = "title body url audience status createdBy startedAt sentAt counts createdAt";

/** Inbox items read, per announcement. */
const opensFor = async (ids: Types.ObjectId[]): Promise<Map<string, number>> => {
    if (ids.length === 0) return new Map();
    const rows = await Notification.aggregate<{ _id: Types.ObjectId; opens: number }>([
        { $match: { announcementId: { $in: ids }, readAt: { $ne: null } } },
        { $group: { _id: "$announcementId", opens: { $sum: 1 } } },
    ]);
    return new Map(rows.map((row) => [String(row._id), row.opens]));
};

/**
 * GET /api/admin/announcements/audience?audience=all|commuter|business
 * How many accounts, and how many with push on, an announcement would reach.
 */
export const previewAudience = async (req: Request, res: Response) => {
    const raw = String(req.query.audience ?? "all");
    const audience = (["all", "commuter", "business"].includes(raw) ? raw : "all") as AnnouncementAudience;
    const filter = audienceFilter(audience);

    const [users, withPush] = await Promise.all([
        User.countDocuments(filter),
        PushSubscription.aggregate<{ users: number; devices: number }>([
            { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "user" } },
            { $unwind: "$user" },
            {
                $match: {
                    "user.status": { $ne: "suspended" },
                    ...(audience !== "all" && { "user.role": audience }),
                },
            },
            { $group: { _id: "$userId", devices: { $sum: 1 } } },
            { $group: { _id: null, users: { $sum: 1 }, devices: { $sum: "$devices" } } },
        ]),
    ]);

    res.status(200).json({
        success: true,
        audience,
        users,
        usersWithPush: withPush[0]?.users ?? 0,
        devices: withPush[0]?.devices ?? 0,
    });
};

/** POST /api/admin/announcements { title, body, url?, audience }: queues it and returns at once */
export const createAnnouncement = async (req: Request, res: Response) => {
    const admin = currentUser(req);

    const sentToday = await Announcement.countDocuments({ createdBy: admin._id, createdAt: { $gte: addDays(new Date(), -1) } });
    if (sentToday >= DAILY_LIMIT_PER_ADMIN) {
        throw tooManyRequests(`You can send up to ${DAILY_LIMIT_PER_ADMIN} announcements a day. Try again tomorrow.`);
    }

    const announcement = await Announcement.create({
        title: req.body.title,
        body: req.body.body,
        url: req.body.url || "/notifications",
        audience: req.body.audience,
        createdBy: admin._id,
    });

    await audit(req, {
        action: "announcement.send",
        targetType: "announcement",
        targetId: announcement._id,
        targetLabel: announcement.title,
        after: { title: announcement.title, body: announcement.body, url: announcement.url, audience: announcement.audience },
    });

    runJobNow("send-announcements");

    res.status(202).json({
        success: true,
        message: "Announcement queued",
        announcement: await Announcement.findById(announcement._id).select(PUBLIC_FIELDS).lean(),
    });
};

/** GET /api/admin/announcements?page=&limit=: history with results */
export const listAnnouncements = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 20, 100);

    const [announcements, total] = await Promise.all([
        Announcement.find()
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select(PUBLIC_FIELDS)
            .populate("createdBy", "fullName email")
            .lean(),
        Announcement.estimatedDocumentCount(),
    ]);

    const opens = await opensFor(announcements.map((a) => a._id));

    res.status(200).json({
        success: true,
        count: announcements.length,
        total,
        page,
        limit,
        announcements: announcements.map((a) => ({ ...a, opens: opens.get(String(a._id)) ?? 0 })),
    });
};

/** GET /api/admin/announcements/:announcementId: one announcement with live results */
export const getAnnouncement = async (req: Request, res: Response) => {
    const id = objectIdParam(req, "announcementId");
    const announcement = await Announcement.findById(id).select(PUBLIC_FIELDS).populate("createdBy", "fullName email").lean();
    if (!announcement) throw notFound("Announcement not found");

    const opens = await opensFor([id]);
    res.status(200).json({ success: true, announcement: { ...announcement, opens: opens.get(String(id)) ?? 0 } });
};
