// One-off / repeatable data migration. Safe to re-run.
//
//   1. Builds every index declared in the models (geo, compound, TTL).
//   2. Backfills GeoJSON fields used by geospatial search:
//        Route.originGeo / destinationGeo  <- origin / destination {lat, lng}
//        Listing.geo                       <- location {lat, lng}
//   3. Lowercases user emails (login now matches emails case-insensitively).
//      Conflicting duplicates (Foo@x.com and foo@x.com) are reported, not merged.
//
// Usage:  npm run db:migrate              (uses MONGO_URI from .env)
//         npm run db:migrate -- --dry-run (report only)

import mongoose, { type Model } from "mongoose";
import { connectDB } from "../config/db";
import { toPoint } from "../lib/geo";
import { User } from "../models/user.model";
import { Business } from "../models/business.model";
import { Route } from "../models/route.model";
import { Confirmation } from "../models/confirmation.model";
import { Report } from "../models/report.model";
import { Trip } from "../models/trip.model";
import { Listing } from "../models/listing.model";
import { ListingView } from "../models/listingView.model";
import { Payment } from "../models/payment.model";
import { Review } from "../models/review.model";
import { SafetyPoint } from "../models/safetyPoint.model";
import { JobLock } from "../models/jobLock.model";
import { Notification } from "../models/notification.model";
import { PushSubscription } from "../models/pushSubscription.model";
import { Announcement } from "../models/announcement.model";
import { AuditLog } from "../models/auditLog.model";

const DRY_RUN = process.argv.includes("--dry-run");
const BATCH_SIZE = 500;

type BulkOp = Parameters<Model<unknown>["bulkWrite"]>[0][number];

const backfill = async (
    model: Model<any>,
    label: string,
    missing: Record<string, unknown>,
    projection: string,
    buildSet: (doc: any) => Record<string, unknown> | null
) => {
    const total = await model.countDocuments(missing);
    console.log(`${label}: ${total} document(s) missing geo fields`);
    if (DRY_RUN || total === 0) return;

    let ops: BulkOp[] = [];
    let updated = 0;
    let skipped = 0;

    const flush = async () => {
        if (ops.length === 0) return;
        await model.bulkWrite(ops as never, { ordered: false });
        updated += ops.length;
        ops = [];
    };

    for await (const doc of model.find(missing).select(projection).lean().cursor()) {
        const $set = buildSet(doc);
        if (!$set) {
            skipped++;
            continue;
        }
        ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set } } } as BulkOp);
        if (ops.length >= BATCH_SIZE) await flush();
    }
    await flush();

    console.log(`${label}: updated ${updated}, skipped ${skipped} (invalid coordinates)`);
};

const lowercaseEmails = async () => {
    const mixedCase = await User.find({ email: /[A-Z]/ }).select("email").lean();
    console.log(`Users with uppercase letters in email: ${mixedCase.length}`);

    for (const user of mixedCase) {
        const lower = user.email.toLowerCase();
        const clash = await User.exists({ email: lower, _id: { $ne: user._id } });

        if (clash) {
            console.warn(`  ! ${user.email} conflicts with an existing ${lower}; left unchanged`);
            continue;
        }
        if (!DRY_RUN) await User.updateOne({ _id: user._id }, { $set: { email: lower } });
    }
};

const main = async () => {
    await connectDB();
    console.log(DRY_RUN ? "DRY RUN: no changes will be written\n" : "");

    if (!DRY_RUN) {
        for (const model of [User, Business, Route, Confirmation, Report, Trip, Listing, ListingView, Payment, Review, SafetyPoint, JobLock, Notification, PushSubscription, Announcement, AuditLog]) {
            await model.createIndexes();
        }
        console.log("Indexes are up to date\n");
    }

    await backfill(
        Route,
        "Routes",
        { $or: [{ originGeo: { $exists: false } }, { destinationGeo: { $exists: false } }] },
        "origin destination",
        (doc) => {
            const originGeo = toPoint(doc.origin?.lat, doc.origin?.lng);
            const destinationGeo = toPoint(doc.destination?.lat, doc.destination?.lng);
            return originGeo && destinationGeo ? { originGeo, destinationGeo } : null;
        }
    );

    await backfill(Listing, "Listings", { geo: { $exists: false } }, "location", (doc) => {
        const geo = toPoint(doc.location?.lat, doc.location?.lng);
        return geo ? { geo } : null;
    });

    await lowercaseEmails();

    await mongoose.disconnect();
    console.log("\nDone.");
};

main().catch(async (error) => {
    console.error(error);
    await mongoose.disconnect();
    process.exit(1);
});
