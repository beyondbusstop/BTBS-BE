import type { Request, Response } from "express";
import { badRequest } from "../lib/errors";
import { param, queryNumber, queryString } from "../lib/request";
import { isValidLatLng } from "../lib/geo";
import { maps, NEARBY_TYPES, type NearbyType } from "../services/maps";

const DEFAULT_NEARBY_RADIUS_M = 5000;
const MAX_NEARBY_RADIUS_M = 50_000;

const searchText = (req: Request, name: string): string => {
    const value = queryString(req, name)?.trim();
    if (!value || value.length < 2) throw badRequest("Search query must be at least 2 characters");
    if (value.length > 120) throw badRequest("Search query is too long");
    return value;
};

const coordinates = (req: Request, latName: string, lngName: string) => {
    const lat = queryNumber(req, latName);
    const lng = queryNumber(req, lngName);
    if (lat === undefined || lng === undefined || !isValidLatLng(lat, lng)) {
        throw badRequest("Valid latitude and longitude are required");
    }
    return { lat, lng };
};

// ==========================================
// /api/places
// ==========================================

/** GET /api/places/autocomplete?input= — suggestions as the user types (no coordinates) */
export const autocomplete = async (req: Request, res: Response) => {
    const places = await maps.autocomplete(searchText(req, "input"));
    res.status(200).json({ success: true, count: places.length, places });
};

/** GET /api/places/details/:placeId — coordinates for a chosen suggestion */
export const placeDetails = async (req: Request, res: Response) => {
    const place = await maps.placeDetails(param(req, "placeId"));
    res.status(200).json({ success: true, place });
};

/** GET /api/places/reverse-geocode?lat=&lng= — "where am I" */
export const reverseGeocode = async (req: Request, res: Response) => {
    const location = await maps.reverseGeocode(coordinates(req, "lat", "lng"));
    res.status(200).json({ success: true, location });
};

// ==========================================
// /api/locations
// ==========================================

/** GET /api/locations/search?q= — text search that returns coordinates */
export const searchLocations = async (req: Request, res: Response) => {
    const places = await maps.searchText(searchText(req, "q"));
    res.status(200).json({ success: true, count: places.length, places });
};

/** GET /api/locations/nearby?lat=&lng=&type=hospital|police|market — the safety layer */
export const searchNearby = async (req: Request, res: Response) => {
    const center = coordinates(req, "lat", "lng");

    const type = queryString(req, "type")?.trim().toLowerCase();
    if (!type || !(NEARBY_TYPES as readonly string[]).includes(type)) {
        throw badRequest(`Invalid place type. Use ${NEARBY_TYPES.join(", ")}.`);
    }

    const radius = queryNumber(req, "radius") ?? DEFAULT_NEARBY_RADIUS_M;
    if (!Number.isFinite(radius) || radius < 1 || radius > MAX_NEARBY_RADIUS_M) {
        throw badRequest(`Radius must be between 1 and ${MAX_NEARBY_RADIUS_M} metres`);
    }

    const places = await maps.nearby(center, type as NearbyType, radius);

    res.status(200).json({
        success: true,
        type,
        count: places.length,
        places: places.map((place) => ({ ...place, category: type })),
    });
};
