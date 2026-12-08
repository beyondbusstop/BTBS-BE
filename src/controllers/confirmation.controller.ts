import type { Request, Response } from "express";
import type { Types } from "mongoose";
import { Confirmation } from "../models/confirmation.model";
import { Route, VISIBLE_ROUTE } from "../models/route.model";
import { forbidden, notFound, tooManyRequests } from "../lib/errors";
import { currentUser, objectIdParam, pagination } from "../lib/request";
import { recalculateRoute, type ConfidenceResult } from "../services/confidence.service";

// One confirmation per user per route in this window (PRD: rule-based cooldown)
const COOLDOWN_MINUTES = 30;

const formatConfirmation = (c: {
    _id: unknown;
    routeId: unknown;
    userId: unknown;
    confirmedFare: number;
    fareFairness?: number | null;
    everOvercharged?: boolean | null;
    easeFindingTransport?: number | null;
    confirmedAt?: Date | null;
    isVerified?: boolean | null;
    notes?: string | null;
}) => ({
    id: c._id,
    routeId: c.routeId,
    userId: c.userId,
    confirmedFare: c.confirmedFare,
    fareFairness: c.fareFairness,
    everOvercharged: c.everOvercharged,
    easeFindingTransport: c.easeFindingTransport,
    confirmedAt: c.confirmedAt,
    isVerified: c.isVerified,
    notes: c.notes,
});

const formatRouteSummary = (
    route: Awaited<ReturnType<typeof recalculateRoute>>["route"],
    confidence: ConfidenceResult
) =>
    route && {
        id: route._id,
        fare: { low: route.fareLow, high: route.fareHigh, average: route.averageFare },
        confidence: {
            score: route.confidenceScore,
            level: route.confidenceLevel,
            components: confidence.components,
            independentReports: confidence.independentReports,
            totalReports: confidence.reportCount,
            medianFare: confidence.medianFare,
        },
        totalConfirmations: route.totalConfirmations,
        lastConfirmedAt: route.lastConfirmedAt,
    };

export const createConfirmation = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const routeId = objectIdParam(req, "routeId");

    const [routeExists, recent] = await Promise.all([
        Route.exists({ _id: routeId, ...VISIBLE_ROUTE }),
        Confirmation.exists({
            routeId,
            userId: user._id,
            confirmedAt: { $gte: new Date(Date.now() - COOLDOWN_MINUTES * 60 * 1000) },
        }),
    ]);

    if (!routeExists) throw notFound("Route not found");
    if (recent) throw tooManyRequests(`You can only confirm this route once every ${COOLDOWN_MINUTES} minutes`);

    const confirmation = await Confirmation.create({
        routeId,
        userId: user._id,
        confirmedFare: req.body.confirmedFare,
        confirmedAt: new Date(),
        fareFairness: req.body.fareFairness,
        everOvercharged: req.body.everOvercharged,
        easeFindingTransport: req.body.easeFindingTransport,
        isVerified: false,
        reportSource: "user",
        notes: req.body.notes,
    });

    // Fare range and confidence update immediately (PRD acceptance criterion)
    const { route, confidence } = await recalculateRoute(routeId);

    res.status(201).json({
        success: true,
        message: "Fare confirmation submitted successfully",
        confirmation: formatConfirmation(confirmation),
        route: formatRouteSummary(route, confidence),
    });
};

const loadOwnedConfirmation = async (req: Request) => {
    const user = currentUser(req);
    const confirmation = await Confirmation.findById(objectIdParam(req, "confirmationId"));
    if (!confirmation) throw notFound("Confirmation not found");

    if (String(confirmation.userId) !== String(user._id) && user.role !== "admin") {
        throw forbidden("Not authorized to change this confirmation");
    }
    return { user, confirmation };
};

export const updateConfirmation = async (req: Request, res: Response) => {
    const { user, confirmation } = await loadOwnedConfirmation(req);

    const editable = ["confirmedFare", "fareFairness", "everOvercharged", "easeFindingTransport", "notes"] as const;
    const adminOnly = ["isVerified", "reportSource"] as const;

    for (const field of editable) {
        if (req.body[field] !== undefined) confirmation.set(field, req.body[field]);
    }
    if (user.role === "admin") {
        for (const field of adminOnly) {
            if (req.body[field] !== undefined) confirmation.set(field, req.body[field]);
        }
    }

    await confirmation.save();

    const { route, confidence } = await recalculateRoute(confirmation.routeId as Types.ObjectId);

    res.status(200).json({
        success: true,
        message: "Confirmation updated successfully",
        confirmation: formatConfirmation(confirmation),
        route: formatRouteSummary(route, confidence),
    });
};

export const deleteConfirmation = async (req: Request, res: Response) => {
    const { confirmation } = await loadOwnedConfirmation(req);

    await confirmation.deleteOne();
    await recalculateRoute(confirmation.routeId as Types.ObjectId);

    res.status(200).json({ success: true, message: "Confirmation deleted", confirmation });
};

export const getRouteConfirmations = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "routeId");
    const { limit, page, skip } = pagination(req, 50, 200);

    const [confirmations, total] = await Promise.all([
        Confirmation.find({ routeId })
            .sort({ confirmedAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate("userId", "fullName")
            .lean(),
        Confirmation.countDocuments({ routeId }),
    ]);

    if (total === 0) {
        res.status(200).json({
            success: true,
            count: 0,
            confirmations: [],
            message: "No confirmations found for the specified route",
        });
        return;
    }

    res.status(200).json({ success: true, count: total, page, limit, confirmations });
};
