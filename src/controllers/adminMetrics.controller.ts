import type { Request, Response } from "express";
import type { PipelineStage } from "mongoose";
import { User } from "../models/user.model";
import { Business } from "../models/business.model";
import { Route, VISIBLE_ROUTE, CONFIDENCE_LEVELS } from "../models/route.model";
import { Confirmation } from "../models/confirmation.model";
import { Report } from "../models/report.model";
import { Trip } from "../models/trip.model";
import { Payment } from "../models/payment.model";
import { PushSubscription } from "../models/pushSubscription.model";
import { badRequest } from "../lib/errors";
import { queryString } from "../lib/request";
import { cached } from "../lib/cache";
import { addDays, lagosDateString, LAGOS_TIMEZONE } from "../lib/time";

// GET /api/admin/metrics?from=YYYY-MM-DD&to=YYYY-MM-DD
// Dashboard metrics for a range of Lagos calendar days (inclusive), the same
// totals for the previous range of equal length, and daily series for charts.
// Results are cached for 5 minutes; ?refresh=true skips the cache.

const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;
const STALE_DAYS = 30;
const CACHE_SECONDS = 5 * 60;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** UTC instant of 00:00 in Lagos on the given YYYY-MM-DD. */
const lagosMidnight = (day: string): Date => new Date(`${day}T00:00:00+01:00`);

interface Range {
    start: Date; // inclusive
    end: Date; // exclusive
}

const parseRange = (req: Request) => {
    const toParam = queryString(req, "to") ?? lagosDateString(new Date());
    if (!DATE_RE.test(toParam) || Number.isNaN(lagosMidnight(toParam).getTime())) throw badRequest("to must be YYYY-MM-DD");

    const fromParam = queryString(req, "from") ?? lagosDateString(addDays(lagosMidnight(toParam), -(DEFAULT_RANGE_DAYS - 1)));
    if (!DATE_RE.test(fromParam) || Number.isNaN(lagosMidnight(fromParam).getTime())) {
        throw badRequest("from must be YYYY-MM-DD");
    }

    const start = lagosMidnight(fromParam);
    const end = addDays(lagosMidnight(toParam), 1);
    const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    if (days < 1) throw badRequest("from must be on or before to");
    if (days > MAX_RANGE_DAYS) throw badRequest(`Choose a range of ${MAX_RANGE_DAYS} days or less`);

    return {
        from: fromParam,
        to: toParam,
        days,
        current: { start, end } satisfies Range,
        previous: { start: addDays(start, -days), end: start } satisfies Range,
    };
};

const between = (range: Range) => ({ $gte: range.start, $lt: range.end });

const median = (values: number[]): number | null => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

/** Totals for one range; the same shape for current and previous. */
const rangeTotals = async (range: Range) => {
    const [signupRows, confirmationRows, tripsStarted, tripsCompleted, revenueRows, reportsCreated, resolvedReports] =
        await Promise.all([
            User.aggregate<{ _id: string; count: number; verified: number }>([
                { $match: { createdAt: between(range) } },
                { $group: { _id: "$role", count: { $sum: 1 }, verified: { $sum: { $cond: ["$isVerified", 1, 0] } } } },
            ]),
            Confirmation.aggregate<{ count: number; overcharged: number; fairness: number | null }>([
                { $match: { confirmedAt: between(range) } },
                {
                    $group: {
                        _id: null,
                        count: { $sum: 1 },
                        overcharged: { $sum: { $cond: [{ $eq: ["$everOvercharged", true] }, 1, 0] } },
                        fairness: { $avg: "$fareFairness" },
                    },
                },
            ]),
            Trip.countDocuments({ startedAt: between(range) }),
            Trip.countDocuments({ status: "completed", endedAt: between(range) }),
            Payment.aggregate<{ total: number; count: number }>([
                { $match: { status: "success", paidAt: between(range) } },
                { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
            ]),
            Report.countDocuments({ createdAt: between(range) }),
            Report.find({ status: { $in: ["resolved", "rejected"] }, reviewedAt: between(range) })
                .select("createdAt reviewedAt")
                .limit(5000)
                .lean(),
        ]);

    const byRole = (role: string) => signupRows.find((row) => row._id === role);
    const signups = signupRows.reduce((sum, row) => sum + row.count, 0);
    const verified = signupRows.reduce((sum, row) => sum + row.verified, 0);
    const confirmations = confirmationRows[0];

    return {
        signups: {
            total: signups,
            commuter: byRole("commuter")?.count ?? 0,
            business: byRole("business")?.count ?? 0,
            verified,
            verificationRate: signups ? round((verified / signups) * 100) : null,
        },
        confirmations: {
            total: confirmations?.count ?? 0,
            overcharged: confirmations?.overcharged ?? 0,
            overchargeRate: confirmations?.count ? round((confirmations.overcharged / confirmations.count) * 100) : null,
            averageFairness: confirmations?.fairness != null ? round(confirmations.fairness, 2) : null,
        },
        trips: { started: tripsStarted, completed: tripsCompleted },
        revenue: { amountInNaira: (revenueRows[0]?.total ?? 0) / 100, payments: revenueRows[0]?.count ?? 0 },
        reports: {
            created: reportsCreated,
            closed: resolvedReports.length,
            medianDaysToClose: (() => {
                const days = resolvedReports
                    .filter((r) => r.createdAt && r.reviewedAt)
                    .map((r) => (r.reviewedAt!.getTime() - r.createdAt!.getTime()) / 86_400_000);
                const value = median(days);
                return value === null ? null : round(value);
            })(),
        },
    };
};

/** Counts per Lagos day for a date field, as { "YYYY-MM-DD": value }. */
const dailyCounts = async (
    model: { aggregate: <T>(pipeline: PipelineStage[]) => Promise<T[]> },
    match: Record<string, unknown>,
    dateField: string,
    valueExpr: unknown = 1
): Promise<Map<string, number>> => {
    const rows = await model.aggregate<{ _id: string; value: number }>([
        { $match: match },
        {
            $group: {
                _id: { $dateToString: { format: "%Y-%m-%d", date: `$${dateField}`, timezone: LAGOS_TIMEZONE } },
                value: { $sum: valueExpr },
            },
        },
    ]);
    return new Map(rows.map((row) => [row._id, row.value]));
};

const buildMetrics = async (req: Request) => {
    const { from, to, days, current, previous } = parseRange(req);
    const now = new Date();

    const [
        currentTotals,
        previousTotals,
        commuterDaily,
        businessDaily,
        confirmationDaily,
        tripDaily,
        revenueDaily,
        coverageRows,
        staleRoutes,
        visibleRoutes,
        hiddenRoutes,
        pendingReports,
        activeAdvertisers,
        activeTrips,
        totalUsers,
        pushUsers,
    ] = await Promise.all([
        rangeTotals(current),
        rangeTotals(previous),
        dailyCounts(User, { role: "commuter", createdAt: between(current) }, "createdAt"),
        dailyCounts(User, { role: "business", createdAt: between(current) }, "createdAt"),
        dailyCounts(Confirmation, { confirmedAt: between(current) }, "confirmedAt"),
        dailyCounts(Trip, { startedAt: between(current) }, "startedAt"),
        dailyCounts(Payment, { status: "success", paidAt: between(current) }, "paidAt", { $divide: ["$amount", 100] }),
        Route.aggregate<{ _id: string; count: number }>([
            { $match: VISIBLE_ROUTE },
            { $group: { _id: "$confidenceLevel", count: { $sum: 1 } } },
        ]),
        Route.countDocuments({
            ...VISIBLE_ROUTE,
            $or: [{ lastConfirmedAt: { $lt: addDays(now, -STALE_DAYS) } }, { lastConfirmedAt: { $exists: false } }],
        }),
        Route.countDocuments(VISIBLE_ROUTE),
        Route.countDocuments({ hidden: true }),
        Report.countDocuments({ status: "pending" }),
        Business.countDocuments({ subscriptionStatus: "active", subscriptionEndDate: { $gt: now } }),
        Trip.countDocuments({ status: "active" }),
        User.estimatedDocumentCount(),
        PushSubscription.distinct("userId").then((ids) => ids.length),
    ]);

    const series = [];
    for (let i = 0; i < days; i++) {
        const day = lagosDateString(addDays(current.start, i));
        series.push({
            date: day,
            signupsCommuter: commuterDaily.get(day) ?? 0,
            signupsBusiness: businessDaily.get(day) ?? 0,
            confirmations: confirmationDaily.get(day) ?? 0,
            tripsStarted: tripDaily.get(day) ?? 0,
            revenue: revenueDaily.get(day) ?? 0,
        });
    }

    const coverage = Object.fromEntries(CONFIDENCE_LEVELS.map((level) => [level, 0])) as Record<string, number>;
    for (const row of coverageRows) coverage[row._id ?? "Unconfirmed"] = (coverage[row._id ?? "Unconfirmed"] ?? 0) + row.count;

    return {
        range: { from, to, days, previousFrom: lagosDateString(previous.start), previousTo: lagosDateString(addDays(previous.end, -1)) },
        current: currentTotals,
        previous: previousTotals,
        snapshot: {
            routes: { visible: visibleRoutes, hidden: hiddenRoutes, stale: staleRoutes, coverage },
            pendingReports,
            activeAdvertisers,
            activeTrips,
            totalUsers,
            pushOptInRate: totalUsers ? round((pushUsers / totalUsers) * 100) : null,
        },
        series,
        generatedAt: now.toISOString(),
    };
};

export const getMetrics = async (req: Request, res: Response) => {
    const { from, to } = parseRange(req);
    const key = `admin:metrics:${from}:${to}`;

    const metrics =
        queryString(req, "refresh") === "true"
            ? await buildMetrics(req)
            : await cached(key, CACHE_SECONDS, () => buildMetrics(req));

    res.status(200).json({ success: true, metrics });
};
