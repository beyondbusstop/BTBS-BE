import crypto from "node:crypto";
import type { Request, Response } from "express";
import { Types } from "mongoose";
import { Listing } from "../models/listing.model";
import { Business, type BusinessDocument } from "../models/business.model";
import { ListingView } from "../models/listingView.model";
import { badRequest, isDuplicateKeyError, notFound } from "../lib/errors";
import { currentUser, objectIdParam, queryNumber } from "../lib/request";
import { isValidLatLng, kmToMongoMetres } from "../lib/geo";
import { cached, roundCoord } from "../lib/cache";
import { uploadImage } from "../config/cloudinary";
import { logger } from "../lib/logger";
import { maps } from "../services/maps";
import { isPlacementActive, invalidatePublicListings } from "../services/subscription.service";

const DEFAULT_LISTING_RADIUS_KM = 10;
const MAX_LISTING_RADIUS_KM = 50;
const DEFAULT_LISTING_LIMIT = 50;
const MAX_LISTING_LIMIT = 100;
const VIEW_DEDUPE_MINUTES = 30;

interface ListingLike {
    _id: unknown;
    description: string;
    location?: { lat: number; lng: number } | null;
    photoUrls?: string[];
    createdAt?: Date;
    updatedAt?: Date;
}

interface BusinessLike {
    _id: unknown;
    businessName: string;
    category: string;
    ownerId: unknown;
    isPremium?: boolean | null;
    subscriptionStatus?: string | null;
    trialEndDate?: Date | null;
    subscriptionEndDate?: Date | null;
}

const formatListing = (listing: ListingLike, business: BusinessLike) => ({
    _id: listing._id,
    businessName: business.businessName,
    category: business.category,
    description: listing.description,
    location: listing.location,
    photoUrls: listing.photoUrls ?? [],
    vendorId: business.ownerId,
    createdAt: listing.createdAt,
    updatedAt: listing.updatedAt,
});

const findOwnBusiness = async (req: Request): Promise<BusinessDocument> => {
    if (req.business) return req.business;

    const business = await Business.findOne({ ownerId: currentUser(req)._id });
    if (!business) throw notFound("Business profile not found");
    return business;
};

// ==========================================
// VENDOR: MY LISTINGS
// ==========================================

export const createListing = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);

    const listing = await Listing.create({
        businessId: business._id,
        description: String(req.body.description).trim(),
        location: { lat: req.body.location.lat, lng: req.body.location.lng },
        photoUrls: req.body.photoUrls ?? [],
    });

    await invalidatePublicListings();

    res.status(201).json({ success: true, listing: formatListing(listing, business) });
};

export const getMyListings = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);

    const listings = await Listing.find({ businessId: business._id }).sort({ createdAt: -1 }).lean();

    res.status(200).json({ success: true, listings: listings.map((listing) => formatListing(listing, business)) });
};

export const updateListing = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);

    const listing = await Listing.findOne({ _id: objectIdParam(req, "listingId"), businessId: business._id });
    if (!listing) throw notFound("Listing not found or you do not own this listing");

    if (req.body.description !== undefined) listing.description = String(req.body.description).trim();
    if (req.body.location !== undefined) listing.location = { lat: req.body.location.lat, lng: req.body.location.lng };
    if (req.body.photoUrls !== undefined) listing.photoUrls = req.body.photoUrls;

    await listing.save();
    await invalidatePublicListings();

    res.status(200).json({ success: true, message: "Listing updated successfully", listing: formatListing(listing, business) });
};

export const deleteListing = async (req: Request, res: Response) => {
    const business = await findOwnBusiness(req);

    const deleted = await Listing.findOneAndDelete({ _id: objectIdParam(req, "listingId"), businessId: business._id });
    if (!deleted) throw notFound("Listing not found or you do not own this listing");

    await invalidatePublicListings();

    res.status(200).json({ success: true, message: "Listing deleted successfully" });
};

export const uploadListingPhotos = async (req: Request, res: Response) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) throw badRequest("No photos were uploaded");

    const urls = await Promise.all(files.map((file) => uploadImage(file.buffer, "btbs/listings")));

    res.status(200).json({ success: true, urls });
};

// ==========================================
// PUBLIC LISTINGS (sponsored placements)
// ==========================================

const loadPublicListings = async (near: { lat: number; lng: number; radiusKm: number } | null, limit: number) => {
    const query = near
        ? Listing.find({
              geo: {
                  $nearSphere: {
                      $geometry: { type: "Point", coordinates: [near.lng, near.lat] },
                      $maxDistance: kmToMongoMetres(near.radiusKm),
                  },
              },
          })
        : Listing.find().sort({ createdAt: -1 });

    const listings = await query
        .limit(limit)
        .populate<{ businessId: BusinessLike | null }>({
            path: "businessId",
            select: "businessName category ownerId isPremium subscriptionStatus trialEndDate subscriptionEndDate",
        })
        .lean();

    const now = new Date();

    const formatted = listings
        // Skip listings whose business account no longer exists
        .filter((listing): listing is typeof listing & { businessId: BusinessLike } => listing.businessId !== null)
        .map((listing) => {
            const business = listing.businessId;
            const sponsored = isPlacementActive(
                business as Parameters<typeof isPlacementActive>[0],
                now
            );
            return {
                ...formatListing(listing, business),
                // Boosted Placement: clearly labelled and shown ahead of other listings
                sponsored,
                sponsoredLabel: sponsored ? "Sponsored" : null,
            };
        });

    // Stable sort keeps distance / recency order within each group
    return formatted.sort((a, b) => Number(b.sponsored) - Number(a.sponsored));
};

export const getPublicListings = async (req: Request, res: Response) => {
    const lat = queryNumber(req, "lat");
    const lng = queryNumber(req, "lng");
    const radius = queryNumber(req, "radius");
    const requestedLimit = queryNumber(req, "limit");

    if (requestedLimit !== undefined && (!Number.isInteger(requestedLimit) || requestedLimit <= 0)) {
        throw badRequest("Limit must be a positive whole number");
    }
    const limit = Math.min(requestedLimit ?? DEFAULT_LISTING_LIMIT, MAX_LISTING_LIMIT);

    if ((lat === undefined) !== (lng === undefined)) {
        throw badRequest("Both lat and lng are required for a location search");
    }

    let listings;

    if (lat !== undefined && lng !== undefined) {
        const radiusKm = radius ?? DEFAULT_LISTING_RADIUS_KM;
        if (!isValidLatLng(lat, lng) || !Number.isFinite(radiusKm) || radiusKm <= 0) {
            throw badRequest("Invalid location or radius");
        }

        const near = { lat, lng, radiusKm: Math.min(radiusKm, MAX_LISTING_RADIUS_KM) };
        listings = await cached(
            `listings:near:${roundCoord(lat)}:${roundCoord(lng)}:${near.radiusKm}:${limit}`,
            30,
            () => loadPublicListings(near, limit)
        );
    } else {
        // Only the default page is cached so it can be invalidated by one key
        listings =
            limit === DEFAULT_LISTING_LIMIT
                ? await cached("listings:newest", 60, () => loadPublicListings(null, limit))
                : await loadPublicListings(null, limit);
    }

    res.status(200).json({ success: true, listings });
};

// ==========================================
// SINGLE LISTING + VIEW TRACKING
// ==========================================

const viewerKeyFor = (req: Request): string =>
    req.user
        ? `user:${req.user._id}`
        : `anon:${crypto
              .createHash("sha256")
              .update(`${req.ip ?? ""}|${req.headers["user-agent"] ?? ""}`)
              .digest("hex")
              .slice(0, 32)}`;

/**
 * Records one view per viewer per 30-minute window. Runs after the response is
 * sent. A unique index on (listing, viewer, window) makes this race-free.
 */
const recordView = async (req: Request, listingId: Types.ObjectId, businessId: Types.ObjectId) => {
    const viewerKey = viewerKeyFor(req);
    const viewBucket = Math.floor(Date.now() / (VIEW_DEDUPE_MINUTES * 60 * 1000));

    if (await ListingView.exists({ listingId, viewerKey, viewBucket })) return;

    const lat = queryNumber(req, "lat");
    const lng = queryNumber(req, "lng");
    const hasLocation = lat !== undefined && lng !== undefined && isValidLatLng(lat, lng);

    // Area name powers the advertiser's "commuter reach" chart (cached per ~10 m)
    const area = hasLocation
        ? await maps
              .reverseGeocode({ lat, lng })
              .then((result) => result.area)
              .catch(() => null)
        : null;

    try {
        await ListingView.create({
            listingId,
            businessId,
            userId: req.user?._id ?? null,
            viewerKey,
            viewBucket,
            location: { lat: hasLocation ? lat : null, lng: hasLocation ? lng : null, area },
        });
    } catch (error) {
        // A concurrent request already counted this view
        if (!isDuplicateKeyError(error)) throw error;
    }
};

export const getListingById = async (req: Request, res: Response) => {
    const listing = await Listing.findById(objectIdParam(req, "listingId"))
        .populate<{ businessId: BusinessLike | null }>({
            path: "businessId",
            select: "businessName category ownerId isPremium subscriptionStatus trialEndDate subscriptionEndDate",
        })
        .lean();

    if (!listing || !listing.businessId) throw notFound("Listing not found");

    const business = listing.businessId;
    const sponsored = isPlacementActive(business as Parameters<typeof isPlacementActive>[0]);

    res.status(200).json({
        success: true,
        listing: {
            ...formatListing(listing, business),
            isPremium: business.isPremium,
            subscriptionStatus: business.subscriptionStatus,
            sponsored,
            sponsoredLabel: sponsored ? "Sponsored" : null,
        },
    });

    // Analytics must never slow down or fail the commuter's request
    recordView(req, listing._id as Types.ObjectId, business._id as Types.ObjectId).catch((error) =>
        logger.warn({ err: error }, "Failed to record listing view")
    );
};
