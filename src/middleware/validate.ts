import type { NextFunction, Request, Response } from "express";
import { validationResult } from "express-validator";
import { badRequest } from "../lib/errors";

/** Runs after express-validator chains; responds 400 with the first message. */
export const validate = (req: Request, _res: Response, next: NextFunction): void => {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
        const details = errors.array();
        throw badRequest(String(details[0]?.msg ?? "Invalid request"), details);
    }

    next();
};

export const validateObjectIdParam =
    (paramName: string) =>
    (req: Request, _res: Response, next: NextFunction): void => {
        const value = req.params[paramName];
        if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
            throw badRequest(`Invalid ${paramName} format`);
        }
        next();
    };
