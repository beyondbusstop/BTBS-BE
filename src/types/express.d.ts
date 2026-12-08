import type { AuthUser } from "../middleware/auth";
import type { BusinessDocument } from "../models/business.model";

declare global {
    namespace Express {
        interface Request {
            user?: AuthUser;
            /** Set by requireActiveSubscription so controllers don't refetch it */
            business?: BusinessDocument;
        }
    }
}

export {};
