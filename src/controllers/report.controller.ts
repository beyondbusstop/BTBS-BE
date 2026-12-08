import type { Request, Response } from "express";
import { Types } from "mongoose";
import { Report, REPORT_STATUSES } from "../models/report.model";
import { Route, VISIBLE_ROUTE } from "../models/route.model";
import { badRequest, notFound, tooManyRequests } from "../lib/errors";
import { notifyLater } from "../services/notification.service";
import { currentUser, objectIdParam, pagination, queryString } from "../lib/request";
import { audit, reasonFrom } from "../lib/audit";

// Same cooldown idea as fare confirmations: stops one user flooding a route
const REPORT_COOLDOWN_MINUTES = 30;

export const createReport = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const routeId = new Types.ObjectId(String(req.body.routeId));

    const [routeExists, recent] = await Promise.all([
        Route.exists({ _id: routeId, ...VISIBLE_ROUTE }),
        Report.exists({
            routeId,
            userId: user._id,
            reportType: req.body.reportType,
            createdAt: { $gte: new Date(Date.now() - REPORT_COOLDOWN_MINUTES * 60 * 1000) },
        }),
    ]);

    if (!routeExists) throw notFound("Route not found");
    if (recent) throw tooManyRequests("You've already reported this issue recently. Thank you!");

    const report = await Report.create({
        routeId,
        userId: user._id,
        reportType: req.body.reportType,
        description: req.body.description,
        status: "pending",
    });

    res.status(201).json({
        success: true,
        message: "Report submitted successfully",
        report: {
            id: report._id,
            routeId: report.routeId,
            reportType: report.reportType,
            description: report.description,
            status: report.status,
            createdAt: report.createdAt,
        },
    });
};

export const getRouteReports = async (req: Request, res: Response) => {
    const reports = await Report.find({ routeId: objectIdParam(req, "routeId") })
        .sort({ createdAt: -1 })
        .limit(200)
        .populate("userId", "fullName email")
        .lean();

    res.status(200).json({ success: true, count: reports.length, reports });
};

/** Admin review queue: GET /api/admin/reports?status=pending */
export const listReports = async (req: Request, res: Response) => {
    const { limit, page, skip } = pagination(req, 50, 200);
    const status = queryString(req, "status");
    const filter: { status?: (typeof REPORT_STATUSES)[number] } = {};
    if (status) {
        if (!(REPORT_STATUSES as readonly string[]).includes(status)) throw badRequest("Invalid status filter");
        filter.status = status as (typeof REPORT_STATUSES)[number];
    }

    const [reports, total] = await Promise.all([
        Report.find(filter)
            // The pending queue is worked oldest first
            .sort({ createdAt: filter.status === "pending" ? 1 : -1 })
            .skip(skip)
            .limit(limit)
            .populate("userId", "fullName email")
            .populate("routeId", "origin.name destination.name vehicleType hidden fareLow fareHigh")
            .populate("reviewedBy", "fullName email")
            .lean(),
        Report.countDocuments(filter),
    ]);

    res.status(200).json({ success: true, count: reports.length, total, page, limit, reports });
};

export const updateReportStatus = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const reportId = objectIdParam(req, "reportId");
    const note = reasonFrom(req) ?? (typeof req.body.note === "string" ? req.body.note.trim().slice(0, 500) || undefined : undefined);

    const before = await Report.findById(reportId).select("status reviewNote").lean();
    if (!before) throw notFound("Report not found");

    const report = await Report.findByIdAndUpdate(
        reportId,
        {
            $set: { status: req.body.status, reviewedBy: user._id, reviewedAt: new Date(), ...(note && { reviewNote: note }) },
        },
        { returnDocument: "after", runValidators: true }
    );
    if (!report) throw notFound("Report not found");

    await audit(req, {
        action: `report.${report.status}`,
        targetType: "report",
        targetId: report._id,
        targetLabel: await Route.findById(report.routeId)
            .select("origin.name destination.name")
            .lean()
            .then((route) => (route ? `${route.origin.name} → ${route.destination.name}` : report.reportType)),
        before: { status: before.status },
        after: { status: report.status },
        reason: note,
    });

    if (report.status === "resolved" || report.status === "rejected") {
        notifyLater(report.userId as Types.ObjectId, {
            type: "report_update",
            title: report.status === "resolved" ? "Thanks, we fixed it" : "We reviewed your report",
            body:
                report.status === "resolved"
                    ? "The route you reported has been updated. Thanks for keeping fares accurate."
                    : "We checked the route you reported and it looks correct for now. Thanks for flagging it.",
            url: `/routes/${String(report.routeId)}`,
        });
    }

    res.status(200).json({ success: true, message: "Report status updated", report });
};
