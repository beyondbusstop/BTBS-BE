import type { Request, Response } from "express";
import { Business } from "../models/business.model";
import { Listing } from "../models/listing.model";
import { ListingView } from "../models/listingView.model";
import { Review } from "../models/review.model";
import { badRequest, notFound } from "../lib/errors";
import { currentUser, queryNumber } from "../lib/request";
import { addDays, lagosDateString, LAGOS_TIMEZONE, startOfLagosDay } from "../lib/time";

const parsePeriod = (req: Request): 7 | 30 => {
    const period = queryNumber(req, "period") ?? 7;
    if (period !== 7 && period !== 30) throw badRequest("Period must be either 7 or 30 days");
    return period;
};

const findOwnBusiness = async (req: Request) => {
    const business = await Business.findOne({ ownerId: currentUser(req)._id }).select("_id").lean();
    if (!business) throw notFound("Business account not found");
    return business;
};

// ==========================================
// BUSINESS ANALYTICS (advertiser dashboard)
// ==========================================

export const getBusinessAnalytics = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);
    const period = parsePeriod(req);

    // Calendar days in Lagos time, today included
    const now = new Date();
    const startDate = addDays(startOfLagosDay(now), -(period - 1));
    const previousStartDate = addDays(startDate, -period);

    const [totalViews, previousViews, dailyViews, commuterReach, ratingStats] = await Promise.all([
        ListingView.countDocuments({ businessId: business._id, viewedAt: { $gte: startDate, $lte: now } }),
        ListingView.countDocuments({ businessId: business._id, viewedAt: { $gte: previousStartDate, $lt: startDate } }),
        ListingView.aggregate<{ _id: string; views: number }>([
            { $match: { businessId: business._id, viewedAt: { $gte: startDate, $lte: now } } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m-%d", date: "$viewedAt", timezone: LAGOS_TIMEZONE } },
                    views: { $sum: 1 },
                },
            },
        ]),
        ListingView.aggregate<{ _id: string; views: number }>([
            {
                $match: {
                    businessId: business._id,
                    viewedAt: { $gte: startDate, $lte: now },
                    "location.area": { $nin: [null, ""] },
                },
            },
            { $group: { _id: "$location.area", views: { $sum: 1 } } },
            { $sort: { views: -1 } },
            { $limit: 10 },
        ]),
        Review.aggregate<{ averageRating: number; totalReviews: number }>([
            { $match: { businessId: business._id } },
            { $group: { _id: null, averageRating: { $avg: "$rating" }, totalReviews: { $sum: 1 } } },
        ]),
    ]);

    let viewsChange = 0;
    if (previousViews > 0) viewsChange = ((totalViews - previousViews) / previousViews) * 100;
    else if (totalViews > 0) viewsChange = 100;

    const viewsByDate = new Map(dailyViews.map((item) => [item._id, item.views]));

    const listingViews = Array.from({ length: period }, (_, i) => {
        const day = addDays(startDate, i);
        const date = lagosDateString(day);
        return {
            date,
            day: day.toLocaleDateString("en-US", { weekday: "short", timeZone: LAGOS_TIMEZONE }),
            views: viewsByDate.get(date) ?? 0,
        };
    });

    res.status(200).json({
        success: true,
        analytics: {
            period,
            totalViews,
            viewsChange: Number(viewsChange.toFixed(1)),
            averageRating: Number((ratingStats[0]?.averageRating ?? 0).toFixed(1)),
            totalReviews: ratingStats[0]?.totalReviews ?? 0,
            listingViews,
            commuterReach: commuterReach.map((item) => ({ location: item._id, views: item.views })),
        },
    });
};

// ==========================================
// PER-LISTING PERFORMANCE
// ==========================================

export const getListingPerformance = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);
    const period = parsePeriod(req);
    const startDate = addDays(startOfLagosDay(new Date()), -(period - 1));

    const [listings, viewStats] = await Promise.all([
        Listing.find({ businessId: business._id })
            .select("_id description photoUrls createdAt")
            .sort({ createdAt: -1 })
            .lean(),
        ListingView.aggregate<{ _id: unknown; views: number }>([
            { $match: { businessId: business._id, viewedAt: { $gte: startDate } } },
            { $group: { _id: "$listingId", views: { $sum: 1 } } },
        ]),
    ]);

    const viewsByListing = new Map(viewStats.map((item) => [String(item._id), item.views]));

    const performance = listings
        .map((listing) => ({
            listingId: listing._id,
            description: listing.description,
            photoUrls: listing.photoUrls,
            views: viewsByListing.get(String(listing._id)) ?? 0,
            createdAt: listing.createdAt,
        }))
        // Highest performing listings first
        .sort((a, b) => b.views - a.views);

    res.status(200).json({ success: true, period, listings: performance });
};
