import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import type { Types } from "mongoose";
import { env } from "../config/env";
import { getRedis } from "../config/redis";
import { logger } from "../lib/logger";
import { verifyTokenSafely } from "../middleware/auth";
import { Trip } from "../models/trip.model";

// How often a sender's location is written to MongoDB. Every update is still
// broadcast to viewers in real time; only persistence is throttled, which keeps
// DB writes bounded no matter how often clients emit.
export const LOCATION_PERSIST_INTERVAL_MS = 5000;

// Updates faster than this from one socket are dropped (GPS jitter / buggy clients)
const MIN_BROADCAST_INTERVAL_MS = 500;

interface OwnedTrip {
    tripId: Types.ObjectId;
    lastPersistedAt: number;
    lastBroadcastAt: number;
}

interface SocketData {
    userId?: string;
    // shareToken -> pending ownership lookup (cached so a burst of pings costs one query)
    ownedTrips: Map<string, Promise<OwnedTrip | null>>;
}

type TripSocket = Socket & { data: SocketData };

let io: Server | null = null;

const room = (shareToken: string) => `trip:${shareToken}`;

/** Broadcast to everyone watching a trip, across all instances (via Redis). */
export const emitToTrip = (shareToken: string, event: string, payload?: unknown): void => {
    if (!io) return;
    if (payload === undefined) io.to(room(shareToken)).emit(event);
    else io.to(room(shareToken)).emit(event, payload);
};

const isValidShareToken = (value: unknown): value is string =>
    typeof value === "string" && /^[a-f0-9]{16,64}$/i.test(value);

const getOwnedActiveTrip = (socket: TripSocket, shareToken: string): Promise<OwnedTrip | null> => {
    if (!socket.data.userId) return Promise.resolve(null);

    let pending = socket.data.ownedTrips.get(shareToken);

    if (!pending) {
        pending = Trip.findOne({ shareToken, userId: socket.data.userId, status: "active" })
            .select("_id")
            .lean()
            .then((trip) => {
                if (!trip) {
                    socket.data.ownedTrips.delete(shareToken);
                    return null;
                }
                return { tripId: trip._id, lastPersistedAt: 0, lastBroadcastAt: 0 };
            })
            .catch((error: unknown) => {
                socket.data.ownedTrips.delete(shareToken);
                throw error;
            });

        socket.data.ownedTrips.set(shareToken, pending);
    }

    return pending;
};

const registerHandlers = (socket: TripSocket) => {
    socket.on("joinTrip", async (shareToken: unknown) => {
        try {
            if (!isValidShareToken(shareToken)) return;

            const trip = await Trip.findOne({ shareToken }).select("_id status currentLocation").lean();
            if (!trip) {
                socket.emit("tripError", { message: "Trip not found" });
                return;
            }

            await socket.join(room(shareToken));

            // Send the latest known location straight away (live trips only)
            if (trip.status === "active" && trip.currentLocation?.latitude !== undefined) {
                socket.emit("locationUpdated", {
                    tripId: trip._id,
                    latitude: trip.currentLocation.latitude,
                    longitude: trip.currentLocation.longitude,
                    updatedAt: trip.currentLocation.updatedAt,
                });
            }
        } catch (error) {
            logger.error({ err: error }, "joinTrip failed");
        }
    });

    socket.on("locationUpdate", async (data: unknown) => {
        try {
            const { shareToken, latitude, longitude } = (data ?? {}) as Record<string, unknown>;

            if (
                !isValidShareToken(shareToken) ||
                typeof latitude !== "number" ||
                typeof longitude !== "number" ||
                !Number.isFinite(latitude) ||
                !Number.isFinite(longitude) ||
                latitude < -90 ||
                latitude > 90 ||
                longitude < -180 ||
                longitude > 180
            ) {
                return;
            }

            // Only the trip owner may broadcast its location
            const owned = await getOwnedActiveTrip(socket, shareToken);
            if (!owned) {
                socket.emit("tripError", { message: "Not authorised to share location for this trip" });
                return;
            }

            const now = Date.now();
            if (now - owned.lastBroadcastAt < MIN_BROADCAST_INTERVAL_MS) return;
            owned.lastBroadcastAt = now;

            const updatedAt = new Date(now);

            // Broadcast first so viewers always get pings in the order they were sent
            socket.to(room(shareToken)).emit("locationUpdated", {
                tripId: owned.tripId,
                latitude,
                longitude,
                updatedAt,
            });

            if (now - owned.lastPersistedAt >= LOCATION_PERSIST_INTERVAL_MS) {
                // Claim the slot before awaiting so concurrent pings don't all write
                owned.lastPersistedAt = now;

                const result = await Trip.updateOne(
                    { _id: owned.tripId, status: "active" },
                    { $set: { currentLocation: { latitude, longitude, updatedAt } } }
                );

                // Trip was ended elsewhere: stop accepting updates for it
                if (result.matchedCount === 0) socket.data.ownedTrips.delete(shareToken);
            }
        } catch (error) {
            logger.error({ err: error }, "locationUpdate failed");
        }
    });

    socket.on("stopLocationSharing", async (shareToken: unknown) => {
        try {
            if (!isValidShareToken(shareToken) || !socket.data.userId) return;

            // Ownership check (trip may already be completed, so don't require "active")
            const owns = await Trip.exists({ shareToken, userId: socket.data.userId });
            if (!owns) return;

            socket.data.ownedTrips.delete(shareToken);
            socket.to(room(shareToken)).emit("locationSharingStopped");
        } catch (error) {
            logger.error({ err: error }, "stopLocationSharing failed");
        }
    });
};

export const initSockets = (server: HttpServer): Server => {
    io = new Server(server, {
        cors: { origin: env.corsOrigins, methods: ["GET", "POST"], credentials: true },
        // Location payloads are tiny; reject anything large
        maxHttpBufferSize: 16 * 1024,
        pingInterval: 25_000,
        pingTimeout: 20_000,
    });

    // With Redis, rooms span every instance: a viewer connected to instance B
    // receives pings sent by a commuter connected to instance A.
    const redis = getRedis();
    if (redis) {
        io.adapter(createAdapter(redis.duplicate(), redis.duplicate()));
        logger.info("Socket.IO using Redis adapter");
    }

    // Verify the JWT once per connection (no DB lookup) so per-event handlers
    // stay cheap. Public trip viewers connect without a token and are view-only.
    io.use((socket, next) => {
        const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
        const data = socket.data as SocketData;
        data.userId = verifyTokenSafely(typeof token === "string" ? token : undefined) ?? undefined;
        data.ownedTrips = new Map();
        next();
    });

    io.on("connection", (socket) => registerHandlers(socket as TripSocket));

    return io;
};

export const closeSockets = async (): Promise<void> => {
    if (io) {
        await io.close();
        io = null;
    }
};
