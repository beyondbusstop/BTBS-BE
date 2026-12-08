import { Schema, model, type InferSchemaType } from "mongoose";

export const NOTIFICATION_TYPES = [
    "confirm_fare", // trip ended: "How much did you pay?"
    "report_update", // a commuter's route report was reviewed
    "trial_ending",
    "subscription_ending",
    "subscription_expired",
    "payment_success",
    "new_review",
    "announcement", // sent by the team from the admin portal
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

// In-app inbox. Every notification is stored here (so nothing is lost when a
// device has push turned off) and also pushed to the user's devices.
export const NOTIFICATION_RETENTION_DAYS = 90;

const notificationSchema = new Schema(
    {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        type: { type: String, enum: NOTIFICATION_TYPES, required: true },
        title: { type: String, required: true, maxlength: 120 },
        body: { type: String, required: true, maxlength: 400 },
        // Frontend path opened when the notification is tapped
        url: { type: String, default: "/" },
        readAt: { type: Date, default: null },
        // Set on announcement notifications, so opens can be counted per announcement
        announcementId: { type: Schema.Types.ObjectId, ref: "Announcement" },
        expiresAt: {
            type: Date,
            default: () => new Date(Date.now() + NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000),
        },
    },
    { timestamps: true }
);

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1 });
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
notificationSchema.index(
    { announcementId: 1, readAt: 1 },
    { partialFilterExpression: { announcementId: { $exists: true } } }
);

export type NotificationFields = InferSchemaType<typeof notificationSchema>;

export const Notification = model("Notification", notificationSchema);
