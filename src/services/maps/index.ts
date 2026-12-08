import { env } from "../../config/env";
import { cached, roundCoord } from "../../lib/cache";
import { googleProvider } from "./google";
import { osmProvider } from "./osm";
import type { AutocompleteSuggestion, LatLng, MapsProvider, NearbyType, Place } from "./types";
import { isLocalPlaceId, localPlaceDetails, searchLocalPlaces, toPlace, toSuggestion } from "./localPlaces";
import { AppError } from "../../lib/errors";

export * from "./types";

const provider: MapsProvider = env.mapsProvider === "google" ? googleProvider : osmProvider;

// Every maps call goes through the cache. Map data changes slowly, so caching
// is the single biggest saving at scale: thousands of commuters searching
// "Oshodi" or loading the same corridor cost one upstream request.
const TTL = {
    autocomplete: 10 * 60,
    search: 30 * 60,
    details: 24 * 60 * 60,
    nearby: 6 * 60 * 60,
    directions: 60 * 60,
    reverse: 24 * 60 * 60,
};

/** Resolves with `fallback` if `promise` takes longer than `ms` (the promise keeps running). */
const withTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });

const key = (...parts: (string | number)[]) => `maps:${provider.name}:${parts.join(":")}`;
const normalise = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const point = (p: LatLng, decimals = 3) => `${roundCoord(p.lat, decimals)},${roundCoord(p.lng, decimals)}`;

export const maps = {
    providerName: provider.name,

    /** BTBS route stops and Lagos hubs first, then the map provider. */
    autocomplete: async (input: string): Promise<AutocompleteSuggestion[]> => {
        const local = (await searchLocalPlaces(input, 4)).map(toSuggestion);
        const remoteLoad = cached(key("ac", normalise(input)), TTL.autocomplete, () => provider.autocomplete(input.trim()));
        // With local matches in hand, don't keep a commuter waiting on a slow
        // map service: answer now and let the lookup finish into the cache.
        const remote = await (local.length > 0 ? withTimeout(remoteLoad, 1200, []) : remoteLoad).catch((error) => {
            if (local.length > 0) return [] as AutocompleteSuggestion[];
            throw error;
        });
        const localNames = new Set(local.map((s) => s.name.toLowerCase()));
        return [...local, ...remote.filter((s) => !localNames.has(s.name.toLowerCase()))].slice(0, 8);
    },

    searchText: async (query: string): Promise<Place[]> => {
        const local = (await searchLocalPlaces(query, 3)).map(toPlace);
        const remote = await cached(key("search", normalise(query)), TTL.search, () => provider.searchText(query.trim())).catch(
            (error) => {
                if (local.length > 0) return [] as Place[];
                throw error;
            }
        );
        return [...local, ...remote].slice(0, 10);
    },

    // Same key the OSM provider uses to remember autocomplete results
    placeDetails: (placeId: string) => {
        if (isLocalPlaceId(placeId)) {
            const details = localPlaceDetails(placeId);
            if (!details) throw new AppError(404, "Place not found");
            return Promise.resolve(details);
        }
        return cached(key("place", placeId), TTL.details, () => provider.placeDetails(placeId));
    },

    nearby: (center: LatLng, type: NearbyType, radiusMetres: number) =>
        cached(key("nearby", type, point(center), Math.round(radiusMetres)), TTL.nearby, () =>
            provider.nearby(center, type, radiusMetres)
        ),

    directions: (origin: LatLng, destination: LatLng) =>
        cached(key("dir", point(origin, 4), point(destination, 4)), TTL.directions, () =>
            provider.directions(origin, destination)
        ),

    reverseGeocode: (p: LatLng) =>
        cached(key("rev", point(p, 4)), TTL.reverse, () => provider.reverseGeocode(p)),
};

/** "1520s" -> 25 (minutes), or null. */
export const durationMinutes = (duration: string | null | undefined): number | null => {
    const seconds = duration ? Number.parseFloat(duration) : Number.NaN;
    return Number.isFinite(seconds) ? Math.max(1, Math.round(seconds / 60)) : null;
};
