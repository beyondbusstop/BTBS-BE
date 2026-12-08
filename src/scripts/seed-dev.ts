// Fills a LOCAL database with demo data for the admin portal: an admin, a
// handful of commuters and businesses, routes, confirmations, reports, trips
// and payments spread over the last 60 days.
//
// Usage:  npm run seed:dev            (adds demo data; re-running replaces it)
//
// Refuses to run unless MONGO_URI points at localhost, so it can never touch
// a shared or production database. Every demo account uses an @btbs.test
// email and the password in SEED_PASSWORD (default below).

import mongoose from "mongoose";
import bcrypt from "bcrypt";
import { env } from "../config/env";
import { connectDB } from "../config/db";
import { hashOtp } from "../lib/otp";
import { addDays } from "../lib/time";
import { User } from "../models/user.model";
import { Business } from "../models/business.model";
import { Route } from "../models/route.model";
import { Confirmation } from "../models/confirmation.model";
import { Report } from "../models/report.model";
import { Trip } from "../models/trip.model";
import { Payment } from "../models/payment.model";
import { Notification } from "../models/notification.model";
import { PushSubscription } from "../models/pushSubscription.model";

const PASSWORD = process.env.SEED_PASSWORD ?? "btbs-dev-123";
// The unverified demo admin can finish sign-in with this code (valid 7 days)
const DEMO_OTP = "246810";
const DOMAIN = "@btbs.test";

const isLocal = (uri: string) => /^mongodb:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(uri);

// Deterministic pseudo-random numbers so every seed looks the same
let state = 42;
const rand = () => ((state = (state * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
const pickOne = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
const daysAgo = (days: number, hour = 9) => {
    const d = addDays(new Date(), -days);
    d.setUTCHours(hour - 1, Math.floor(rand() * 60), 0, 0);
    // Never in the future (today's later hours)
    return d.getTime() > Date.now() ? new Date(Date.now() - 5 * 60_000) : d;
};

const PLACES = [
    { name: "Ojota", lat: 6.5874, lng: 3.3792 },
    { name: "CMS", lat: 6.4531, lng: 3.3958 },
    { name: "Ikeja Along", lat: 6.6018, lng: 3.3515 },
    { name: "Oshodi", lat: 6.5568, lng: 3.3436 },
    { name: "Yaba", lat: 6.5095, lng: 3.3711 },
    { name: "Lekki Phase 1", lat: 6.4478, lng: 3.4723 },
    { name: "Ajah", lat: 6.4683, lng: 3.5852 },
    { name: "Obalende", lat: 6.4492, lng: 3.4067 },
    { name: "Mile 2", lat: 6.4633, lng: 3.3145 },
    { name: "Berger", lat: 6.6402, lng: 3.3645 },
] as const;

const FIRST = ["Ada", "Tunde", "Chioma", "Emeka", "Funmi", "Bola", "Ngozi", "Kunle", "Yemi", "Ifeoma", "Segun", "Amaka"];
const LAST = ["Okafor", "Adeyemi", "Balogun", "Eze", "Lawal", "Nwosu", "Bakare", "Ojo"];

const main = async () => {
    if (!isLocal(env.mongoUri)) {
        console.error("Refusing to seed: MONGO_URI is not a localhost database.");
        process.exit(1);
    }
    await connectDB();

    // Remove earlier demo data (only @btbs.test accounts and what they own)
    const oldUsers = await User.find({ email: { $regex: `${DOMAIN.replace(".", "\\.")}$` } }).select("_id").lean();
    const oldIds = oldUsers.map((u) => u._id);
    const oldRoutes = await Route.find({ createdBy: { $in: oldIds } }).select("_id").lean();
    const oldRouteIds = oldRoutes.map((r) => r._id);
    await Promise.all([
        Confirmation.deleteMany({ $or: [{ userId: { $in: oldIds } }, { routeId: { $in: oldRouteIds } }] }),
        Report.deleteMany({ $or: [{ userId: { $in: oldIds } }, { routeId: { $in: oldRouteIds } }] }),
        Trip.deleteMany({ userId: { $in: oldIds } }),
        Payment.deleteMany({ userId: { $in: oldIds } }),
        Business.deleteMany({ ownerId: { $in: oldIds } }),
        Notification.deleteMany({ userId: { $in: oldIds } }),
        PushSubscription.deleteMany({ userId: { $in: oldIds } }),
        Route.deleteMany({ _id: { $in: oldRouteIds } }),
    ]);
    await User.deleteMany({ _id: { $in: oldIds } });

    const password = await bcrypt.hash(PASSWORD, 10);

    const admin = await User.create({
        fullName: "Demo Admin",
        email: `admin${DOMAIN}`,
        password,
        role: "admin",
        isVerified: true,
        createdAt: daysAgo(90),
    });
    await User.create({
        fullName: "New Admin",
        email: `newadmin${DOMAIN}`,
        password,
        role: "admin",
        isVerified: false,
        otp: hashOtp(DEMO_OTP),
        otpExpiry: addDays(new Date(), 7),
    });

    // Commuters, sign-ups spread over 60 days
    const commuters = [];
    for (let i = 0; i < 40; i++) {
        const first = FIRST[i % FIRST.length]!;
        const last = pickOne(LAST);
        const created = daysAgo(Math.floor(rand() * 60), 7 + Math.floor(rand() * 12));
        commuters.push({
            fullName: `${first} ${last}`,
            email: i === 0 ? `commuter${DOMAIN}` : `${first.toLowerCase()}.${last.toLowerCase()}${i}${DOMAIN}`,
            password,
            role: "commuter" as const,
            isVerified: i === 0 || rand() > 0.2,
            createdAt: created,
            updatedAt: created,
        });
    }
    const commuterDocs = await User.insertMany(commuters, { timestamps: false });

    // Businesses: one active, one on trial, one expired
    const businessSpecs = [
        { name: "Mama Put Kitchen", category: "Food", status: "active" as const, days: 40 },
        { name: "Quick Fix Phones", category: "Electronics", status: "trial" as const, days: 10 },
        { name: "Bola's Pharmacy", category: "Pharmacy", status: "expired" as const, days: 55 },
    ];
    const businesses = [];
    for (const [i, spec] of businessSpecs.entries()) {
        const created = daysAgo(spec.days);
        const owner = await User.create({
            businessName: spec.name,
            category: spec.category,
            email: i === 0 ? `business${DOMAIN}` : `biz${i}${DOMAIN}`,
            password,
            role: "business",
            isVerified: true,
            createdAt: created,
        });
        const business = await Business.create({
            ownerId: owner._id,
            businessName: spec.name,
            category: spec.category,
            trialStartDate: created,
            trialEndDate: spec.status === "trial" ? addDays(new Date(), 4) : addDays(created, 14),
            subscriptionStatus: spec.status,
            subscriptionEndDate: spec.status === "active" ? addDays(new Date(), 20) : spec.status === "expired" ? daysAgo(3) : undefined,
            isPremium: spec.status === "active",
            createdAt: created,
        });
        businesses.push({ owner, business });
    }

    // Payments: weekly and monthly, mostly successful
    const payments = [];
    for (let i = 0; i < 12; i++) {
        const { owner, business } = businesses[i % 2 === 0 ? 0 : 2]!;
        const plan = rand() > 0.5 ? "monthly" : "weekly";
        const status = i === 3 ? "failed" : i === 7 ? "pending" : "success";
        const when = daysAgo(Math.floor(rand() * 58), 10 + Math.floor(rand() * 8));
        payments.push({
            userId: owner._id,
            businessId: business._id,
            reference: `BTBS-DEMO-${String(i + 1).padStart(3, "0")}`,
            amount: plan === "monthly" ? 1_500_000 : 500_000,
            plan,
            status,
            paidAt: status === "success" ? when : undefined,
            createdAt: when,
        });
    }
    await Payment.insertMany(payments);

    // Routes between pairs of places
    const routes = [];
    const vehicles = ["bus", "bus", "bus", "keke", "brt", "taxi"] as const;
    for (let i = 0; i < 14; i++) {
        const a = PLACES[i % PLACES.length]!;
        const b = PLACES[(i * 3 + 1) % PLACES.length]!;
        if (a.name === b.name) continue;
        const low = 300 + Math.round(rand() * 8) * 100;
        const route = await Route.create({
            origin: { placeId: `demo-${a.name}`, ...a },
            destination: { placeId: `demo-${b.name}`, ...b },
            vehicleType: pickOne(vehicles),
            boardingPoint: { name: `${a.name} park` },
            dropOffPoint: { name: `${b.name} bus stop` },
            fareLow: low,
            fareHigh: low + 200,
            averageFare: low + 100,
            createdBy: i % 4 === 0 ? admin._id : commuterDocs[i]!._id,
            createdAt: daysAgo(60 - i),
        });
        routes.push(route);
    }

    // Confirmations spread over the last 45 days
    const confirmations = [];
    for (let i = 0; i < 120; i++) {
        const route = pickOne(routes);
        const user = pickOne(commuterDocs);
        const confirmedAt = daysAgo(Math.floor(rand() * 45), 6 + Math.floor(rand() * 14));
        confirmations.push({
            routeId: route._id,
            userId: user._id,
            confirmedFare: route.fareLow + Math.round(rand() * 3) * 100,
            confirmedAt,
            fareFairness: 1 + Math.floor(rand() * 5),
            everOvercharged: rand() > 0.75,
            easeFindingTransport: 1 + Math.floor(rand() * 5),
        });
    }
    await Confirmation.insertMany(confirmations);
    // Derived route fields, roughly as the confidence job would set them
    for (const route of routes) {
        const rows = confirmations.filter((c) => String(c.routeId) === String(route._id));
        const last = rows.map((c) => c.confirmedAt).sort((x, y) => y.getTime() - x.getTime())[0];
        const level = rows.length >= 10 ? "High" : rows.length >= 5 ? "Medium" : "Unconfirmed";
        await Route.updateOne(
            { _id: route._id },
            {
                $set: {
                    totalConfirmations: rows.length,
                    confidenceLevel: level,
                    confidenceScore: Math.min(100, rows.length * 8),
                    ...(last && { lastConfirmedAt: last }),
                },
            }
        );
    }

    // Reports: a few pending, one resolved
    const reportTypes = ["incorrect_route", "outdated_fare", "inaccurate_information"] as const;
    const reports = [];
    for (let i = 0; i < 6; i++) {
        const created = daysAgo(12 - i * 2);
        const closed = i === 0 || i === 1;
        reports.push({
            routeId: routes[i + 1]!._id,
            userId: commuterDocs[0]!._id, // commuter@btbs.test reports, so their inbox shows report_update
            reportType: reportTypes[i % 3],
            description: ["Fare is now ₦800 since fuel went up", "This bus doesn't stop at the park anymore", "The drop-off point moved across the road", "Keke only, no buses on this road", "Fare is lower in the morning", "Route goes through Ikorodu Road now"][i],
            status: closed ? (i === 0 ? "resolved" : "rejected") : "pending",
            ...(closed && { reviewedBy: admin._id, reviewedAt: addDays(created, 1 + i) }),
            createdAt: created,
        });
    }
    await Report.insertMany(reports);

    // Trips: started in the last 20 days, one active now
    const trips = [];
    for (let i = 0; i < 25; i++) {
        const route = pickOne(routes);
        const startedAt = daysAgo(Math.floor(rand() * 20), 7 + Math.floor(rand() * 12));
        const active = i === 0;
        trips.push({
            userId: pickOne(commuterDocs)._id,
            routeId: route._id,
            origin: { placeId: route.origin.placeId, name: route.origin.name },
            destination: { placeId: route.destination.placeId, name: route.destination.name },
            vehicleType: route.vehicleType,
            boardingPoint: { name: route.boardingPoint?.name ?? route.origin.name },
            dropOffPoint: { name: route.dropOffPoint?.name ?? route.destination.name },
            fareLow: route.fareLow,
            fareHigh: route.fareHigh,
            status: active ? "active" : "completed",
            startedAt: active ? new Date() : startedAt,
            ...(!active && { endedAt: new Date(startedAt.getTime() + 45 * 60_000), expireAt: addDays(new Date(), 30) }),
        });
    }
    await Trip.insertMany(trips);

    // One device whose push endpoint is unreachable, to show failed-device counts
    await PushSubscription.create({
        userId: commuterDocs[1]!._id,
        endpoint: "https://push.btbs.test/demo-unreachable-device",
        keys: { p256dh: "BDemoKeyNotReal", auth: "demo-auth" },
        userAgent: "seed-dev",
    });

    console.log(
        `Seeded: 2 admins, ${commuterDocs.length} commuters, ${businesses.length} businesses, ${routes.length} routes, ` +
            `${confirmations.length} confirmations, ${reports.length} reports, ${trips.length} trips, ${payments.length} payments.\n` +
            `Sign in as admin${DOMAIN} (or newadmin${DOMAIN} with code ${DEMO_OTP}) with the SEED_PASSWORD value ` +
            `(default in src/scripts/seed-dev.ts).`
    );
    await mongoose.disconnect();
};

main().catch(async (error) => {
    console.error(error);
    await mongoose.disconnect();
    process.exit(1);
});
