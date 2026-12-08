import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";

export const SUBSCRIPTION_STATUSES = ["trial", "active", "expired"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

const businessSchema = new Schema(
    {
        ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
        businessName: { type: String, required: true, trim: true },
        category: { type: String, required: true, trim: true },
        businessAddress: { type: String, trim: true },
        isPremium: { type: Boolean, default: false },
        trialStartDate: { type: Date, default: Date.now },
        trialEndDate: { type: Date },
        subscriptionStatus: { type: String, enum: SUBSCRIPTION_STATUSES, default: "trial" },
        subscriptionEndDate: { type: Date },
        // Notification bookkeeping (one reminder per trial / paid period)
        trialReminderSentAt: { type: Date, default: null },
        subscriptionReminderFor: { type: Date, default: null },
    },
    { timestamps: true }
);

// Used by the expiry job and the admin business list
businessSchema.index({ subscriptionStatus: 1, trialEndDate: 1 });
businessSchema.index({ subscriptionStatus: 1, subscriptionEndDate: 1 });

export type BusinessFields = InferSchemaType<typeof businessSchema>;
export type BusinessDocument = HydratedDocument<BusinessFields>;

export const Business = model("Business", businessSchema);
