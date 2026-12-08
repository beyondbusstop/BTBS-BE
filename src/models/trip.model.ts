import crypto from "node:crypto";
import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";
import { VEHICLE_TYPES, CONFIDENCE_LEVELS } from "./route.model";

export const TRIP_STATUSES = ["planned", "active", "completed", "cancelled"] as const;

// Finished trips (and their last known location) are deleted after this many
// days to minimise retained location data (NDPR / PRD Appendix C).
export const FINISHED_TRIP_RETENTION_DAYS = 30;

const tripPointSchema = {
    placeId: { type: String },
    name: { type: String, required: true, trim: true },
};

const tripSchema = new Schema(
    {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        routeId: { type: Schema.Types.ObjectId, ref: "Route", required: true },
        shareToken: {
            type: String,
            unique: true,
            default: () => crypto.randomBytes(16).toString("hex"),
        },
        currentLocation: {
            latitude: { type: Number, min: -90, max: 90 },
            longitude: { type: Number, min: -180, max: 180 },
            updatedAt: { type: Date },
        },
        origin: {
            placeId: { type: String, required: true },
            name: { type: String, required: true, trim: true },
        },
        destination: {
            placeId: { type: String, required: true },
            name: { type: String, required: true, trim: true },
        },
        vehicleType: { type: String, enum: VEHICLE_TYPES, required: true },
        boardingPoint: tripPointSchema,
        transferPoint: {
            placeId: { type: String },
            name: { type: String, trim: true },
        },
        dropOffPoint: tripPointSchema,
        fareLow: { type: Number, required: true, min: 0 },
        fareHigh: { type: Number, required: true, min: 0 },
        confidenceScore: { type: Number, min: 0, max: 100 },
        confidenceLevel: { type: String, enum: CONFIDENCE_LEVELS },
        status: { type: String, enum: TRIP_STATUSES, default: "planned" },
        startedAt: { type: Date },
        endedAt: { type: Date },
        // TTL: MongoDB deletes the trip once this date passes
        expireAt: { type: Date },
    },
    { timestamps: true }
);

tripSchema.index({ userId: 1, createdAt: -1 });
tripSchema.index({ status: 1, startedAt: 1 });
tripSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export type TripFields = InferSchemaType<typeof tripSchema>;
export type TripDocument = HydratedDocument<TripFields>;

export const Trip = model("Trip", tripSchema);
