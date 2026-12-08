import axios, { AxiosError } from "axios";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { haversineKm } from "../../lib/geo";
import type {
    AutocompleteSuggestion,
    Directions,
    MapsProvider,
    NearbyType,
    Place,
    PlaceDetails,
    ReverseGeocodeResult,
} from "./types";

// Google Maps Platform provider (Places API (New), Routes API, Geocoding v4).
// Enable with MAPS_PROVIDER=google and GOOGLE_MAPS_API_KEY.

const PLACES_URL = "https://places.googleapis.com/v1";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const GEOCODE_URL = "https://geocode.googleapis.com/v4/geocode/location";

const LAGOS_BIAS = {
    rectangle: {
        low: { latitude: 6.35, longitude: 3.2 },
        high: { latitude: 6.75, longitude: 3.7 },
    },
};

const PLACE_FIELD_MASK = [
    "places.id",
    "places.displayName",
    "places.formattedAddress",
    "places.location",
    "places.types",
    "places.rating",
    "places.userRatingCount",
    "places.currentOpeningHours",
].join(",");

const NEARBY_GOOGLE_TYPES: Record<NearbyType, string[]> = {
    hospital: ["hospital"],
    police: ["police"],
    market: ["market", "supermarket", "grocery_store"],
};

const http = axios.create({ timeout: 10_000 });

const apiKey = (): string => {
    if (!env.googleMapsApiKey) {
        throw new AppError(503, "Google Maps is not configured");
    }
    return env.googleMapsApiKey;
};

const googleError = (service: string, error: unknown): AppError => {
    if (error instanceof AppError) return error;

    const status = (error as AxiosError).response?.status;
    logger.warn({ service, status, body: (error as AxiosError).response?.data }, "Google Maps request failed");

    if (status === 400) return new AppError(400, `Google ${service} rejected the request parameters`);
    if (status === 401 || status === 403) return new AppError(503, `Google ${service} API key is invalid or not authorized`);
    if (status === 404) return new AppError(404, "Place not found");
    return new AppError(502, `Unable to reach Google ${service}`);
};

interface GooglePlace {
    id: string;
    displayName?: { text?: string };
    formattedAddress?: string;
    location?: { latitude?: number; longitude?: number };
    types?: string[];
    rating?: number;
    userRatingCount?: number;
    currentOpeningHours?: { openNow?: boolean };
}

const formatPlace = (place: GooglePlace, origin?: { lat: number; lng: number }): Place | null => {
    const latitude = place.location?.latitude;
    const longitude = place.location?.longitude;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

    const formatted: Place = {
        placeId: place.id,
        name: place.displayName?.text ?? "",
        address: place.formattedAddress ?? "",
        location: { latitude: latitude!, longitude: longitude! },
        types: place.types ?? [],
        rating: place.rating ?? null,
        userRatingsTotal: place.userRatingCount ?? 0,
        openNow: place.currentOpeningHours?.openNow ?? null,
    };

    if (origin) {
        formatted.distance = Number(haversineKm(origin.lat, origin.lng, latitude!, longitude!).toFixed(2));
        formatted.distanceUnit = "km";
    }

    return formatted;
};

const placesPost = async (path: string, body: unknown): Promise<GooglePlace[]> => {
    try {
        const { data } = await http.post<{ places?: GooglePlace[] }>(`${PLACES_URL}${path}`, body, {
            headers: { "X-Goog-Api-Key": apiKey(), "X-Goog-FieldMask": PLACE_FIELD_MASK },
        });
        return data.places ?? [];
    } catch (error) {
        throw googleError("Places", error);
    }
};

export const googleProvider: MapsProvider = {
    name: "google",

    async autocomplete(input): Promise<AutocompleteSuggestion[]> {
        try {
            const { data } = await http.post<{
                suggestions?: {
                    placePrediction?: {
                        placeId: string;
                        text?: { text?: string };
                        structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } };
                    };
                }[];
            }>(
                `${PLACES_URL}/places:autocomplete`,
                { input, languageCode: "en", includedRegionCodes: ["ng"], locationBias: LAGOS_BIAS },
                { headers: { "X-Goog-Api-Key": apiKey() } }
            );

            return (data.suggestions ?? []).flatMap((suggestion) => {
                const prediction = suggestion.placePrediction;
                if (!prediction) return [];
                return [
                    {
                        placeId: prediction.placeId,
                        name: prediction.structuredFormat?.mainText?.text ?? prediction.text?.text ?? "",
                        description: prediction.structuredFormat?.secondaryText?.text ?? prediction.text?.text ?? "",
                    },
                ];
            });
        } catch (error) {
            throw googleError("Places", error);
        }
    },

    async searchText(query): Promise<Place[]> {
        const places = await placesPost("/places:searchText", {
            textQuery: `${query}, Lagos, Nigeria`,
            languageCode: "en",
            regionCode: "NG",
            pageSize: 10,
            locationBias: LAGOS_BIAS,
        });
        return places.map((place) => formatPlace(place)).filter((place): place is Place => place !== null);
    },

    async placeDetails(placeId): Promise<PlaceDetails> {
        try {
            const { data: place } = await http.get<GooglePlace>(`${PLACES_URL}/places/${encodeURIComponent(placeId)}`, {
                headers: {
                    "X-Goog-Api-Key": apiKey(),
                    "X-Goog-FieldMask": "id,displayName,formattedAddress,location,types",
                },
            });

            const lat = place.location?.latitude;
            const lng = place.location?.longitude;
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                throw new AppError(404, "Selected place does not have valid coordinates");
            }

            return {
                placeId: place.id,
                name: place.displayName?.text ?? "",
                address: place.formattedAddress ?? "",
                lat: lat!,
                lng: lng!,
                location: { latitude: lat!, longitude: lng! },
                types: place.types ?? [],
            };
        } catch (error) {
            throw googleError("Places", error);
        }
    },

    async nearby(center, type, radiusMetres): Promise<Place[]> {
        const places = await placesPost("/places:searchNearby", {
            includedTypes: NEARBY_GOOGLE_TYPES[type],
            maxResultCount: 20,
            locationRestriction: {
                circle: { center: { latitude: center.lat, longitude: center.lng }, radius: radiusMetres },
            },
            languageCode: "en",
        });

        return places
            .map((place) => formatPlace(place, center))
            .filter((place): place is Place => place !== null)
            .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
    },

    async directions(origin, destination): Promise<Directions> {
        try {
            const toWaypoint = (point: { lat: number; lng: number }) => ({
                location: { latLng: { latitude: point.lat, longitude: point.lng } },
            });

            const { data } = await http.post<{
                routes?: {
                    polyline?: { encodedPolyline?: string };
                    distanceMeters?: number;
                    duration?: string;
                    legs?: {
                        startLocation?: { latLng?: { latitude: number; longitude: number } };
                        endLocation?: { latLng?: { latitude: number; longitude: number } };
                    }[];
                }[];
            }>(
                ROUTES_URL,
                {
                    origin: toWaypoint(origin),
                    destination: toWaypoint(destination),
                    travelMode: "DRIVE",
                    polylineQuality: "HIGH_QUALITY",
                    languageCode: "en",
                    regionCode: "NG",
                },
                {
                    headers: {
                        "X-Goog-Api-Key": apiKey(),
                        "X-Goog-FieldMask": [
                            "routes.polyline.encodedPolyline",
                            "routes.legs.startLocation",
                            "routes.legs.endLocation",
                            "routes.distanceMeters",
                            "routes.duration",
                        ].join(","),
                    },
                }
            );

            const route = data.routes?.[0];
            if (!route) throw new AppError(404, "No route found between these points");

            const start = route.legs?.[0]?.startLocation?.latLng;
            const end = route.legs?.[route.legs.length - 1]?.endLocation?.latLng;

            return {
                encodedPolyline: route.polyline?.encodedPolyline ?? null,
                distanceMeters: route.distanceMeters ?? null,
                duration: route.duration ?? null,
                originLocation: start ? { latitude: start.latitude, longitude: start.longitude } : null,
                destinationLocation: end ? { latitude: end.latitude, longitude: end.longitude } : null,
            };
        } catch (error) {
            throw googleError("Routes", error);
        }
    },

    async reverseGeocode(point): Promise<ReverseGeocodeResult> {
        try {
            const { data } = await http.get<{
                results?: {
                    placeId?: string;
                    formattedAddress?: string;
                    location?: { latitude?: number; longitude?: number };
                    addressComponents?: { longText?: string; types?: string[] }[];
                    types?: string[];
                }[];
            }>(`${GEOCODE_URL}/${point.lat},${point.lng}`, {
                params: { key: apiKey(), languageCode: "en" },
            });

            const result = data.results?.[0];
            if (!result) throw new AppError(404, "No address could be found for these coordinates");

            const components = result.addressComponents ?? [];
            const find = (type: string) => components.find((c) => c.types?.includes(type))?.longText;
            const area =
                find("neighborhood") ?? find("sublocality") ?? find("sublocality_level_1") ?? find("locality") ?? null;

            return {
                placeId: result.placeId ?? null,
                formattedAddress: result.formattedAddress ?? null,
                name: result.formattedAddress ?? "Current Location",
                latitude: result.location?.latitude ?? point.lat,
                longitude: result.location?.longitude ?? point.lng,
                area,
                addressComponents: components,
                types: result.types ?? [],
            };
        } catch (error) {
            throw googleError("Geocoding", error);
        }
    },
};
