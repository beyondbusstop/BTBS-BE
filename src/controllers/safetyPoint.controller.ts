import type { Request, Response } from "express";
import { audit } from "../lib/audit";
import { SafetyPoint } from "../models/safetyPoint.model";
import { notFound } from "../lib/errors";
import { param } from "../lib/request";
import { cached, invalidate } from "../lib/cache";

// The curated list is small and read by every commuter, so it's cached
const CACHE_KEY = "safety-points:all";

const allSafetyPoints = () => cached(CACHE_KEY, 5 * 60, () => SafetyPoint.find().sort({ name: 1 }).lean());

export const getSafetyPoints = async (_req: Request, res: Response) => {
    const safetyPoints = await allSafetyPoints();
    res.status(200).json({ success: true, count: safetyPoints.length, safetyPoints });
};

export const getByCategory = async (req: Request, res: Response) => {
    const category = param(req, "category").toLowerCase();
    const points = (await allSafetyPoints()).filter((point) => point.category === category);

    if (points.length === 0) throw notFound("No safety points found for the specified category");

    res.status(200).json({ success: true, count: points.length, points });
};

export const createSafetyPoint = async (req: Request, res: Response) => {
    const safetyPoint = await SafetyPoint.create({
        name: req.body.name,
        category: req.body.category,
        // Stored in the capitalised shape the frontend reads
        location: { Latitude: Number(req.body.location.latitude), Longitude: Number(req.body.location.longitude) },
        address: req.body.address,
        contact: req.body.contact,
    });

    await invalidate(CACHE_KEY);

    await audit(req, {
        action: "safety_point.create",
        targetType: "safety_point",
        targetId: safetyPoint._id,
        targetLabel: safetyPoint.name,
        after: { name: safetyPoint.name, category: safetyPoint.category },
    });

    res.status(201).json({ success: true, message: "Safety Point created successfully", safetyPoint });
};
