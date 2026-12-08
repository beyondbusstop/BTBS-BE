import { JobLock } from "../models/jobLock.model";
import { Trip, FINISHED_TRIP_RETENTION_DAYS } from "../models/trip.model";
import { isDuplicateKeyError } from "../lib/errors";
import { logger } from "../lib/logger";
import { addDays } from "../lib/time";
import { expireLapsedSubscriptions, sendExpiryReminders } from "../services/subscription.service";
import { notify } from "../services/notification.service";
import { confirmFarePrompt } from "../controllers/trip.controller";
import { refreshStaleConfidenceScores } from "../services/confidence.service";
import { sendQueuedAnnouncements } from "../services/announcement.service";
import { emitToTrip } from "../sockets/trips";

// Trips left "active" this long are ended automatically, so a forgotten
// share link doesn't keep exposing a commuter's location.
const MAX_ACTIVE_TRIP_HOURS = 12;

interface Job {
    name: string;
    intervalMs: number;
    run: () => Promise<unknown>;
}

const endAbandonedTrips = async (): Promise<number> => {
    const now = new Date();
    const cutoff = new Date(now.getTime() - MAX_ACTIVE_TRIP_HOURS * 60 * 60 * 1000);

    const stale = await Trip.find({ status: "active", startedAt: { $lt: cutoff } })
        .select("_id shareToken userId routeId destination.name")
        .limit(1000)
        .lean();
    if (stale.length === 0) return 0;

    await Trip.updateMany(
        { _id: { $in: stale.map((trip) => trip._id) }, status: "active" },
        {
            $set: { status: "completed", endedAt: now, expireAt: addDays(now, FINISHED_TRIP_RETENTION_DAYS) },
            $unset: { currentLocation: 1 },
        }
    );

    for (const trip of stale) {
        emitToTrip(trip.shareToken, "locationSharingStopped");
        await notify(trip.userId, confirmFarePrompt(trip.routeId, trip.destination?.name));
    }

    return stale.length;
};

const JOBS: Job[] = [
    { name: "expire-subscriptions", intervalMs: 15 * 60_000, run: expireLapsedSubscriptions },
    { name: "expiry-reminders", intervalMs: 60 * 60_000, run: sendExpiryReminders },
    { name: "refresh-confidence", intervalMs: 60 * 60_000, run: () => refreshStaleConfidenceScores() },
    { name: "end-abandoned-trips", intervalMs: 30 * 60_000, run: endAbandonedTrips },
    // Also started straight after an admin sends one (see runJobNow)
    { name: "send-announcements", intervalMs: 15_000, run: sendQueuedAnnouncements },
];

/** Atomically takes the job's lock for one interval; false if another instance holds it. */
const acquireLock = async (job: Job): Promise<boolean> => {
    const now = new Date();
    try {
        const lock = await JobLock.findOneAndUpdate(
            { _id: job.name, lockedUntil: { $lte: now } },
            { $set: { lockedUntil: new Date(now.getTime() + job.intervalMs - 5000), lastRunAt: now } },
            { upsert: true, returnDocument: "after" }
        );
        return Boolean(lock);
    } catch (error) {
        // Upsert collided with a lock that is still held
        if (isDuplicateKeyError(error)) return false;
        throw error;
    }
};

const runJob = async (job: Job) => {
    try {
        if (!(await acquireLock(job))) return;

        const started = Date.now();
        const result = await job.run();
        logger.info({ job: job.name, result, ms: Date.now() - started }, "Job finished");
    } catch (error) {
        logger.error({ err: error, job: job.name }, "Job failed");
    }
};

const timers: NodeJS.Timeout[] = [];

let started = false;

export const startJobs = (): void => {
    started = true;
    for (const job of JOBS) {
        // Stagger first runs so a fresh deploy doesn't do everything at once
        const initial = setTimeout(() => void runJob(job), 30_000 + Math.random() * 30_000);
        const repeat = setInterval(() => void runJob(job), job.intervalMs);
        initial.unref();
        repeat.unref();
        timers.push(initial, repeat);
    }
    logger.info({ jobs: JOBS.map((job) => job.name) }, "Background jobs scheduled");
};

/**
 * Runs a job now instead of waiting for its next interval (still under its
 * lock, so only one instance runs it). Does nothing when jobs are turned off
 * on this instance: another instance picks the work up on its schedule.
 */
export const runJobNow = (name: string): void => {
    const job = JOBS.find((candidate) => candidate.name === name);
    if (job && started) void runJob(job);
};

export const stopJobs = (): void => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
    started = false;
};
