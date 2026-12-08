import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";

export const USER_ROLES = ["commuter", "business", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ["active", "suspended"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const MAX_TRUSTED_CONTACTS = 3;
export const MAX_SAVED_ROUTES = 100;
export const MAX_RECENT_SEARCHES = 10;

const trustedContactSchema = new Schema(
    {
        name: { type: String, required: true, trim: true, maxlength: 80 },
        email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    },
    { _id: false }
);

const recentSearchSchema = new Schema(
    {
        originName: { type: String, trim: true },
        destinationName: { type: String, trim: true },
        originLat: { type: Number, required: true },
        originLng: { type: Number, required: true },
        destinationLat: { type: Number, required: true },
        destinationLng: { type: Number, required: true },
        vehicleType: { type: String },
        resultCount: { type: Number, default: 0 },
        searchedAt: { type: Date, default: Date.now },
    },
    { _id: false }
);

const userSchema = new Schema(
    {
        fullName: {
            type: String,
            trim: true,
            required: function (this: { role?: string }) {
                return this.role === "commuter";
            },
        },
        businessName: {
            type: String,
            trim: true,
            required: function (this: { role?: string }) {
                return this.role === "business";
            },
        },
        email: { type: String, required: true, unique: true, trim: true, lowercase: true },
        // bcrypt hash; never returned by default
        password: { type: String, required: true, select: false },
        category: {
            type: String,
            required: function (this: { role?: string }) {
                return this.role === "business";
            },
        },
        businessAddress: { type: String, trim: true },
        role: { type: String, enum: USER_ROLES, default: "commuter" },
        isVerified: { type: Boolean, default: false },
        // Suspended accounts cannot log in or use the API (see middleware/auth.ts)
        status: { type: String, enum: USER_STATUSES, default: "active" },
        suspendedReason: { type: String, trim: true, maxlength: 500 },
        suspendedAt: { type: Date },
        profilePicture: { type: String, default: null },

        // Hashed one-time codes (see lib/otp.ts). Never returned by default.
        otp: { type: String, select: false },
        otpExpiry: { type: Date, select: false },
        otpAttempts: { type: Number, default: 0, select: false },
        resetPasswordOtp: { type: String, select: false },
        resetPasswordOtpExpiry: { type: Date, select: false },
        resetPasswordOtpAttempts: { type: Number, default: 0, select: false },

        trustedContacts: { type: [trustedContactSchema], default: [] },
        savedRoutes: { type: [{ type: Schema.Types.ObjectId, ref: "Route" }], default: [], select: false },
        recentSearches: { type: [recentSearchSchema], default: [], select: false },

        // Kept for existing clients; `createdAt` is the canonical field.
        timestamp: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

// Admin user list: newest first, filtered by role / status
userSchema.index({ createdAt: -1 });
userSchema.index({ role: 1, createdAt: -1 });

export type UserFields = InferSchemaType<typeof userSchema>;
export type UserDocument = HydratedDocument<UserFields>;

export const User = model("User", userSchema);
