import { Types } from "mongoose";
import { Confirmation } from "../models/confirmation.model";
import { Route, type ConfidenceLevel } from "../models/route.model";
import { logger } from "../lib/logger";

// ============================================================================
// Confidence score (PRD §10). Six inputs over the last 7 days of confirmations:
//
//   Report Strength          20%   report count ÷ 20, capped at 100%
//   Fare Agreement           30%   share of reports within ±10% of the median
//   Data Freshness           15%   100 − (hours since newest report ÷ 168 × 100)
//   Fare Fairness            15%   (average rating − 1) ÷ 4
//   Overcharge Evidence      10%   100% − share of "I was overcharged"
//   Ease of Finding Transport 10%  (average rating − 1) ÷ 4
//
//   ≥ 70 → High, ≥ 40 → Medium, otherwise Unconfirmed
// ============================================================================

const WINDOW_HOURS = 168;
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000;

// Report Strength saturates at 20 reports, so scoring never needs more than a
// recent sample; this keeps the query bounded on very busy routes.
const MAX_SCORED_REPORTS = 1000;

// Fare range is taken from the newest confirmations so it tracks current prices
const FARE_RANGE_SAMPLE = 200;

interface ConfirmationSample {
    userId?: Types.ObjectId;
    confirmedFare: number;
    confirmedAt: Date;
    fareFairness?: number | null;
    everOvercharged?: boolean | null;
    easeFindingTransport?: number | null;
    // Legacy records stored overcharge evidence as "Yes" / "No"
    Overcharged?: string;
    overcharged?: string;
}

export interface ConfidenceComponents {
    reportStrength: number;
    fareAgreement: number;
    dataFreshness: number;
    fareFairness: number;
    overchargeEvidence: number;
    easeFindingTransport: number;
}

export interface ConfidenceResult {
    score: number;
    level: ConfidenceLevel;
    components: ConfidenceComponents;
    reportCount: number;
    independentReports: number;
    medianFare: number;
    mostRecentReport: Date | null;
}

const median = (values: number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
};

const average = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

const overcharged = (report: ConfirmationSample): boolean | null => {
    if (typeof report.everOvercharged === "boolean") return report.everOvercharged;
    const legacy = report.Overcharged ?? report.overcharged;
    if (legacy === "Yes") return true;
    if (legacy === "No") return false;
    return null;
};

export const levelForScore = (score: number): ConfidenceLevel => {
    if (score >= 70) return "High";
    if (score >= 40) return "Medium";
    return "Unconfirmed";
};

/** Pure scoring function over confirmations already inside the 7-day window. */
export const computeConfidence = (reports: ConfirmationSample[], referenceTime = new Date()): ConfidenceResult => {
    if (reports.length === 0) {
        return {
            score: 0,
            level: "Unconfirmed",
            components: {
                reportStrength: 0,
                fareAgreement: 0,
                dataFreshness: 0,
                fareFairness: 0,
                overchargeEvidence: 0,
                easeFindingTransport: 0,
            },
            reportCount: 0,
            independentReports: 0,
            medianFare: 0,
            mostRecentReport: null,
        };
    }

    const reportCount = reports.length;
    const reportStrength = Math.min((reportCount / 20) * 100, 100);

    const fares = reports.map((report) => report.confirmedFare);
    const medianFare = median(fares);
    const agreeing = fares.filter((fare) => fare >= medianFare * 0.9 && fare <= medianFare * 1.1).length;
    const fareAgreement = (agreeing / reportCount) * 100;

    const mostRecentReport = reports.reduce<Date>((latest, report) => {
        const date = new Date(report.confirmedAt);
        return date > latest ? date : latest;
    }, new Date(0));
    const hoursOld = Math.max(0, (referenceTime.getTime() - mostRecentReport.getTime()) / (60 * 60 * 1000));
    const dataFreshness = Math.max(100 - (hoursOld / WINDOW_HOURS) * 100, 0);

    const fairnessRatings = reports
        .map((report) => report.fareFairness)
        .filter((value): value is number => typeof value === "number");
    const fareFairness = fairnessRatings.length > 0 ? ((average(fairnessRatings) - 1) / 4) * 100 : 0;

    const overchargeAnswers = reports.map(overcharged).filter((value): value is boolean => value !== null);
    const overchargeEvidence =
        overchargeAnswers.length > 0
            ? 100 - (overchargeAnswers.filter(Boolean).length / overchargeAnswers.length) * 100
            : 0;

    const easeRatings = reports
        .map((report) => report.easeFindingTransport)
        .filter((value): value is number => typeof value === "number");
    const easeFindingTransport = easeRatings.length > 0 ? ((average(easeRatings) - 1) / 4) * 100 : 0;

    const score = Math.round(
        reportStrength * 0.2 +
            fareAgreement * 0.3 +
            dataFreshness * 0.15 +
            fareFairness * 0.15 +
            overchargeEvidence * 0.1 +
            easeFindingTransport * 0.1
    );

    const independentReports = new Set(
        reports.map((report) => (report.userId ? String(report.userId) : undefined)).filter(Boolean)
    ).size;

    return {
        score,
        level: levelForScore(score),
        components: {
            reportStrength: Math.round(reportStrength),
            fareAgreement: Math.round(fareAgreement),
            dataFreshness: Math.round(dataFreshness),
            fareFairness: Math.round(fareFairness),
            overchargeEvidence: Math.round(overchargeEvidence),
            easeFindingTransport: Math.round(easeFindingTransport),
        },
        reportCount,
        independentReports,
        medianFare,
        mostRecentReport,
    };
};

export const calculateConfidenceScore = async (
    routeId: Types.ObjectId | string,
    referenceTime = new Date()
): Promise<ConfidenceResult> => {
    const reports = await Confirmation.find({
        routeId,
        confirmedAt: { $gte: new Date(referenceTime.getTime() - WINDOW_MS), $lte: referenceTime },
    })
        .sort({ confirmedAt: -1 })
        .limit(MAX_SCORED_REPORTS)
        .select("userId confirmedFare confirmedAt fareFairness everOvercharged easeFindingTransport Overcharged overcharged")
        .lean<ConfirmationSample[]>();

    return computeConfidence(reports, referenceTime);
};

/**
 * Expected fare range from recent confirmations. With enough data the 10th–90th
 * percentile is used instead of min/max, so one mistyped or malicious fare
 * (e.g. ₦50,000 for a ₦300 trip) can't distort the range everyone sees.
 */
export const fareRange = (fares: number[]): { low: number; high: number; average: number } => {
    const sorted = [...fares].sort((a, b) => a - b);

    if (sorted.length < 5) {
        return {
            low: sorted[0]!,
            high: sorted[sorted.length - 1]!,
            average: Math.round(average(sorted)),
        };
    }

    const percentile = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
    const low = percentile(0.1);
    const high = percentile(0.9);
    const typical = sorted.filter((fare) => fare >= low && fare <= high);

    return { low, high, average: Math.round(average(typical)) };
};

/**
 * Recomputes a route's fare range, confirmation count and confidence score
 * from its confirmations, and saves them in one atomic update.
 */
export const recalculateRoute = async (routeId: Types.ObjectId) => {
    const now = new Date();

    const [confidence, recent, totalConfirmations] = await Promise.all([
        calculateConfidenceScore(routeId, now),
        Confirmation.find({ routeId })
            .sort({ confirmedAt: -1 })
            .limit(FARE_RANGE_SAMPLE)
            .select("confirmedFare confirmedAt")
            .lean(),
        Confirmation.countDocuments({ routeId }),
    ]);

    const $set: Record<string, unknown> = {
        totalConfirmations,
        confidenceScore: confidence.score,
        confidenceLevel: confidence.level,
        confidenceUpdatedAt: now,
    };

    // With no confirmations left, keep the route's seeded fare estimate
    if (recent.length > 0) {
        const range = fareRange(recent.map((item) => item.confirmedFare));
        $set.fareLow = range.low;
        $set.fareHigh = range.high;
        $set.averageFare = range.average;
        $set.lastConfirmedAt = recent[0]!.confirmedAt;
    }

    const route = await Route.findByIdAndUpdate(routeId, { $set }, { returnDocument: "after" }).lean();

    return { route, confidence };
};

/**
 * Data Freshness decays over time, so a score stored at confirmation time
 * goes stale if nobody confirms again. The scheduled job calls this to
 * re-score routes whose score hasn't been recomputed in the last hour.
 */
export const refreshStaleConfidenceScores = async (batchSize = 500): Promise<number> => {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 60 * 60 * 1000);

    const routes = await Route.find({
        confidenceScore: { $gt: 0 },
        $or: [{ confidenceUpdatedAt: { $lt: staleBefore } }, { confidenceUpdatedAt: { $exists: false } }],
    })
        .select("_id")
        .limit(batchSize)
        .lean();

    let updated = 0;

    for (let i = 0; i < routes.length; i += 10) {
        const chunk = routes.slice(i, i + 10);

        await Promise.all(
            chunk.map(async ({ _id }) => {
                try {
                    const confidence = await calculateConfidenceScore(_id, now);
                    await Route.updateOne(
                        { _id },
                        {
                            $set: {
                                confidenceScore: confidence.score,
                                confidenceLevel: confidence.level,
                                confidenceUpdatedAt: now,
                            },
                        }
                    );
                    updated++;
                } catch (error) {
                    logger.error({ err: error, routeId: _id }, "Failed to refresh confidence score");
                }
            })
        );
    }

    return updated;
};
