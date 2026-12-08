import { Schema, model } from "mongoose";

// Raw view events feed advertiser analytics (7/30-day windows plus the previous
// period for comparison). Events are deleted automatically after 180 days so
// the collection stays bounded as traffic grows.
export const LISTING_VIEW_RETENTION_DAYS = 180;

const listingViewSchema = new Schema(
    {
        listingId: { type: Schema.Types.ObjectId, ref: "Listing", required: true },
        businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
        userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
        // User id, or a hash of IP + user agent for anonymous viewers; used to
        // count one view per viewer per 30 minutes.
        viewerKey: { type: String },
        // Where the commuter was when they viewed the listing
        location: {
            lat: { type: Number },
            lng: { type: Number },
            area: { type: String, trim: true },
        },
        // 30-minute window number; one view per viewer per listing per window
        viewBucket: { type: Number },
        viewedAt: { type: Date, default: Date.now },
        expiresAt: {
            type: Date,
            default: () => new Date(Date.now() + LISTING_VIEW_RETENTION_DAYS * 24 * 60 * 60 * 1000),
        },
    },
    { timestamps: false, versionKey: false }
);

listingViewSchema.index({ businessId: 1, viewedAt: -1 });
listingViewSchema.index(
    { listingId: 1, viewerKey: 1, viewBucket: 1 },
    { unique: true, partialFilterExpression: { viewBucket: { $exists: true } } }
);
listingViewSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ListingView = model("ListingView", listingViewSchema);
