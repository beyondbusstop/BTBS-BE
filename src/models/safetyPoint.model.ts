import { Schema, model } from "mongoose";

export const SAFETY_CATEGORIES = ["police station", "hospital", "fire station", "other"] as const;

// Team-curated safety points. Field names (location.Latitude / Longitude)
// are kept as-is because the frontend reads them in this shape.
const safetyPointSchema = new Schema(
    {
        name: { type: String, required: true, trim: true },
        category: { type: String, lowercase: true, enum: SAFETY_CATEGORIES },
        location: {
            Latitude: { type: Number, min: -90, max: 90 },
            Longitude: { type: Number, min: -180, max: 180 },
        },
        address: { type: String, trim: true },
        contact: { type: String, trim: true },
        verificationNote: { type: String, default: "Verified by BTBS Team" },
    },
    { timestamps: true }
);

safetyPointSchema.index({ category: 1 });

export const SafetyPoint = model("SafetyPoint", safetyPointSchema);
