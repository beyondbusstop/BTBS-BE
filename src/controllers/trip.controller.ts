import type { Request, Response } from "express";
import { Trip, FINISHED_TRIP_RETENTION_DAYS, type TripDocument } from "../models/trip.model";
import { Route, VISIBLE_ROUTE } from "../models/route.model";
import { User } from "../models/user.model";
import { badRequest, notFound } from "../lib/errors";
import { currentUser, objectIdParam, param } from "../lib/request";
import { addDays, formatLagosTime } from "../lib/time";
import { queueEmail } from "../lib/email";
import { logger } from "../lib/logger";
import { env } from "../config/env";
import { tripShareEmail } from "../emails/templates";
import { maps, durationMinutes } from "../services/maps";
import { emitToTrip, LOCATION_PERSIST_INTERVAL_MS } from "../sockets/trips";
import { notifyLater } from "../services/notification.service";
import type { Types } from "mongoose";

const PUBLIC_TRIP_FIELDS =
    "origin destination vehicleType boardingPoint transferPoint dropOffPoint fareLow fareHigh confidenceScore confidenceLevel status startedAt endedAt currentLocation";

export const confirmFarePrompt = (routeId: unknown, destinationName?: string | null) => ({
    type: "confirm_fare" as const,
    title: "How much did you pay?",
    body: `Confirm your fare${destinationName ? ` to ${destinationName}` : ""} in one tap. It keeps prices fair for everyone.`,
    url: `/routes/${String(routeId)}?confirm=1`,
});

const findOwnTrip = async (req: Request): Promise<TripDocument> => {
    const user = currentUser(req);
    const trip = await Trip.findOne({ _id: objectIdParam(req, "tripId"), userId: user._id });
    if (!trip) throw notFound("Trip not found");
    return trip;
};

// ==========================================
// CREATE / READ
// ==========================================

export const createTrip = async (req: Request, res: Response) => {
    const user = currentUser(req);

    const route = await Route.findOne({ _id: String(req.body.routeId), ...VISIBLE_ROUTE }).lean();
    if (!route) throw notFound("Route not found");

    const trip = await Trip.create({
        userId: user._id,
        routeId: route._id,
        origin: { placeId: route.origin.placeId, name: route.origin.name },
        destination: { placeId: route.destination.placeId, name: route.destination.name },
        vehicleType: route.vehicleType,
        boardingPoint: { placeId: route.boardingPoint?.placeId, name: route.boardingPoint?.name },
        transferPoint: route.transferPoint?.name
            ? { placeId: route.transferPoint.placeId, name: route.transferPoint.name }
            : undefined,
        dropOffPoint: { placeId: route.dropOffPoint?.placeId, name: route.dropOffPoint?.name },
        fareLow: route.fareLow,
        fareHigh: route.fareHigh,
        confidenceScore: route.confidenceScore,
        confidenceLevel: route.confidenceLevel,
        status: "planned",
    });

    res.status(201).json({ success: true, message: "Trip created successfully", trip });
};

export const getTrip = async (req: Request, res: Response) => {
    const user = currentUser(req);

    const trip = await Trip.findOne({ _id: objectIdParam(req, "tripId"), userId: user._id }).populate("routeId").lean();
    if (!trip) throw notFound("Trip not found");

    res.status(200).json({ success: true, trip });
};

// ==========================================
// START / END
// ==========================================

export const startTrip = async (req: Request, res: Response) => {
    const trip = await findOwnTrip(req);

    if (trip.status === "completed" || trip.status === "cancelled") {
        throw badRequest("This trip has already ended");
    }

    if (trip.status !== "active") {
        trip.status = "active";
        trip.startedAt = new Date();
        await trip.save();
    }

    res.status(200).json({ success: true, message: "Trip started successfully", trip });
};

export const endTrip = async (req: Request, res: Response) => {
    const trip = await findOwnTrip(req);

    if (trip.status !== "completed") {
        const now = new Date();
        trip.status = "completed";
        trip.endedAt = now;
        // Location is only needed while travelling; drop it and schedule the
        // trip for deletion (data minimisation for trip sharing).
        trip.set("currentLocation", undefined);
        trip.expireAt = addDays(now, FINISHED_TRIP_RETENTION_DAYS);
        await trip.save();

        emitToTrip(trip.shareToken, "locationSharingStopped");

        // Close the loop: every confirmed fare feeds the confidence score
        notifyLater(trip.userId as Types.ObjectId, confirmFarePrompt(trip.routeId, trip.destination?.name));
    }

    res.status(200).json({ success: true, message: "Trip completed successfully", trip });
};

// ==========================================
// SHARING
// ==========================================

/** Approximate travel time for the trip's route, or null if unavailable. */
const estimateTrip = async (routeId: unknown) => {
    try {
        const route = await Route.findById(routeId).select("origin destination").lean();
        if (!route) return null;

        const directions = await maps.directions(
            { lat: route.origin.lat, lng: route.origin.lng },
            { lat: route.destination.lat, lng: route.destination.lng }
        );
        return durationMinutes(directions.duration);
    } catch (error) {
        logger.warn({ err: error }, "Could not estimate trip duration");
        return null;
    }
};

const arrivalFor = (trip: TripDocument, minutes: number | null): Date | null => {
    if (minutes === null) return null;
    const start = trip.startedAt ?? new Date();
    return new Date(start.getTime() + minutes * 60 * 1000);
};

const shareUrlFor = (trip: TripDocument) => `${env.frontendUrl}/trip/${trip.shareToken}`;

export const shareTrip = async (req: Request, res: Response) => {
    const trip = await findOwnTrip(req);

    const minutes = await estimateTrip(trip.routeId);
    const arrival = arrivalFor(trip, minutes);

    const lines = [
        "🚍 BTBS Trip Share",
        "",
        `I'm travelling from ${trip.origin?.name} to ${trip.destination?.name}.`,
        "",
        `🚌 Transport: ${trip.vehicleType}`,
        `📍 Boarding: ${trip.boardingPoint?.name}`,
        ...(trip.transferPoint?.name ? [`🔁 Transfer: ${trip.transferPoint.name}`] : []),
        `📍 Drop-off: ${trip.dropOffPoint?.name}`,
        "",
        `💰 Expected fare: ₦${trip.fareLow} - ₦${trip.fareHigh}`,
        ...(minutes !== null ? [`⏱️ Approx. travel time: ${minutes} mins${arrival ? ` (arriving around ${formatLagosTime(arrival)})` : ""}`] : []),
        "",
        `⭐ Confidence: ${trip.confidenceScore ?? 0}% (${trip.confidenceLevel ?? "Unconfirmed"})`,
        "",
        `Trip status: ${trip.status}`,
        "",
        `Follow my trip live: ${shareUrlFor(trip)}`,
        "",
        "Shared via Beyond The Bus Stop.",
    ];

    res.status(200).json({
        success: true,
        message: "Trip ready to share",
        share: {
            tripId: trip._id,
            shareToken: trip.shareToken,
            shareUrl: shareUrlFor(trip),
            whatsappMessage: lines.join("\n"),
            estimatedDurationMinutes: minutes,
            estimatedArrival: arrival,
        },
    });
};

/**
 * Emails the trip (route, fare, approximate arrival, live link) to a trusted
 * contact: the one in the body, or the user's saved trusted contacts.
 */
export const notifyContacts = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const trip = await findOwnTrip(req);

    let contacts: { name: string; email: string }[];

    if (req.body.contact) {
        contacts = [{ name: String(req.body.contact.name).trim(), email: String(req.body.contact.email).trim() }];
    } else {
        const saved = await User.findById(user._id).select("trustedContacts").lean();
        contacts = saved?.trustedContacts ?? [];
    }

    if (contacts.length === 0) {
        throw badRequest("Add a trusted contact first, or include one in the request");
    }

    const minutes = await estimateTrip(trip.routeId);
    const arrival = arrivalFor(trip, minutes);
    const senderName = user.fullName ?? user.businessName ?? "A Beyond the Bus Stop commuter";

    for (const contact of contacts) {
        queueEmail(
            contact.email,
            tripShareEmail({
                contactName: contact.name,
                senderName,
                originName: trip.origin?.name ?? "",
                destinationName: trip.destination?.name ?? "",
                vehicleType: trip.vehicleType,
                boardingPoint: trip.boardingPoint?.name ?? "",
                dropOffPoint: trip.dropOffPoint?.name ?? "",
                fareLow: trip.fareLow,
                fareHigh: trip.fareHigh,
                estimatedArrival: arrival ? formatLagosTime(arrival) : null,
                shareUrl: shareUrlFor(trip),
            })
        );
    }

    res.status(200).json({
        success: true,
        message: `Trip shared with ${contacts.length} contact${contacts.length === 1 ? "" : "s"}`,
        notified: contacts.map((contact) => contact.name),
        estimatedArrival: arrival,
    });
};

// ==========================================
// PUBLIC (shared link, no auth)
// ==========================================

export const getPublicTrip = async (req: Request, res: Response) => {
    const trip = await Trip.findOne({ shareToken: param(req, "shareToken") }).select(PUBLIC_TRIP_FIELDS).lean();
    if (!trip) throw notFound("Trip not found");

    // Location is only shared while the trip is live
    if (trip.status !== "active") delete (trip as { currentLocation?: unknown }).currentLocation;

    res.status(200).json({ success: true, trip });
};

export const getTripDirections = async (req: Request, res: Response) => {
    const trip = await Trip.findOne({ shareToken: param(req, "shareToken") }).select("routeId").lean();
    if (!trip) throw notFound("Trip not found");

    const route = await Route.findById(trip.routeId).select("origin destination").lean();
    if (!route) throw notFound("Route not found");

    const directions = await maps.directions(
        { lat: route.origin.lat, lng: route.origin.lng },
        { lat: route.destination.lat, lng: route.destination.lng }
    );

    res.status(200).json({ success: true, directions });
};

// ==========================================
// LIVE LOCATION (REST fallback for the socket)
// ==========================================

export const updateTripLocation = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);
    const updatedAt = new Date();

    const trip = await Trip.findOne({ _id: objectIdParam(req, "tripId"), userId: user._id })
        .select("shareToken status currentLocation.updatedAt")
        .lean();
    if (!trip) throw notFound("Trip not found");
    if (trip.status !== "active") throw badRequest("Trip is not active");

    // Viewers always get the update; the database write is throttled
    emitToTrip(trip.shareToken, "locationUpdated", { tripId: trip._id, latitude, longitude, updatedAt });

    const lastWrite = trip.currentLocation?.updatedAt?.getTime() ?? 0;
    if (updatedAt.getTime() - lastWrite >= LOCATION_PERSIST_INTERVAL_MS) {
        await Trip.updateOne(
            { _id: trip._id, status: "active" },
            { $set: { currentLocation: { latitude, longitude, updatedAt } } }
        );
    }

    res.status(200).json({
        success: true,
        message: "Location updated",
        location: { latitude, longitude, updatedAt },
    });
};
