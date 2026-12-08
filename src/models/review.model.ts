import { Schema, model } from "mongoose";

const reviewSchema = new Schema(
    {
        listingId: { type: Schema.Types.ObjectId, ref: "Listing", required: true },
        businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        rating: { type: Number, required: true, min: 1, max: 5 },
        comment: { type: String, trim: true, maxlength: 1000 },
    },
    { timestamps: true }
);

// One review per user per listing (also serves "reviews for a listing" queries)
reviewSchema.index({ listingId: 1, userId: 1 }, { unique: true });
reviewSchema.index({ listingId: 1, createdAt: -1 });
reviewSchema.index({ businessId: 1 });

export const Review = model("Review", reviewSchema);
