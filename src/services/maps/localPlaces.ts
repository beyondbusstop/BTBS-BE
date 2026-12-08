import { Route, VISIBLE_ROUTE } from "../../models/route.model";
import { cached } from "../../lib/cache";
import type { AutocompleteSuggestion, Place, PlaceDetails } from "./types";

// Lagos commuters search by bus-stop shorthand ("CMS", "Obalende", "Mile 2")
// that general map search often gets wrong. Search therefore checks, in order:
//   1. stops that BTBS already has routes for (so results lead to fares)
//   2. a curated list of major Lagos transit hubs
//   3. the map provider (OpenStreetMap or Google)

interface LocalPlace {
    name: string;
    area: string;
    lat: number;
    lng: number;
    aliases?: string[];
}

const LAGOS_HUBS: LocalPlace[] = [
    { name: "CMS", area: "Marina, Lagos Island", lat: 6.4531, lng: 3.3958, aliases: ["cms bus stop", "church missionary society"] },
    { name: "Marina", area: "Lagos Island", lat: 6.4519, lng: 3.3905 },
    { name: "Obalende", area: "Lagos Island", lat: 6.4501, lng: 3.4182 },
    { name: "Lagos Island", area: "Lagos", lat: 6.4549, lng: 3.4246, aliases: ["idumota", "eko"] },
    { name: "Oshodi", area: "Oshodi-Isolo", lat: 6.5538, lng: 3.3552 },
    { name: "Oshodi Interchange", area: "Oshodi", lat: 6.5552, lng: 3.3584 },
    { name: "Ikeja Along", area: "Ikeja", lat: 6.6018, lng: 3.3515, aliases: ["ikeja"] },
    { name: "Computer Village", area: "Ikeja", lat: 6.5985, lng: 3.3421, aliases: ["otigba"] },
    { name: "Ojota", area: "Kosofe", lat: 6.5822, lng: 3.3855 },
    { name: "Maryland", area: "Ikeja", lat: 6.5746, lng: 3.3664 },
    { name: "Berger", area: "Ojodu", lat: 6.6436, lng: 3.3639 },
    { name: "Yaba", area: "Lagos Mainland", lat: 6.5095, lng: 3.3711 },
    { name: "Ojuelegba", area: "Surulere", lat: 6.5147, lng: 3.3614 },
    { name: "Surulere", area: "Lagos", lat: 6.4969, lng: 3.3582 },
    { name: "Costain", area: "Lagos Mainland", lat: 6.4812, lng: 3.371 },
    { name: "Mushin", area: "Lagos", lat: 6.5303, lng: 3.3541 },
    { name: "Egbeda", area: "Alimosho", lat: 6.5954, lng: 3.2842 },
    { name: "Agege", area: "Lagos", lat: 6.618, lng: 3.3209 },
    { name: "Ikorodu", area: "Lagos", lat: 6.6194, lng: 3.5105 },
    { name: "Mile 2", area: "Amuwo-Odofin", lat: 6.4636, lng: 3.3155, aliases: ["mile2", "mile two"] },
    { name: "Festac", area: "Amuwo-Odofin", lat: 6.4715, lng: 3.2831 },
    { name: "Victoria Island", area: "Eti-Osa", lat: 6.4281, lng: 3.4219, aliases: ["vi", "v.i"] },
    { name: "Ikoyi", area: "Eti-Osa", lat: 6.4549, lng: 3.4346 },
    { name: "Lekki Phase 1", area: "Eti-Osa", lat: 6.4474, lng: 3.4731 },
    { name: "Lekki", area: "Eti-Osa", lat: 6.4698, lng: 3.5852 },
    { name: "Ajah", area: "Eti-Osa", lat: 6.4674, lng: 3.5658 },
];

// placeIds for local places carry their own coordinates, so details need no lookup
const encode = (p: { name: string; area: string; lat: number; lng: number }) =>
    "btbs:" + Buffer.from(JSON.stringify([p.name, p.area, p.lat, p.lng])).toString("base64url");

export const isLocalPlaceId = (placeId: string) => placeId.startsWith("btbs:");

export const localPlaceDetails = (placeId: string): PlaceDetails | null => {
    try {
        const [name, area, lat, lng] = JSON.parse(Buffer.from(placeId.slice(5), "base64url").toString("utf8"));
        if (typeof name !== "string" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return { placeId, name, address: area ?? "", lat, lng, location: { latitude: lat, longitude: lng }, types: ["transit_stop"] };
    } catch {
        return null;
    }
};

const normalise = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Distinct route stops (origins and destinations), refreshed every 5 minutes. */
const routeStops = (): Promise<LocalPlace[]> =>
    cached("maps:local:route-stops", 5 * 60, async () => {
        const rows = await Route.aggregate<{ _id: string; lat: number; lng: number }>([
            { $match: VISIBLE_ROUTE },
            {
                $project: {
                    stops: [
                        { name: "$origin.name", lat: "$origin.lat", lng: "$origin.lng" },
                        { name: "$destination.name", lat: "$destination.lat", lng: "$destination.lng" },
                    ],
                },
            },
            { $unwind: "$stops" },
            { $group: { _id: { $toLower: "$stops.name" }, name: { $first: "$stops.name" }, lat: { $avg: "$stops.lat" }, lng: { $avg: "$stops.lng" } } },
            { $limit: 5000 },
        ]);
        return rows.map((r) => ({ name: (r as unknown as { name: string }).name, area: "Has BTBS routes", lat: r.lat, lng: r.lng }));
    });

const score = (place: LocalPlace, q: string): number => {
    const names = [place.name, ...(place.aliases ?? [])].map(normalise);
    if (names.some((n) => n === q)) return 3;
    if (names.some((n) => n.startsWith(q))) return 2;
    if (names.some((n) => n.split(" ").some((word) => word.startsWith(q)))) return 1;
    return 0;
};

/** Local matches for a search term, best first, de-duplicated by name. */
export const searchLocalPlaces = async (input: string, limit = 5): Promise<Array<LocalPlace & { placeId: string }>> => {
    const q = normalise(input);
    if (q.length < 2) return [];

    const stops = await routeStops().catch(() => []);
    // Route stops rank above hubs with the same score: they lead to fares
    const candidates = [
        ...stops.map((p) => ({ p, bonus: 0.5 })),
        ...LAGOS_HUBS.map((p) => ({ p, bonus: 0 })),
    ];

    const seen = new Set<string>();
    return candidates
        .map(({ p, bonus }) => ({ p, s: score(p, q) + (score(p, q) > 0 ? bonus : 0) }))
        .filter((c) => c.s > 0)
        .sort((a, b) => b.s - a.s)
        .filter(({ p }) => {
            const key = normalise(p.name);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(0, limit)
        .map(({ p }) => ({ ...p, placeId: encode(p) }));
};

export const toSuggestion = (p: LocalPlace & { placeId: string }): AutocompleteSuggestion => ({
    placeId: p.placeId,
    name: p.name,
    description: p.area,
});

export const toPlace = (p: LocalPlace & { placeId: string }): Place => ({
    placeId: p.placeId,
    name: p.name,
    address: p.area,
    location: { latitude: p.lat, longitude: p.lng },
    types: ["transit_stop"],
    rating: null,
    userRatingsTotal: 0,
    openNow: null,
});
