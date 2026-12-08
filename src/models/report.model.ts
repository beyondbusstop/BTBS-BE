import { Schema, model, type InferSchemaType } from "mongoose";

export const REPORT_TYPES = ["incorrect_route", "outdated_fare", "inaccurate_information"] as const;
export const REPORT_STATUSES = ["pending", "reviewed", "resolved", "rejected"] as const;

const reportSchema = new Schema(
    {
        routeId: { type: Schema.Types.ObjectId, ref: "Route", required: true },
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        reportType: { type: String, enum: REPORT_TYPES, required: true },
        description: { type: String, trim: true, maxlength: 500 },
        status: { type: String, enum: REPORT_STATUSES, default: "pending" },
        reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
        reviewedAt: { type: Date },
        // Admin note on the decision (internal; not shown to the reporter)
        reviewNote: { type: String, trim: true, maxlength: 500 },
    },
    { timestamps: true }
);

reportSchema.index({ routeId: 1, createdAt: -1 });
reportSchema.index({ status: 1, createdAt: -1 });
// Per-user cooldown check
reportSchema.index({ userId: 1, routeId: 1, createdAt: -1 });

export type ReportFields = InferSchemaType<typeof reportSchema>;

export const Report = model("Report", reportSchema);
