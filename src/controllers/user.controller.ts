import type { Request, Response } from "express";
import { User, MAX_SAVED_ROUTES } from "../models/user.model";
import { Route, VISIBLE_ROUTE } from "../models/route.model";
import { badRequest, notFound } from "../lib/errors";
import { currentUser, objectIdParam } from "../lib/request";
import { forgetAuthUser } from "../middleware/auth";

// ==========================================
// SAVED ROUTES ("save route for next time")
// ==========================================

export const getSavedRoutes = async (req: Request, res: Response) => {
    const user = await User.findById(currentUser(req)._id).select("savedRoutes").lean();
    const ids = user?.savedRoutes ?? [];

    const routes = await Route.find({ _id: { $in: ids }, ...VISIBLE_ROUTE }).select("-__v -hidden").lean();

    // Keep the user's order (most recently saved first)
    const byId = new Map(routes.map((route) => [String(route._id), route]));
    const ordered = ids.map((id) => byId.get(String(id))).filter(Boolean);

    res.status(200).json({ success: true, count: ordered.length, routes: ordered });
};

export const saveRoute = async (req: Request, res: Response) => {
    const userId = currentUser(req)._id;
    const routeId = objectIdParam(req, "routeId");

    if (!(await Route.exists({ _id: routeId, ...VISIBLE_ROUTE }))) throw notFound("Route not found");

    // Remove then prepend, so re-saving moves the route to the top
    await User.updateOne({ _id: userId }, { $pull: { savedRoutes: routeId } });
    await User.updateOne(
        { _id: userId },
        { $push: { savedRoutes: { $each: [routeId], $position: 0, $slice: MAX_SAVED_ROUTES } } }
    );

    res.status(200).json({ success: true, message: "Route saved", routeId });
};

export const unsaveRoute = async (req: Request, res: Response) => {
    const routeId = objectIdParam(req, "routeId");
    await User.updateOne({ _id: currentUser(req)._id }, { $pull: { savedRoutes: routeId } });

    res.status(200).json({ success: true, message: "Route removed from saved routes", routeId });
};

// ==========================================
// RECENT SEARCHES
// ==========================================

export const getRecentSearches = async (req: Request, res: Response) => {
    const user = await User.findById(currentUser(req)._id).select("recentSearches").lean();
    const searches = user?.recentSearches ?? [];

    res.status(200).json({ success: true, count: searches.length, searches });
};

export const clearRecentSearches = async (req: Request, res: Response) => {
    await User.updateOne({ _id: currentUser(req)._id }, { $set: { recentSearches: [] } });
    res.status(200).json({ success: true, message: "Recent searches cleared" });
};

// ==========================================
// TRUSTED CONTACTS (one-tap trip sharing)
// ==========================================

export const getTrustedContacts = async (req: Request, res: Response) => {
    const user = await User.findById(currentUser(req)._id).select("trustedContacts").lean();
    res.status(200).json({ success: true, contacts: user?.trustedContacts ?? [] });
};

export const setTrustedContacts = async (req: Request, res: Response) => {
    const userId = currentUser(req)._id;

    const contacts = (req.body.contacts as { name: string; email: string }[]).map((contact) => ({
        name: String(contact.name).trim(),
        email: String(contact.email).trim().toLowerCase(),
    }));

    const emails = new Set(contacts.map((contact) => contact.email));
    if (emails.size !== contacts.length) throw badRequest("Each trusted contact needs a different email");

    const user = await User.findByIdAndUpdate(
        userId,
        { $set: { trustedContacts: contacts } },
        { returnDocument: "after", runValidators: true }
    )
        .select("trustedContacts")
        .lean();
    forgetAuthUser(userId);

    res.status(200).json({ success: true, message: "Trusted contacts updated", contacts: user?.trustedContacts ?? [] });
};
