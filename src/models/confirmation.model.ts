import { Schema, model, type InferSchemaType } from "mongoose";

const confirmationSchema = new Schema(
    {
        routeId: { type: Schema.Types.ObjectId, ref: "Route", required: true },
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        confirmedFare: { type: Number, required: true, min: 0 },
        confirmedAt: { type: Date, default: Date.now },
        fareFairness: { type: Number, min: 1, max: 5 },
        everOvercharged: { type: Boolean },
        easeFindingTransport: { type: Number, min: 1, max: 5 },
        isVerified: { type: Boolean, default: false },
        reportSource: { type: String, enum: ["user", "moderator", "admin"], default: "user" },
        notes: { type: String, trim: true, maxlength: 500 },
    },
    { timestamps: true }
);

// Confidence window + fare range (newest first per route)
confirmationSchema.index({ routeId: 1, confirmedAt: -1 });
// Per-user cooldown check
confirmationSchema.index({ userId: 1, routeId: 1, confirmedAt: -1 });

export type ConfirmationFields = InferSchemaType<typeof confirmationSchema>;

export const Confirmation = model("Confirmation", confirmationSchema);
