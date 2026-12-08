import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";

export const ANNOUNCEMENT_AUDIENCES = ["all", "commuter", "business"] as const;
export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number];

// queued → sending → sent. "failed" only if the job gives up on it.
export const ANNOUNCEMENT_STATUSES = ["queued", "sending", "sent", "failed"] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

export const ANNOUNCEMENT_TITLE_MAX = 120;
export const ANNOUNCEMENT_BODY_MAX = 400;

const announcementSchema = new Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_TITLE_MAX },
        body: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_BODY_MAX },
        // Path inside the app opened on tap, e.g. "/routes"
        url: { type: String, default: "/notifications", trim: true, maxlength: 300 },
        audience: { type: String, enum: ANNOUNCEMENT_AUDIENCES, required: true },
        status: { type: String, enum: ANNOUNCEMENT_STATUSES, default: "queued" },
        createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },

        startedAt: { type: Date },
        sentAt: { type: Date },
        error: { type: String },

        // Progress, updated after every batch so the portal can show it
        counts: {
            targeted: { type: Number, default: 0 }, // users in the audience when sending started
            processed: { type: Number, default: 0 }, // users handled so far
            inbox: { type: Number, default: 0 }, // inbox items created
            pushed: { type: Number, default: 0 }, // devices that accepted the push
            failed: { type: Number, default: 0 }, // devices that rejected it
        },

        // Batch cursor and lease (so a crash mid-send resumes, and two
        // instances never send the same announcement)
        lastUserId: { type: Schema.Types.ObjectId, default: null },
        leaseUntil: { type: Date, default: null },
    },
    { timestamps: true }
);

announcementSchema.index({ status: 1, createdAt: 1 });
announcementSchema.index({ createdBy: 1, createdAt: -1 });
announcementSchema.index({ createdAt: -1 });

export type AnnouncementFields = InferSchemaType<typeof announcementSchema>;
export type AnnouncementDocument = HydratedDocument<AnnouncementFields>;

export const Announcement = model("Announcement", announcementSchema);
