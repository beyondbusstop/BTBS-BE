// Provider-neutral shapes returned by the maps layer. Both the OpenStreetMap
// and Google providers produce exactly these, so the API responses (and the
// frontend) don't change when the provider is switched.

export type NearbyType = "hospital" | "police" | "market";
export const NEARBY_TYPES: readonly NearbyType[] = ["hospital", "police", "market"];

export interface LatLng {
    lat: number;
    lng: number;
}

export interface AutocompleteSuggestion {
    placeId: string;
    name: string;
    description: string;
}

export interface Place {
    placeId: string;
    name: string;
    address: string;
    location: { latitude: number; longitude: number };
    types: string[];
    rating: number | null;
    userRatingsTotal: number;
    openNow: boolean | null;
    distance?: number;
    distanceUnit?: "km";
}

export interface PlaceDetails {
    placeId: string;
    name: string;
    address: string;
    lat: number;
    lng: number;
    location: { latitude: number; longitude: number };
    types: string[];
}

export interface Directions {
    /** Encoded polyline (precision 5, same format for both providers) */
    encodedPolyline: string | null;
    distanceMeters: number | null;
    /** Duration in seconds with an "s" suffix, e.g. "1520s" */
    duration: string | null;
    originLocation: { latitude: number; longitude: number } | null;
    destinationLocation: { latitude: number; longitude: number } | null;
}

export interface ReverseGeocodeResult {
    placeId: string | null;
    formattedAddress: string | null;
    name: string;
    latitude: number;
    longitude: number;
    /** Neighbourhood / area, used for advertiser "commuter reach" analytics */
    area: string | null;
    addressComponents: unknown[];
    types: string[];
}

export interface MapsProvider {
    readonly name: "osm" | "google";
    autocomplete(input: string): Promise<AutocompleteSuggestion[]>;
    searchText(query: string): Promise<Place[]>;
    placeDetails(placeId: string): Promise<PlaceDetails>;
    nearby(center: LatLng, type: NearbyType, radiusMetres: number): Promise<Place[]>;
    directions(origin: LatLng, destination: LatLng): Promise<Directions>;
    reverseGeocode(point: LatLng): Promise<ReverseGeocodeResult>;
}

// Lagos bounding box, used to keep searches local
export const LAGOS_BOUNDS = { minLat: 6.35, minLng: 2.7, maxLat: 6.75, maxLng: 4.35 };
export const LAGOS_CENTER: LatLng = { lat: 6.5244, lng: 3.3792 };
