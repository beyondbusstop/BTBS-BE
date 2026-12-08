import axios, { AxiosError } from "axios";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { haversineKm } from "../../lib/geo";
import { cached } from "../../lib/cache";
import {
    LAGOS_BOUNDS,
    LAGOS_CENTER,
    type AutocompleteSuggestion,
    type Directions,
    type LatLng,
    type MapsProvider,
    type NearbyType,
    type Place,
    type PlaceDetails,
    type ReverseGeocodeResult,
} from "./types";

// OpenStreetMap provider, built on free open services:
//   Geoapify  — search, reverse geocoding and nearby places (when keyed)
//   Photon    — search-as-you-type and reverse geocoding (komoot, OSM data)
//   Nominatim — place lookup by OSM id (fallback only; strict 1 req/s policy)
//   Geoapify  — nearby hospitals, police stations and markets (when keyed)
//   Overpass  — the same, from the public server (fallback)
//   OSRM      — driving directions and travel time
// Everything is cached by the maps layer, so repeated lookups never reach them.

const http = axios.create({
    timeout: 10_000,
    headers: { "User-Agent": env.osm.userAgent, Accept: "application/json" },
});

const upstreamError = (service: string, error: unknown): AppError => {
    const status = (error as AxiosError).response?.status;
    logger.warn({ service, status, err: (error as Error).message }, "OpenStreetMap request failed");

    if (status === 429) return new AppError(503, "Location service is busy. Please try again in a moment.");
    return new AppError(502, "Location service is temporarily unavailable");
};

// ---------------------------------------------------------------------------
// Photon (GeoJSON features)
// ---------------------------------------------------------------------------

interface PhotonFeature {
    geometry: { coordinates: [number, number] };
    properties: {
        osm_type?: string;
        osm_id?: number;
        osm_key?: string;
        osm_value?: string;
        type?: string;
        name?: string;
        housenumber?: string;
        street?: string;
        locality?: string;
        district?: string;
        city?: string;
        county?: string;
        state?: string;
        country?: string;
    };
}

const osmPlaceId = (type: string | undefined, id: number | undefined): string | null =>
    type && id !== undefined ? `osm:${type.charAt(0).toUpperCase()}${id}` : null;

const unique = (parts: (string | undefined)[]): string[] =>
    parts.filter((part, index, all): part is string => Boolean(part) && all.indexOf(part) === index);

const describeFeature = (feature: PhotonFeature) => {
    const p = feature.properties;
    const street = p.street ? unique([p.housenumber, p.street]).join(" ") : undefined;
    const area = p.locality ?? p.district;
    const name = p.name ?? street ?? area ?? p.city ?? "Unnamed place";
    const address = unique([street, area, p.city ?? p.county, p.state]).filter((part) => part !== name).join(", ");

    return { name, address, area: area ?? p.city ?? p.county ?? null };
};

const photonDetails = (feature: PhotonFeature): PlaceDetails | null => {
    const placeId = osmPlaceId(feature.properties.osm_type, feature.properties.osm_id);
    const [lng, lat] = feature.geometry.coordinates;
    if (!placeId || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const { name, address } = describeFeature(feature);

    return {
        placeId,
        name,
        address,
        lat,
        lng,
        location: { latitude: lat, longitude: lng },
        types: unique([feature.properties.osm_value, feature.properties.type]),
    };
};

// Autocomplete only returns ids, so remember each suggestion's coordinates;
// the frontend asks for details right after the user picks one.
const rememberPlace = (details: PlaceDetails) =>
    cached(`maps:osm:place:${details.placeId}`, 24 * 60 * 60, async () => details);

/**
 * Starts every source at once and resolves with the first non-empty answer.
 * An empty answer only wins once every source has replied; if all fail, the
 * last error is thrown. Public OSM servers often refuse cloud hosts, so this
 * beats trying them one after another.
 */
const firstNonEmpty = <T>(sources: Promise<T[]>[]): Promise<T[]> =>
    new Promise((resolve, reject) => {
        let pending = sources.length;
        let empty: T[] | null = null;
        let lastError: unknown = new AppError(502, "Location service is temporarily unavailable");

        const settle = () => {
            if (--pending > 0) return;
            if (empty) resolve(empty);
            else reject(lastError);
        };

        for (const source of sources) {
            source.then(
                (items) => {
                    if (items.length > 0) resolve(items);
                    else empty = items;
                    settle();
                },
                (error) => {
                    lastError = error;
                    settle();
                }
            );
        }
    });

// ---------------------------------------------------------------------------
// Geoapify geocoding (needs GEOAPIFY_API_KEY): search, details, reverse
// ---------------------------------------------------------------------------

interface GeoapifyResult {
    place_id?: string;
    name?: string;
    lat?: number;
    lon?: number;
    street?: string;
    housenumber?: string;
    suburb?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    formatted?: string;
    address_line2?: string;
    result_type?: string;
    category?: string;
    datasource?: { raw?: { osm_type?: string; osm_id?: number } };
}

const geoapifyId = (r: GeoapifyResult) => {
    const raw = r.datasource?.raw;
    return (raw?.osm_type && raw.osm_id && osmPlaceId(raw.osm_type, raw.osm_id)) || (r.place_id ? `geoapify:${r.place_id}` : null);
};

const geoapifyDetails = (r: GeoapifyResult): PlaceDetails | null => {
    const placeId = geoapifyId(r);
    if (!placeId || typeof r.lat !== "number" || typeof r.lon !== "number") return null;
    const street = r.street ? unique([r.housenumber, r.street]).join(" ") : undefined;
    const name = r.name ?? street ?? r.suburb ?? r.city ?? "Unnamed place";
    const address = unique([street, r.suburb ?? r.district, r.city ?? r.county, r.state])
        .filter((part) => part !== name)
        .join(", ");
    return {
        placeId,
        name,
        address: address || r.address_line2 || "",
        lat: r.lat,
        lng: r.lon,
        location: { latitude: r.lat, longitude: r.lon },
        types: unique([r.result_type, r.category]),
    };
};

const geoapifyGet = async <T>(path: string, params: Record<string, string | number>): Promise<T> => {
    try {
        const { data } = await http.get<T>(`https://api.geoapify.com${path}`, {
            params: { ...params, apiKey: env.osm.geoapifyApiKey },
            // Geoapify can take ~20s; other sources race alongside it
            timeout: 25_000,
        });
        return data;
    } catch (error) {
        throw upstreamError("geoapify", error);
    }
};

const geoapifySearch = async (query: string, limit: number): Promise<PlaceDetails[]> => {
    const data = await geoapifyGet<{ results?: GeoapifyResult[] }>("/v1/geocode/autocomplete", {
        text: query,
        filter: `rect:${LAGOS_BOUNDS.minLng},${LAGOS_BOUNDS.minLat},${LAGOS_BOUNDS.maxLng},${LAGOS_BOUNDS.maxLat}`,
        bias: `proximity:${LAGOS_CENTER.lng},${LAGOS_CENTER.lat}`,
        limit,
        format: "json",
    });
    const places = (data.results ?? []).map(geoapifyDetails).filter((p): p is PlaceDetails => p !== null);
    await Promise.all(places.map(rememberPlace));
    return places;
};

const geoapifyPlaceDetails = async (placeId: string): Promise<PlaceDetails> => {
    const data = await geoapifyGet<{ features?: { properties: GeoapifyResult }[] }>("/v2/place-details", {
        id: placeId.replace(/^geoapify:/, ""),
    });
    const details = data.features?.[0] && geoapifyDetails(data.features[0].properties);
    if (!details) throw new AppError(404, "Place not found");
    return { ...details, placeId };
};

/** Search Lagos places: Geoapify (when keyed) and Photon race; first non-empty wins. */
const searchPlaces = (query: string, limit: number): Promise<PlaceDetails[]> =>
    firstNonEmpty([
        ...(env.osm.geoapifyApiKey ? [geoapifySearch(query, limit)] : []),
        photonSearch(query, limit),
    ]);

const photonSearch = async (query: string, limit: number): Promise<PlaceDetails[]> => {
    try {
        const { data } = await http.get<{ features: PhotonFeature[] }>(`${env.osm.photonUrl}/api/`, {
            params: {
                q: query,
                limit,
                lang: "en",
                lat: LAGOS_CENTER.lat,
                lon: LAGOS_CENTER.lng,
                bbox: `${LAGOS_BOUNDS.minLng},${LAGOS_BOUNDS.minLat},${LAGOS_BOUNDS.maxLng},${LAGOS_BOUNDS.maxLat}`,
            },
        });

        const places = (data.features ?? []).map(photonDetails).filter((p): p is PlaceDetails => p !== null);
        await Promise.all(places.map(rememberPlace));
        return places;
    } catch (error) {
        throw upstreamError("photon", error);
    }
};

// ---------------------------------------------------------------------------
// Nominatim lookup (rate limited to 1 request/second by policy)
// ---------------------------------------------------------------------------

let nominatimQueue: Promise<unknown> = Promise.resolve();

const nominatimThrottled = <T>(task: () => Promise<T>): Promise<T> => {
    const run = nominatimQueue.then(task);
    nominatimQueue = run.catch(() => undefined).then(() => new Promise((resolve) => setTimeout(resolve, 1100)));
    return run;
};

interface NominatimPlace {
    osm_type: string;
    osm_id: number;
    lat: string;
    lon: string;
    name?: string;
    display_name?: string;
    category?: string;
    type?: string;
}

const nominatimLookup = async (placeId: string): Promise<PlaceDetails> => {
    const osmId = placeId.replace(/^osm:/, "");
    if (!/^[NWR]\d+$/.test(osmId)) throw new AppError(404, "Place not found");

    const results = await nominatimThrottled(async () => {
        try {
            const { data } = await http.get<NominatimPlace[]>(`${env.osm.nominatimUrl}/lookup`, {
                params: { osm_ids: osmId, format: "jsonv2", "accept-language": "en" },
            });
            return data;
        } catch (error) {
            throw upstreamError("nominatim", error);
        }
    });

    const place = results[0];
    const lat = Number(place?.lat);
    const lng = Number(place?.lon);
    if (!place || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw new AppError(404, "Place not found");
    }

    const name = place.name || place.display_name?.split(",")[0] || "Unnamed place";

    return {
        placeId,
        name,
        address: place.display_name ?? "",
        lat,
        lng,
        location: { latitude: lat, longitude: lng },
        types: unique([place.type, place.category]),
    };
};

// ---------------------------------------------------------------------------
// Overpass (nearby essentials)
// ---------------------------------------------------------------------------

const OVERPASS_FILTERS: Record<NearbyType, string[]> = {
    hospital: ['["amenity"="hospital"]', '["amenity"="clinic"]'],
    police: ['["amenity"="police"]'],
    market: ['["amenity"="marketplace"]', '["shop"="supermarket"]'],
};

const DEFAULT_NAMES: Record<NearbyType, string> = {
    hospital: "Hospital",
    police: "Police station",
    market: "Market",
};

interface OverpassElement {
    type: "node" | "way" | "relation";
    id: number;
    lat?: number;
    lon?: number;
    center?: { lat: number; lon: number };
    tags?: Record<string, string>;
}

const overpassNearby = async (center: LatLng, type: NearbyType, radiusMetres: number): Promise<Place[]> => {
    const around = `(around:${Math.round(radiusMetres)},${center.lat},${center.lng})`;
    const query = `[out:json][timeout:15];(${OVERPASS_FILTERS[type]
        .map((filter) => `nwr${filter}${around};`)
        .join("")});out center 40;`;

    let elements: OverpassElement[];
    try {
        const { data } = await http.post<{ elements: OverpassElement[] }>(
            env.osm.overpassUrl,
            new URLSearchParams({ data: query }).toString(),
            { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 8_000 }
        );
        elements = data.elements ?? [];
    } catch (error) {
        throw upstreamError("overpass", error);
    }

    const places: Place[] = [];

    for (const element of elements) {
        const lat = element.lat ?? element.center?.lat;
        const lng = element.lon ?? element.center?.lon;
        if (lat === undefined || lng === undefined) continue;

        const tags = element.tags ?? {};
        const address = unique([
            tags["addr:housenumber"] && tags["addr:street"]
                ? `${tags["addr:housenumber"]} ${tags["addr:street"]}`
                : tags["addr:street"],
            tags["addr:suburb"],
            tags["addr:city"],
        ]).join(", ");

        places.push({
            placeId: `osm:${element.type.charAt(0).toUpperCase()}${element.id}`,
            name: tags.name ?? DEFAULT_NAMES[type],
            address,
            location: { latitude: lat, longitude: lng },
            types: unique([type, tags.amenity, tags.shop]),
            rating: null,
            userRatingsTotal: 0,
            openNow: null,
            distance: Number(haversineKm(center.lat, center.lng, lat, lng).toFixed(2)),
            distanceUnit: "km",
        });
    }

    // Nearest first
    return places.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 20);
};

// Fallback when Overpass is busy or down (public instances often are):
// Photon tag search restricted to a box around the user.
const PHOTON_TAGS: Record<NearbyType, string[]> = {
    hospital: ["amenity:hospital", "amenity:clinic"],
    police: ["amenity:police"],
    market: ["amenity:marketplace", "shop:supermarket"],
};

const photonNearby = async (center: LatLng, type: NearbyType, radiusMetres: number): Promise<Place[]> => {
    const dLat = radiusMetres / 111_320;
    const dLng = radiusMetres / (111_320 * Math.cos((center.lat * Math.PI) / 180));

    const params = new URLSearchParams({
        q: type,
        lat: String(center.lat),
        lon: String(center.lng),
        bbox: [center.lng - dLng, center.lat - dLat, center.lng + dLng, center.lat + dLat].join(","),
        limit: "30",
        lang: "en",
    });
    for (const tag of PHOTON_TAGS[type]) params.append("osm_tag", tag);

    let features: PhotonFeature[];
    try {
        const { data } = await http.get<{ features: PhotonFeature[] }>(`${env.osm.photonUrl}/api/?${params}`);
        features = data.features ?? [];
    } catch (error) {
        throw upstreamError("photon", error);
    }

    return features
        .map((feature): Place | null => {
            const placeId = osmPlaceId(feature.properties.osm_type, feature.properties.osm_id);
            const [lng, lat] = feature.geometry.coordinates;
            if (!placeId) return null;

            const distance = haversineKm(center.lat, center.lng, lat, lng);
            if (distance * 1000 > radiusMetres) return null;

            const { name, address } = describeFeature(feature);
            return {
                placeId,
                name: feature.properties.name ? name : DEFAULT_NAMES[type],
                address,
                location: { latitude: lat, longitude: lng },
                types: unique([type, feature.properties.osm_value]),
                rating: null,
                userRatingsTotal: 0,
                openNow: null,
                distance: Number(distance.toFixed(2)),
                distanceUnit: "km",
            };
        })
        .filter((place): place is Place => place !== null)
        .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))
        .slice(0, 20);
};

// ---------------------------------------------------------------------------
// Geoapify Places (nearby essentials, needs GEOAPIFY_API_KEY)
// ---------------------------------------------------------------------------

const GEOAPIFY_CATEGORIES: Record<NearbyType, string> = {
    hospital: "healthcare.hospital,healthcare.clinic_or_praxis",
    police: "service.police",
    market: "commercial.marketplace,commercial.supermarket",
};

interface GeoapifyFeature {
    geometry?: { coordinates?: [number, number] };
    properties: {
        place_id?: string;
        name?: string;
        lat?: number;
        lon?: number;
        address_line2?: string;
        formatted?: string;
        categories?: string[];
        datasource?: { raw?: { osm_type?: string; osm_id?: number } };
    };
}

const geoapifyNearby = async (center: LatLng, type: NearbyType, radiusMetres: number): Promise<Place[]> => {
    let features: GeoapifyFeature[];
    try {
        const { data } = await http.get<{ features?: GeoapifyFeature[] }>("https://api.geoapify.com/v2/places", {
            params: {
                categories: GEOAPIFY_CATEGORIES[type],
                filter: `circle:${center.lng},${center.lat},${Math.round(radiusMetres)}`,
                bias: `proximity:${center.lng},${center.lat}`,
                limit: 20,
                apiKey: env.osm.geoapifyApiKey,
            },
            // Geoapify regularly takes ~20s; the other sources race alongside it
            timeout: 25_000,
        });
        features = data.features ?? [];
    } catch (error) {
        throw upstreamError("geoapify", error);
    }

    const places: Place[] = [];
    for (const feature of features) {
        const p = feature.properties;
        const lat = p.lat ?? feature.geometry?.coordinates?.[1];
        const lng = p.lon ?? feature.geometry?.coordinates?.[0];
        if (lat === undefined || lng === undefined) continue;

        // Prefer the OSM id so ids match places found through Photon/Overpass
        const raw = p.datasource?.raw;
        const placeId =
            (raw?.osm_type && raw.osm_id && osmPlaceId(raw.osm_type, raw.osm_id)) ||
            (p.place_id ? `geoapify:${p.place_id}` : null);
        if (!placeId) continue;

        places.push({
            placeId,
            name: p.name ?? DEFAULT_NAMES[type],
            address: p.address_line2 ?? p.formatted ?? "",
            location: { latitude: lat, longitude: lng },
            types: unique([type, ...(p.categories ?? [])]),
            rating: null,
            userRatingsTotal: 0,
            openNow: null,
            distance: Number(haversineKm(center.lat, center.lng, lat, lng).toFixed(2)),
            distanceUnit: "km",
        });
    }

    return places.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 20);
};

/** Nearby essentials: every source at once, first that finds places wins. */
const nearbyWithFallback = (center: LatLng, type: NearbyType, radiusMetres: number): Promise<Place[]> =>
    firstNonEmpty([
        ...(env.osm.geoapifyApiKey ? [geoapifyNearby(center, type, radiusMetres)] : []),
        overpassNearby(center, type, radiusMetres),
        photonNearby(center, type, radiusMetres),
    ]);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export const osmProvider: MapsProvider = {
    name: "osm",

    async autocomplete(input): Promise<AutocompleteSuggestion[]> {
        const places = await searchPlaces(input, 8);
        return places.map((place) => ({ placeId: place.placeId, name: place.name, description: place.address }));
    },

    async searchText(query): Promise<Place[]> {
        const places = await searchPlaces(query, 10);
        return places.map((place) => ({
            placeId: place.placeId,
            name: place.name,
            address: place.address,
            location: place.location,
            types: place.types,
            rating: null,
            userRatingsTotal: 0,
            openNow: null,
        }));
    },

    placeDetails: (placeId) =>
        placeId.startsWith("geoapify:") ? geoapifyPlaceDetails(placeId) : nominatimLookup(placeId),

    nearby: nearbyWithFallback,

    async directions(origin, destination): Promise<Directions> {
        try {
            const coords = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`;
            const { data } = await http.get<{
                code: string;
                routes?: { geometry: string; distance: number; duration: number }[];
                waypoints?: { location: [number, number] }[];
            }>(`${env.osm.osrmUrl}/route/v1/driving/${coords}`, {
                params: { overview: "full", geometries: "polyline" },
            });

            const route = data.routes?.[0];
            if (data.code !== "Ok" || !route) {
                throw new AppError(404, "No route found between these points");
            }

            const toLocation = (point?: { location: [number, number] }) =>
                point ? { latitude: point.location[1], longitude: point.location[0] } : null;

            return {
                encodedPolyline: route.geometry ?? null,
                distanceMeters: Math.round(route.distance),
                duration: `${Math.round(route.duration)}s`,
                originLocation: toLocation(data.waypoints?.[0]),
                destinationLocation: toLocation(data.waypoints?.[data.waypoints.length - 1]),
            };
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw upstreamError("osrm", error);
        }
    },

    async reverseGeocode(point): Promise<ReverseGeocodeResult> {
        const viaPhoton = async (): Promise<ReverseGeocodeResult[]> => {
            let feature: PhotonFeature | undefined;
            try {
                const { data } = await http.get<{ features: PhotonFeature[] }>(`${env.osm.photonUrl}/reverse`, {
                    params: { lat: point.lat, lon: point.lng, lang: "en", limit: 1 },
                });
                feature = data.features?.[0];
            } catch (error) {
                throw upstreamError("photon", error);
            }
            if (!feature) return [];
            const { name, address, area } = describeFeature(feature);
            const formattedAddress = unique([name, address]).join(", ");
            return [
                {
                    placeId: osmPlaceId(feature.properties.osm_type, feature.properties.osm_id),
                    formattedAddress,
                    name: formattedAddress || "Current Location",
                    latitude: point.lat,
                    longitude: point.lng,
                    area,
                    addressComponents: [],
                    types: unique([feature.properties.osm_value, feature.properties.type]),
                },
            ];
        };

        const viaGeoapify = async (): Promise<ReverseGeocodeResult[]> => {
            const data = await geoapifyGet<{ results?: GeoapifyResult[] }>("/v1/geocode/reverse", {
                lat: point.lat,
                lon: point.lng,
                format: "json",
                limit: 1,
            });
            const r = data.results?.[0];
            const details = r && geoapifyDetails(r);
            if (!r || !details) return [];
            const formattedAddress = unique([details.name, details.address]).join(", ");
            return [
                {
                    placeId: details.placeId,
                    formattedAddress,
                    name: formattedAddress || "Current Location",
                    latitude: point.lat,
                    longitude: point.lng,
                    area: r.suburb ?? r.district ?? r.city ?? r.county ?? null,
                    addressComponents: [],
                    types: details.types,
                },
            ];
        };

        const [result] = await firstNonEmpty([...(env.osm.geoapifyApiKey ? [viaGeoapify()] : []), viaPhoton()]);
        if (!result) throw new AppError(404, "No address could be found for these coordinates");
        return result;
    },
};
