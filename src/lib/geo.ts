// Shared helpers for MongoDB geospatial queries.
//
// GeoJSON stores coordinates as [longitude, latitude] (note the order).
// Distances use the same Earth radius as the app's haversine helpers (6371 km)
// so database filtering and in-app distance maths agree.

export const EARTH_RADIUS_KM = 6371;

// MongoDB's $geoNear / $nearSphere metre distances assume a 6378.1 km radius.
// Scale metre limits by this factor so a "5 km" haversine radius is never
// cut short by the database.
const MONGO_METRE_SCALE = 6378.1 / EARTH_RADIUS_KM;

export interface GeoPoint {
    type: "Point";
    coordinates: [number, number];
}

export const isValidLatLng = (lat: number, lng: number): boolean =>
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

/** { lat, lng } -> GeoJSON Point, or undefined if the coordinates are invalid. */
export const toPoint = (lat: unknown, lng: unknown): GeoPoint | undefined => {
    const latNum = Number(lat);
    const lngNum = Number(lng);

    if (lat === undefined || lat === null || lng === undefined || lng === null) return undefined;
    if (!isValidLatLng(latNum, lngNum)) return undefined;

    return { type: "Point", coordinates: [lngNum, latNum] };
};

/** Haversine radius (km) -> $maxDistance in metres for $geoNear / $nearSphere. */
export const kmToMongoMetres = (km: number): number => km * 1000 * MONGO_METRE_SCALE;

/** Haversine radius (km) -> radians for $centerSphere. */
export const kmToRadians = (km: number): number => km / EARTH_RADIUS_KM;

const toRad = (deg: number): number => (deg * Math.PI) / 180;

export const haversineKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);

    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;

    return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/**
 * Aggregation expression: haversine distance (km) from a fixed point to the
 * coordinates stored at `latPath` / `lngPath` (e.g. "$destination.lat").
 * Mirrors haversineKm() so database ranking matches in-app maths.
 */
export const haversineKmExpr = (lat: number, lng: number, latPath: string, lngPath: string) => {
    const lat1 = toRad(lat);
    const lat2 = { $degreesToRadians: latPath };
    const halfDLat = { $divide: [{ $subtract: [lat2, lat1] }, 2] };
    const halfDLng = {
        $divide: [{ $subtract: [{ $degreesToRadians: lngPath }, toRad(lng)] }, 2],
    };

    const a = {
        $add: [
            { $pow: [{ $sin: halfDLat }, 2] },
            { $multiply: [Math.cos(lat1), { $cos: lat2 }, { $pow: [{ $sin: halfDLng }, 2] }] },
        ],
    };

    return {
        $multiply: [EARTH_RADIUS_KM, 2, { $atan2: [{ $sqrt: a }, { $sqrt: { $subtract: [1, a] } }] }],
    };
};

// Mongoose sub-schema definition for a GeoJSON Point.
export const pointSchemaDefinition = {
    type: { type: String, enum: ["Point"] },
    coordinates: { type: [Number] },
};
