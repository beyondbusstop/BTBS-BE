import type { NextFunction, Request, Response } from "express";
import { Business } from "../models/business.model";
import { forbidden, notFound } from "../lib/errors";
import { currentUser } from "../lib/request";
import { refreshSubscriptionStatus } from "../services/subscription.service";

/** Allows the request only while the vendor's trial or paid placement is running. */
export const requireActiveSubscription = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const user = currentUser(req);

    const business = await Business.findOne({ ownerId: user._id });
    if (!business) throw notFound("Business account not found");

    const wasTrial = business.subscriptionStatus === "trial";
    const wasActive = business.subscriptionStatus === "active";

    await refreshSubscriptionStatus(business);

    if (business.subscriptionStatus === "expired") {
        if (wasTrial) throw forbidden("Your free trial has expired. Please subscribe to continue.");
        if (wasActive) throw forbidden("Your premium subscription has expired. Please renew to continue.");
        throw forbidden("Your subscription has expired. Please subscribe to continue.");
    }

    req.business = business;
    next();
};
