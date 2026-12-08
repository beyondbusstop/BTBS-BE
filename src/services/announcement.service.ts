import type { Types } from "mongoose";
import { Announcement, type AnnouncementAudience, type AnnouncementDocument } from "../models/announcement.model";
import { Notification } from "../models/notification.model";
import { User } from "../models/user.model";
import { logger } from "../lib/logger";
import { notify, type NotifyResult } from "./notification.service";

// Announcements are sent by a background job, never inside the request: the
// API saves the announcement as "queued" and returns at once. The job claims
// one announcement at a time with a lease, sends it in batches of users
// through notify() (inbox item + push to every device), and saves progress
// after each batch. A crash mid-send resumes from the last batch when the
// lease runs out.

const BATCH_SIZE = 200;
// notify() calls in flight at once within a batch
const CONCURRENCY = 20;
const LEASE_MS = 5 * 60_000;

/** Who receives an announcement. Suspended accounts never do. */
export const audienceFilter = (audience: AnnouncementAudience): Record<string, unknown> => ({
    status: { $ne: "suspended" as const },
    ...(audience !== "all" && { role: audience }),
});

const inChunks = async <T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
    const results: R[] = [];
    for (let i = 0; i < items.length; i += size) {
        results.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
    }
    return results;
};

const leaseFromNow = () => new Date(Date.now() + LEASE_MS);

const sendAnnouncement = async (announcement: AnnouncementDocument): Promise<void> => {
    const id = announcement._id;
    const filter = audienceFilter(announcement.audience);

    if (!announcement.startedAt) {
        const targeted = await User.countDocuments(filter);
        await Announcement.updateOne({ _id: id }, { $set: { startedAt: new Date(), "counts.targeted": targeted } });
    }

    let lastUserId: Types.ObjectId | null = announcement.lastUserId ?? null;

    for (;;) {
        const users = await User.find({ ...filter, ...(lastUserId && { _id: { $gt: lastUserId } }) })
            .sort({ _id: 1 })
            .limit(BATCH_SIZE)
            .select("_id")
            .lean();
        if (users.length === 0) break;

        // After a crash a batch may run twice; skip anyone who already has it
        const alreadySent = new Set(
            (
                await Notification.find({ announcementId: id, userId: { $in: users.map((user) => user._id) } })
                    .select("userId")
                    .lean()
            ).map((row) => String(row.userId))
        );
        const pending = users.filter((user) => !alreadySent.has(String(user._id)));

        const results = await inChunks<{ _id: Types.ObjectId }, NotifyResult>(pending, CONCURRENCY, (user) =>
            notify(user._id, {
                type: "announcement",
                title: announcement.title,
                body: announcement.body,
                url: announcement.url ?? "/notifications",
                announcementId: id,
            })
        );

        lastUserId = users[users.length - 1]!._id;

        await Announcement.updateOne(
            { _id: id },
            {
                $inc: {
                    "counts.processed": users.length,
                    "counts.inbox": results.filter((result) => result.stored).length + alreadySent.size,
                    "counts.pushed": results.reduce((sum, result) => sum + result.pushed, 0),
                    "counts.failed": results.reduce((sum, result) => sum + result.failed, 0),
                },
                $set: { lastUserId, leaseUntil: leaseFromNow() },
            }
        );
    }

    await Announcement.updateOne(
        { _id: id },
        { $set: { status: "sent", sentAt: new Date(), leaseUntil: null } }
    );
};

/** Background job: sends every queued announcement, oldest first. Returns how many were sent. */
export const sendQueuedAnnouncements = async (): Promise<number> => {
    let sent = 0;

    for (;;) {
        const now = new Date();
        // Claim one: queued, or "sending" whose lease ran out (a crashed run)
        const announcement = await Announcement.findOneAndUpdate(
            { $or: [{ status: "queued" }, { status: "sending", leaseUntil: { $lt: now } }] },
            { $set: { status: "sending", leaseUntil: leaseFromNow() } },
            { sort: { createdAt: 1 }, returnDocument: "after" }
        );
        if (!announcement) return sent;

        try {
            await sendAnnouncement(announcement);
            sent++;
        } catch (error) {
            // Leave it "sending": the lease expires and the next run resumes it
            logger.error({ err: error, announcementId: announcement._id }, "Announcement send failed; will resume");
            return sent;
        }
    }
};
