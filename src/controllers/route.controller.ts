import type { Request, Response } from "express";
import { Route, VEHICLE_TYPES, VISIBLE_ROUTE, type VehicleType } from "../models/route.model";
import { Confirmation } from "../models/confirmation.model";
import { User, MAX_RECENT_SEARCHES } from "../models/user.model";
import { badRequest, forbidden, notFound } from "../lib/errors";
import { currentUser, isPlainObject, objectIdParam, pagination, queryNumber, queryString } from "../lib/request";
import { haversineKm, haversineKmExpr, isValidLatLng, kmToMongoMetres, kmToRadians } from "../lib/geo";
import { cached, roundCoord } from "../lib/cache";
import { logger } from "../lib/logger";
import { audit, pick, reasonFrom } from "../lib/audit";
import type { Types } from "mongoose";

const DEFAULT_SEARCH_RADIUS_KM = 5;
const MAX_SEARCH_RADIUS_KM = 20;

// Upper bound on routes returned per search. Ranking happens in the database
// first, so the cap always keeps the best matches.
const MAX_SEARCH_CANDIDATES = 200;

// Identical searches within this window share one database query
const SEARCH_CACHE_SECONDS = 20;

interface PlaceInput {
    placeId: string;
    name: string;
    lat: number;
    lng: number;
}

interface StopInput {
    placeId?: string;
    name: string;
}

const toPlace = (value: Record<string, unknown>): PlaceInput => ({
    placeId: String(value.placeId).trim(),
    name: String(value.name).trim(),
    lat: Number(value.lat),
    lng: Number(value.lng),
});

const toStop = (value: Record<string, unknown>): StopInput => ({
    placeId: typeof value.placeId === "string" && value.placeId ? value.placeId : undefined,
    name: String(value.name).trim(),
});

// ==========================================
// CREATE ROUTE
// ==========================================

export const createRoute = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const body = req.body as Record<string, unknown>;

    const fareLow = Number(body.fareLow);
    const fareHigh = Number(body.fareHigh);
    const averageFare = body.averageFare !== undefined ? Number(body.averageFare) : (fareLow + fareHigh) / 2;

    const route = await Route.create({
        origin: toPlace(body.origin as Record<string, unknown>),
        destination: toPlace(body.destination as Record<string, unknown>),
        vehicleType: body.vehicleType as VehicleType,
        boardingPoint: toStop(body.boardingPoint as Record<string, unknown>),
        transferPoint: isPlainObject(body.transferPoint) ? toStop(body.transferPoint) : undefined,
        dropOffPoint: toStop(body.dropOffPoint as Record<string, unknown>),
        fareLow,
        fareHigh,
        averageFare,
        totalConfirmations: 0,
        confidenceScore: 0,
        confidenceLevel: "Unconfirmed",
        createdBy: user._id,
    });

    res.status(201).json({
        success: true,
        message: "Route created successfully",
        route: {
            id: route._id,
            origin: route.origin,
            destination: route.destination,
            vehicleType: route.vehicleType,
            boardingPoint: route.boardingPoint,
            transferPoint: route.transferPoint?.name ? route.transferPoint : null,
            dropOffPoint: route.dropOffPoint,
            fare: { low: route.fareLow, high: route.fareHigh, average: route.averageFare },
            confidence: { score: route.confidenceScore, level: route.confidenceLevel },
            totalConfirmations: route.totalConfirmations,
            createdBy: route.createdBy,
            createdAt: route.createdAt,
            updatedAt: route.updatedAt,
        },
    });
};

// ==========================================
// SEARCH ROUTES
// ==========================================

interface SearchParams {
    originLat: number;
    originLng: number;
    destinationLat: number;
    destinationLng: number;
    radiusKm: number;
    vehicleType?: VehicleType;
}

interface RouteRow {
    _id: unknown;
    origin: PlaceInput;
    destination: PlaceInput;
    vehicleType: string;
    boardingPoint?: StopInput;
    transferPoint?: Partial<StopInput>;
    dropOffPoint?: StopInput;
    fareLow: number;
    fareHigh: number;
    averageFare: number;
    confidenceScore: number;
    confidenceLevel: string;
    totalConfirmations: number;
    lastConfirmedAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
}

const parseSearchParams = (req: Request): SearchParams => {
    const originLat = queryNumber(req, "originLat");
    const originLng = queryNumber(req, "originLng");
    const destinationLat = queryNumber(req, "destinationLat");
    const destinationLng = queryNumber(req, "destinationLng");

    if (originLat === undefined || originLng === undefined) throw badRequest("Origin coordinates are required");
    if (destinationLat === undefined || destinationLng === undefined) {
        throw badRequest("Destination coordinates are required");
    }
    if (!isValidLatLng(originLat, originLng)) throw badRequest("Invalid origin coordinates");
    if (!isValidLatLng(destinationLat, destinationLng)) throw badRequest("Invalid destination coordinates");

    let radiusKm = DEFAULT_SEARCH_RADIUS_KM;
    const radius = queryNumber(req, "radius");
    if (radius !== undefined) {
        if (!Number.isFinite(radius) || radius <= 0) throw badRequest("Radius must be a positive number");
        radiusKm = Math.min(radius, MAX_SEARCH_RADIUS_KM);
    }

    let vehicleType: VehicleType | undefined;
    const vehicle = queryString(req, "vehicleType")?.trim().toLowerCase();
    if (vehicle && vehicle !== "all") {
        if (!(VEHICLE_TYPES as readonly string[]).includes(vehicle)) {
            throw badRequest("Vehicle type must be bus, brt, keke, or taxi");
        }
        vehicleType = vehicle as VehicleType;
    }

    return { originLat, originLng, destinationLat, destinationLng, radiusKm, vehicleType };
};

const findMatchingRoutes = async (p: SearchParams) => {
    // $geoNear finds routes whose origin is within the radius of the user's
    // origin; the query restricts those to routes whose destination is within
    // the radius of the user's destination. Only matches leave the database.
    const routes = await Route.aggregate<RouteRow>([
        {
            $geoNear: {
                near: { type: "Point", coordinates: [p.originLng, p.originLat] },
                key: "originGeo",
                distanceField: "_originDistanceMeters",
                maxDistance: kmToMongoMetres(p.radiusKm),
                spherical: true,
                query: {
                    ...VISIBLE_ROUTE,
                    ...(p.vehicleType && { vehicleType: p.vehicleType }),
                    destinationGeo: {
                        $geoWithin: {
                            $centerSphere: [[p.destinationLng, p.destinationLat], kmToRadians(p.radiusKm)],
                        },
                    },
                },
            },
        },
        // Rank in the database so the cap keeps the best matches
        {
            $addFields: {
                _totalDistanceKm: {
                    $add: [
                        haversineKmExpr(p.originLat, p.originLng, "$origin.lat", "$origin.lng"),
                        haversineKmExpr(p.destinationLat, p.destinationLng, "$destination.lat", "$destination.lng"),
                    ],
                },
            },
        },
        { $sort: { _totalDistanceKm: 1, confidenceScore: -1, totalConfirmations: -1, _id: 1 } },
        { $limit: MAX_SEARCH_CANDIDATES },
        { $project: { originGeo: 0, destinationGeo: 0, _originDistanceMeters: 0, _totalDistanceKm: 0, __v: 0, hidden: 0 } },
    ]);

    return routes
        .map((route) => {
            const originDistance = haversineKm(p.originLat, p.originLng, route.origin.lat, route.origin.lng);
            const destinationDistance = haversineKm(
                p.destinationLat,
                p.destinationLng,
                route.destination.lat,
                route.destination.lng
            );
            return { route, originDistance, destinationDistance, totalDistance: originDistance + destinationDistance };
        })
        // Exact haversine check (the database radius is deliberately inclusive)
        .filter((item) => item.originDistance <= p.radiusKm && item.destinationDistance <= p.radiusKm)
        .sort(
            (a, b) =>
                a.totalDistance - b.totalDistance ||
                b.route.confidenceScore - a.route.confidenceScore ||
                b.route.totalConfirmations - a.route.totalConfirmations
        )
        .map((item, index) => {
            const route = item.route;
            return {
                id: route._id,
                recommended: index === 0,
                match: {
                    originDistanceKm: Number(item.originDistance.toFixed(2)),
                    destinationDistanceKm: Number(item.destinationDistance.toFixed(2)),
                    totalDistanceKm: Number(item.totalDistance.toFixed(2)),
                },
                origin: route.origin,
                destination: route.destination,
                vehicleType: route.vehicleType,
                guidance: {
                    boarding: route.boardingPoint?.name ?? null,
                    transfer: route.transferPoint?.name ?? null,
                    dropOff: route.dropOffPoint?.name ?? null,
                },
                fare: { low: route.fareLow, high: route.fareHigh, average: route.averageFare },
                confidence: { score: route.confidenceScore, level: route.confidenceLevel },
                totalConfirmations: route.totalConfirmations,
                lastConfirmedAt: route.lastConfirmedAt,
                createdAt: route.createdAt,
                updatedAt: route.updatedAt,
            };
        });
};

/** Remembers the search for signed-in users ("revisit recent searches"). Fire-and-forget. */
const recordRecentSearch = (req: Request, p: SearchParams, results: Awaited<ReturnType<typeof findMatchingRoutes>>) => {
    if (!req.user) return;

    const top = results[0];
    const entry = {
        originName: queryString(req, "originName")?.slice(0, 120) ?? top?.origin.name,
        destinationName: queryString(req, "destinationName")?.slice(0, 120) ?? top?.destination.name,
        originLat: p.originLat,
        originLng: p.originLng,
        destinationLat: p.destinationLat,
        destinationLng: p.destinationLng,
        vehicleType: p.vehicleType,
        resultCount: results.length,
        searchedAt: new Date(),
    };

    User.updateOne(
        { _id: req.user._id },
        { $push: { recentSearches: { $each: [entry], $position: 0, $slice: MAX_RECENT_SEARCHES } } }
    ).catch((error) => logger.warn({ err: error }, "Failed to record recent search"));
};

export const searchRoutes = async (req: Request, res: Response) => {
    const params = parseSearchParams(req);

    const cacheKey = [
        "routes:search",
        roundCoord(params.originLat),
        roundCoord(params.originLng),
        roundCoord(params.destinationLat),
        roundCoord(params.destinationLng),
        params.radiusKm,
        params.vehicleType ?? "all",
    ].join(":");

    const routes = await cached(cacheKey, SEARCH_CACHE_SECONDS, () => findMatchingRoutes(params));

    recordRecentSearch(req, params, routes);

    if (routes.length === 0) {
        res.status(200).json({
            success: true,
            count: 0,
            routes: [],
            canCreateRoute: true,
            searchRadiusKm: params.radiusKm,
            message: "No route found near the selected locations.",
        });
        return;
    }

    res.status(200).json({
        success: true,
        count: routes.length,
        canCreateRoute: false,
        searchRadiusKm: params.radiusKm,
        routes,
    });
};

// ==========================================
// READ
// ==========================================

export const getRouteById = async (req: Request, res: Response) => {
    const route = await Route.findOne({ _id: objectIdParam(req, "id"), ...VISIBLE_ROUTE }).select("-__v -hidden").lean();
    if (!route) throw notFound("Route not found");

    res.status(200).json({ success: true, message: "Route found", route });
};

export const getAllRoutes = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 500, 1000);

    const { routes, total } = await cached(`routes:all:${page}:${limit}`, 30, async () => {
        const [routes, total] = await Promise.all([
            Route.find(VISIBLE_ROUTE).sort({ createdAt: -1 }).skip(skip).limit(limit).select("-__v -hidden").lean(),
            Route.countDocuments(VISIBLE_ROUTE),
        ]);
        return { routes, total };
    });

    res.status(200).json({ success: true, count: routes.length, total, page, limit, routes });
};

// ==========================================
// UPDATE / DELETE
// ==========================================

export const updateRoute = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const routeId = objectIdParam(req, "id");

    const route = await Route.findById(routeId)
        .select("createdBy origin destination vehicleType boardingPoint transferPoint dropOffPoint fareLow fareHigh averageFare")
        .lean();
    if (!route) throw notFound("Route not found");

    // Business users can only update their own routes
    if (user.role === "business" && String(route.createdBy) !== String(user._id)) {
        throw forbidden("You can only update routes you created");
    }

    const $set = routeUpdateFromBody(req.body as Record<string, unknown>);
    if (Object.keys($set).length === 0) throw badRequest("No route fields provided for update");
    checkFareRange($set, route);

    const updated = await Route.findByIdAndUpdate(routeId, { $set }, { returnDocument: "after", runValidators: true })
        .select("-__v")
        .lean();

    if (user.role === "admin" && updated) {
        await audit(req, {
            action: "route.edit",
            targetType: "route",
            targetId: routeId,
            targetLabel: routeLabel(updated),
            before: pick(route, Object.keys($set)),
            after: pick(updated, Object.keys($set)),
            reason: reasonFrom(req),
        });
    }

    res.status(200).json({ success: true, message: "Route updated successfully", route: updated });
};

/**
 * The editable route fields in a request body, as a `$set`. Only route content
 * is editable; counters and scores are always derived.
 */
export const routeUpdateFromBody = (body: Record<string, unknown>): Record<string, unknown> => {
    const $set: Record<string, unknown> = {};

    if (isPlainObject(body.origin)) $set.origin = toPlace(body.origin);
    if (isPlainObject(body.destination)) $set.destination = toPlace(body.destination);
    if (typeof body.vehicleType === "string") $set.vehicleType = body.vehicleType;
    if (isPlainObject(body.boardingPoint)) $set.boardingPoint = toStop(body.boardingPoint);
    if (isPlainObject(body.transferPoint)) $set.transferPoint = toStop(body.transferPoint);
    if (isPlainObject(body.dropOffPoint)) $set.dropOffPoint = toStop(body.dropOffPoint);
    for (const field of ["fareLow", "fareHigh", "averageFare"] as const) {
        if (body[field] !== undefined) $set[field] = Number(body[field]);
    }

    return $set;
};

export const checkFareRange = (
    $set: Record<string, unknown>,
    current: { fareLow: number; fareHigh: number }
): void => {
    const nextLow = ($set.fareLow as number | undefined) ?? current.fareLow;
    const nextHigh = ($set.fareHigh as number | undefined) ?? current.fareHigh;
    if (nextHigh < nextLow) throw badRequest("fareHigh cannot be lower than fareLow");
};

export const routeLabel = (route: { origin?: { name?: string } | null; destination?: { name?: string } | null; vehicleType?: string | null }) =>
    `${route.origin?.name ?? "?"} → ${route.destination?.name ?? "?"}${route.vehicleType ? ` (${route.vehicleType})` : ""}`;

/** Deletes a route with its confirmations and removes it from saved lists. Returns the deleted route. */
export const removeRoute = async (routeId: Types.ObjectId) => {
    const route = await Route.findByIdAndDelete(routeId).lean();
    if (!route) return null;

    await Promise.all([
        Confirmation.deleteMany({ routeId }),
        User.updateMany({ savedRoutes: routeId }, { $pull: { savedRoutes: routeId } }),
    ]);
    return route;
};

export const deleteRoute = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "id");

    const route = await removeRoute(routeId);
    if (!route) throw notFound("Route not found");

    await audit(req, {
        action: "route.delete",
        targetType: "route",
        targetId: routeId,
        targetLabel: routeLabel(route),
        before: pick(route, ROUTE_AUDIT_FIELDS),
        reason: reasonFrom(req),
    });

    res.status(200).json({ success: true, message: "Route and associated confirmations deleted successfully" });
};

export const ROUTE_AUDIT_FIELDS = [
    "origin",
    "destination",
    "vehicleType",
    "fareLow",
    "fareHigh",
    "averageFare",
    "confidenceLevel",
    "totalConfirmations",
    "hidden",
] as const;
