import { Schema, model, type InferSchemaType, type HydratedDocument, type Query } from "mongoose";
import { toPoint, pointSchemaDefinition } from "../lib/geo";

export const VEHICLE_TYPES = ["bus", "brt", "keke", "taxi"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const CONFIDENCE_LEVELS = ["High", "Medium", "Unconfirmed"] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

const pointSchema = new Schema(pointSchemaDefinition, { _id: false });

const placeSchema = new Schema(
    {
        placeId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
    },
    { _id: false }
);

const routeSchema = new Schema(
    {
        origin: { type: placeSchema, required: true },
        destination: { type: placeSchema, required: true },
        vehicleType: { type: String, enum: VEHICLE_TYPES, required: true },

        // Route-level guidance: where to board, transfer (optional) and alight
        boardingPoint: {
            placeId: { type: String },
            name: { type: String, required: true, trim: true },
        },
        transferPoint: {
            placeId: { type: String },
            name: { type: String, trim: true },
        },
        dropOffPoint: {
            placeId: { type: String },
            name: { type: String, required: true, trim: true },
        },

        fareLow: { type: Number, required: true, min: 0 },
        fareHigh: { type: Number, required: true, min: 0 },
        averageFare: { type: Number, required: true, min: 0 },

        totalConfirmations: { type: Number, default: 0 },
        confidenceScore: { type: Number, default: 0, min: 0, max: 100 },
        confidenceLevel: { type: String, enum: CONFIDENCE_LEVELS, default: "Unconfirmed" },
        lastConfirmedAt: { type: Date },
        // When the confidence score was last computed (the score decays with age)
        confidenceUpdatedAt: { type: Date },

        createdBy: { type: Schema.Types.ObjectId, ref: "User" },

        // Hidden by an admin: kept (with its fare history) but left out of
        // every public query. Use VISIBLE_ROUTE in public filters.
        hidden: { type: Boolean, default: false },

        // GeoJSON copies of origin/destination for 2dsphere queries.
        // Derived automatically from origin/destination; hidden from responses.
        originGeo: { type: pointSchema, select: false },
        destinationGeo: { type: pointSchema, select: false },
    },
    { timestamps: true }
);

// Geospatial indexes used by route search ($geoNear on originGeo,
// $geoWithin on destinationGeo).
routeSchema.index({ originGeo: "2dsphere", vehicleType: 1 });
routeSchema.index({ destinationGeo: "2dsphere" });
routeSchema.index({ createdAt: -1 });
routeSchema.index({ hidden: 1, createdAt: -1 });
// Confidence-decay job
routeSchema.index({ confidenceScore: 1, confidenceUpdatedAt: 1 });

// ==========================================
// KEEP GEO FIELDS IN SYNC
// ==========================================

routeSchema.pre("validate", function () {
    if (this.isNew || this.isModified("origin")) {
        this.set("originGeo", toPoint(this.origin?.lat, this.origin?.lng));
    }
    if (this.isNew || this.isModified("destination")) {
        this.set("destinationGeo", toPoint(this.destination?.lat, this.destination?.lng));
    }
});

// findOneAndUpdate / updateOne bypass document hooks, so derive geo fields here too
function syncGeoOnUpdate(this: Query<unknown, unknown>) {
    const update = this.getUpdate() as Record<string, unknown> | null;
    if (!update || Array.isArray(update)) return;

    const $set = (update.$set as Record<string, unknown> | undefined) ?? {};

    // Never accept client-supplied geo fields; always derive them
    for (const key of ["originGeo", "destinationGeo"]) {
        delete update[key];
        delete $set[key];
    }

    const origin = ($set.origin ?? update.origin) as { lat?: number; lng?: number } | undefined;
    const destination = ($set.destination ?? update.destination) as { lat?: number; lng?: number } | undefined;

    const originGeo = origin ? toPoint(origin.lat, origin.lng) : undefined;
    const destinationGeo = destination ? toPoint(destination.lat, destination.lng) : undefined;

    if (originGeo) $set.originGeo = originGeo;
    if (destinationGeo) $set.destinationGeo = destinationGeo;

    if (Object.keys($set).length > 0) update.$set = $set;
}

routeSchema.pre("findOneAndUpdate", syncGeoOnUpdate);
routeSchema.pre("updateOne", syncGeoOnUpdate);

/** Filter for public queries. `$ne: true` also matches routes saved before the field existed. */
export const VISIBLE_ROUTE = { hidden: { $ne: true } } as const;

export type RouteFields = InferSchemaType<typeof routeSchema>;
export type RouteDocument = HydratedDocument<RouteFields>;

export const Route = model("Route", routeSchema);
