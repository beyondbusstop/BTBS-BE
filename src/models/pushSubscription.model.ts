import { Schema, model } from "mongoose";

// One document per browser / installed PWA that allowed notifications.
const pushSubscriptionSchema = new Schema(
    {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        endpoint: { type: String, required: true, unique: true },
        keys: {
            p256dh: { type: String, required: true },
            auth: { type: String, required: true },
        },
        userAgent: { type: String, maxlength: 300 },
        lastSuccessAt: { type: Date },
    },
    { timestamps: true }
);

pushSubscriptionSchema.index({ userId: 1 });

export const PushSubscription = model("PushSubscription", pushSubscriptionSchema);
