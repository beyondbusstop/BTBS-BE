import type { Request, Response } from "express";
import { Route, CONFIDENCE_LEVELS, VEHICLE_TYPES } from "../models/route.model";
import { Report } from "../models/report.model";
import { Confirmation } from "../models/confirmation.model";
import { badRequest, notFound } from "../lib/errors";
import { objectIdParam, pagination, queryString } from "../lib/request";
import { containsRegex } from "../lib/search";
import { addDays } from "../lib/time";
import { audit, pick, reasonFrom } from "../lib/audit";
import { checkFareRange, removeRoute, routeLabel, routeUpdateFromBody, ROUTE_AUDIT_FIELDS } from "./route.controller";

// Admin route moderation (portal v1: list, edit, hide, delete).

const STALE_DAYS = 30;

const LIST_FIELDS =
    "origin destination vehicleType boardingPoint transferPoint dropOffPoint fareLow fareHigh averageFare confidenceScore confidenceLevel totalConfirmations lastConfirmedAt createdBy hidden createdAt updatedAt";

/**
 * GET /api/admin/routes?q=&vehicleType=&confidenceLevel=&visibility=visible|hidden&stale=true&page=&limit=
 * Routes with open (pending) reports carry an `openReports` count.
 */
export const listRoutes = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const filter: Record<string, unknown> = {};

    const regex = containsRegex(queryString(req, "q"));
    if (regex) filter.$or = [{ "origin.name": regex }, { "destination.name": regex }];

    const vehicleType = queryString(req, "vehicleType");
    if (vehicleType) {
        if (!(VEHICLE_TYPES as readonly string[]).includes(vehicleType)) throw badRequest("Invalid vehicle type");
        filter.vehicleType = vehicleType;
    }

    const level = queryString(req, "confidenceLevel");
    if (level) {
        if (!(CONFIDENCE_LEVELS as readonly string[]).includes(level)) throw badRequest("Invalid confidence level");
        filter.confidenceLevel = level;
    }

    const visibility = queryString(req, "visibility");
    if (visibility === "hidden") filter.hidden = true;
    else if (visibility === "visible") filter.hidden = { $ne: true };

    if (queryString(req, "stale") === "true") {
        const cutoff = addDays(new Date(), -STALE_DAYS);
        filter.$and = [{ $or: [{ lastConfirmedAt: { $lt: cutoff } }, { lastConfirmedAt: { $exists: false } }] }];
    }

    const [routes, total] = await Promise.all([
        Route.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select(LIST_FIELDS)
            .populate("createdBy", "fullName businessName email")
            .lean(),
        Route.countDocuments(filter),
    ]);

    const openReports = await Report.aggregate<{ _id: unknown; count: number }>([
        { $match: { routeId: { $in: routes.map((route) => route._id) }, status: "pending" } },
        { $group: { _id: "$routeId", count: { $sum: 1 } } },
    ]);
    const openById = new Map(openReports.map((row) => [String(row._id), row.count]));

    res.status(200).json({
        success: true,
        count: routes.length,
        total,
        page,
        limit,
        routes: routes.map((route) => ({
            ...route,
            hidden: route.hidden === true,
            openReports: openById.get(String(route._id)) ?? 0,
        })),
    });
};

/** GET /api/admin/routes/:routeId: the route with its reports and latest confirmations */
export const getRoute = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "routeId");

    const route = await Route.findById(routeId)
        .select(LIST_FIELDS)
        .populate("createdBy", "fullName businessName email")
        .lean();
    if (!route) throw notFound("Route not found");

    const [reports, confirmations] = await Promise.all([
        Report.find({ routeId }).sort({ createdAt: -1 }).limit(100).populate("userId", "fullName email").lean(),
        Confirmation.find({ routeId })
            .sort({ confirmedAt: -1 })
            .limit(50)
            .select("confirmedFare fareFairness everOvercharged confirmedAt reportSource userId")
            .populate("userId", "fullName email")
            .lean(),
    ]);

    res.status(200).json({ success: true, route: { ...route, hidden: route.hidden === true }, reports, confirmations });
};

/**
 * PATCH /api/admin/routes/:routeId
 * Any editable route field (as PUT /api/routes/:id) and/or `hidden: boolean`,
 * plus an optional `reason`.
 */
export const updateRoute = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "routeId");
    const body = req.body as Record<string, unknown>;
    const reason = reasonFrom(req);

    const current = await Route.findById(routeId).select(LIST_FIELDS).lean();
    if (!current) throw notFound("Route not found");

    const $set = routeUpdateFromBody(body);
    const edited = Object.keys($set);
    if (typeof body.hidden === "boolean") $set.hidden = body.hidden;
    if (Object.keys($set).length === 0) throw badRequest("Nothing to update");
    checkFareRange($set, current);

    const updated = await Route.findByIdAndUpdate(routeId, { $set }, { returnDocument: "after", runValidators: true })
        .select(LIST_FIELDS)
        .lean();
    if (!updated) throw notFound("Route not found");

    // One audit entry per kind of change, so the log reads "hid" / "edited"
    const wasHidden = current.hidden === true;
    if (typeof body.hidden === "boolean" && body.hidden !== wasHidden) {
        await audit(req, {
            action: body.hidden ? "route.hide" : "route.unhide",
            targetType: "route",
            targetId: routeId,
            targetLabel: routeLabel(updated),
            before: { hidden: wasHidden },
            after: { hidden: body.hidden },
            reason,
        });
    }
    if (edited.length > 0) {
        await audit(req, {
            action: "route.edit",
            targetType: "route",
            targetId: routeId,
            targetLabel: routeLabel(updated),
            before: pick(current, edited),
            after: pick(updated, edited),
            reason,
        });
    }

    res.status(200).json({ success: true, message: "Route updated", route: { ...updated, hidden: updated.hidden === true } });
};

/** DELETE /api/admin/routes/:routeId { reason } (a reason is required) */
export const deleteRoute = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "routeId");
    const reason = reasonFrom(req);
    if (!reason) throw badRequest("Give a reason for deleting this route");

    const route = await removeRoute(routeId);
    if (!route) throw notFound("Route not found");

    await audit(req, {
        action: "route.delete",
        targetType: "route",
        targetId: routeId,
        targetLabel: routeLabel(route),
        before: pick(route, ROUTE_AUDIT_FIELDS),
        reason,
    });

    res.status(200).json({ success: true, message: "Route deleted" });
};
