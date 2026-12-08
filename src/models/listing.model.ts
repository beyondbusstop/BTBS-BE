import { Schema, model, type InferSchemaType } from "mongoose";
import { toPoint, pointSchemaDefinition } from "../lib/geo";

const pointSchema = new Schema(pointSchemaDefinition, { _id: false });

export const MAX_LISTING_PHOTOS = 5;

const listingSchema = new Schema(
    {
        businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
        description: { type: String, required: true, trim: true, maxlength: 2000 },
        location: {
            lat: { type: Number, required: true, min: -90, max: 90 },
            lng: { type: Number, required: true, min: -180, max: 180 },
        },
        photoUrls: { type: [String], default: [] },
        // GeoJSON copy of `location` for 2dsphere queries. Derived; hidden from responses.
        geo: { type: pointSchema, select: false },
    },
    { timestamps: true }
);

listingSchema.index({ geo: "2dsphere" });
listingSchema.index({ businessId: 1, createdAt: -1 });
listingSchema.index({ createdAt: -1 });

// Keep `geo` in sync with `location` (create and listing.save() both pass here)
listingSchema.pre("validate", function () {
    if (this.isNew || this.isModified("location")) {
        this.set("geo", toPoint(this.location?.lat, this.location?.lng));
    }
});

export type ListingFields = InferSchemaType<typeof listingSchema>;

export const Listing = model("Listing", listingSchema);
