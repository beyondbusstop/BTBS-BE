import { Schema, model, type InferSchemaType } from "mongoose";

// One entry per change an admin makes from the portal (or an admin-only API).
// Entries are never edited or deleted from the API; MongoDB removes them after
// two years.
export const AUDIT_RETENTION_DAYS = 730;

export const AUDIT_TARGET_TYPES = ["user", "route", "report", "business", "announcement", "safety_point"] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

const auditLogSchema = new Schema(
    {
        adminId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        // e.g. "route.hide", "user.suspend", "announcement.send"
        action: { type: String, required: true, trim: true, maxlength: 60 },
        targetType: { type: String, enum: AUDIT_TARGET_TYPES, required: true },
        targetId: { type: Schema.Types.ObjectId, required: true },
        // Short human label for the target ("Ojota → CMS", an email) so the log
        // still reads well after the record is deleted
        targetLabel: { type: String, trim: true, maxlength: 200 },
        before: { type: Schema.Types.Mixed },
        after: { type: Schema.Types.Mixed },
        reason: { type: String, trim: true, maxlength: 500 },
        expiresAt: {
            type: Date,
            default: () => new Date(Date.now() + AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000),
        },
    },
    { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ adminId: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type AuditLogFields = InferSchemaType<typeof auditLogSchema>;

export const AuditLog = model("AuditLog", auditLogSchema);
