import type { Request, Response } from "express";
import { Review } from "../models/review.model";
import { Listing } from "../models/listing.model";
import { conflict, isDuplicateKeyError, notFound } from "../lib/errors";
import { currentUser, objectIdParam, pagination } from "../lib/request";
import { Business } from "../models/business.model";
import { notifyLater } from "../services/notification.service";

export const createReview = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const listingId = objectIdParam(req, "listingId");

    const listing = await Listing.findById(listingId).select("businessId").lean();
    if (!listing) throw notFound("Listing not found");

    try {
        const review = await Review.create({
            listingId,
            businessId: listing.businessId,
            userId: user._id,
            rating: req.body.rating,
            comment: req.body.comment,
        });

        const business = await Business.findById(listing.businessId).select("ownerId").lean();
        if (business) {
            notifyLater(business.ownerId, {
                type: "new_review",
                title: `New ${review.rating}-star review`,
                body: review.comment ? `"${review.comment.slice(0, 120)}"` : "A commuter just rated your listing.",
                url: "/vendor/listings",
            });
        }

        res.status(201).json({ success: true, message: "Review submitted successfully", review });
    } catch (error) {
        // The unique (listingId, userId) index enforces one review per user
        if (isDuplicateKeyError(error)) throw conflict("You have already reviewed this listing");
        throw error;
    }
};

export const getListingReviews = async (req: Request, res: Response) => {
    const listingId = objectIdParam(req, "listingId");
    const { limit, skip } = pagination(req, 50, 200);

    const [reviews, stats] = await Promise.all([
        Review.find({ listingId }).sort({ createdAt: -1 }).skip(skip).limit(limit).populate("userId", "fullName").lean(),
        Review.aggregate<{ averageRating: number; totalReviews: number }>([
            { $match: { listingId } },
            { $group: { _id: null, averageRating: { $avg: "$rating" }, totalReviews: { $sum: 1 } } },
        ]),
    ]);

    res.status(200).json({
        success: true,
        summary: {
            averageRating: Number((stats[0]?.averageRating ?? 0).toFixed(1)),
            totalReviews: stats[0]?.totalReviews ?? 0,
        },
        reviews,
    });
};
