import { body } from "express-validator";
import { VEHICLE_TYPES } from "../models/route.model";
import { REPORT_TYPES, REPORT_STATUSES } from "../models/report.model";
import { SAFETY_CATEGORIES } from "../models/safetyPoint.model";
import { SUBSCRIPTION_STATUSES } from "../models/business.model";
import { MAX_TRUSTED_CONTACTS } from "../models/user.model";
import { isTemporaryEmail, TEMPORARY_EMAIL_MESSAGE } from "../lib/disposableEmail";
import { ANNOUNCEMENT_AUDIENCES, ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_TITLE_MAX } from "../models/announcement.model";

// ==========================================
// AUTH
// ==========================================

const email = () => body("email").isString().trim().isEmail().withMessage("Valid email is required");
/** Sign-up email: also refuses disposable / temporary inboxes. */
const signupEmail = () =>
    email()
        .bail()
        .custom((value: string) => !isTemporaryEmail(value))
        .withMessage(TEMPORARY_EMAIL_MESSAGE);
const password = (field = "password") =>
    body(field).isString().isLength({ min: 6, max: 128 }).withMessage("Password must be at least 6 characters");
const otp = () =>
    body("otp").isString().trim().matches(/^\d{6}$/).withMessage("OTP must be 6 digits");

export const commuterRegisterValidation = [
    body("fullName")
        .isString()
        .trim()
        .isLength({ min: 2, max: 100 })
        .withMessage("Full name must be at least 2 characters"),
    signupEmail(),
    password(),
];

export const businessRegisterValidation = [
    body("businessName")
        .isString()
        .trim()
        .isLength({ min: 2, max: 120 })
        .withMessage("Business name must be at least 2 characters"),
    signupEmail(),
    password(),
    body("category").isString().trim().notEmpty().withMessage("Category is required"),
];

export const loginValidation = [
    email(),
    body("password").isString().notEmpty().withMessage("Password is required"),
    // Optional: the unified login page omits it and the account decides the role
    body("expectedRole").optional({ values: "falsy" }).isIn(["commuter", "business"]).withMessage("Invalid account type"),
];

export const emailOnlyValidation = [email()];
export const verifyOtpValidation = [email(), otp()];
export const resetPasswordValidation = [email(), otp(), password("newPassword")];

// ==========================================
// ROUTES
// ==========================================

const place = (field: string, optional: boolean) => {
    const chains = [
        body(field).isObject().withMessage(`${field} must be an object`),
        body(`${field}.placeId`).isString().trim().notEmpty().withMessage(`${field} place ID is required`),
        body(`${field}.name`).isString().trim().notEmpty().withMessage(`${field} name is required`),
        body(`${field}.lat`).isFloat({ min: -90, max: 90 }).withMessage(`Invalid ${field} coordinates`),
        body(`${field}.lng`).isFloat({ min: -180, max: 180 }).withMessage(`Invalid ${field} coordinates`),
    ];
    return optional ? chains.map((chain) => chain.optional()) : chains;
};

const stop = (field: string, optional: boolean) => {
    const chains = [
        body(field).isObject().withMessage(`${field} must be an object`),
        body(`${field}.name`).isString().trim().notEmpty().withMessage(`${field} must contain name`),
        body(`${field}.placeId`).optional({ values: "falsy" }).isString(),
    ];
    return optional ? chains.map((chain) => chain.optional()) : chains;
};

const fares = (optional: boolean) => {
    const fare = (field: string) => {
        const chain = body(field);
        return (optional ? chain.optional() : chain).isFloat({ min: 0 }).withMessage(`${field} must be a non-negative number`);
    };

    return [
        fare("fareLow"),
        fare("fareHigh").custom((value, { req }) => {
            if (req.body.fareLow !== undefined && Number(value) < Number(req.body.fareLow)) {
                throw new Error("fareHigh cannot be lower than fareLow");
            }
            return true;
        }),
        body("averageFare").optional().isFloat({ min: 0 }).withMessage("averageFare must be a non-negative number"),
    ];
};

const vehicleType = () =>
    body("vehicleType")
        .isString()
        .trim()
        .toLowerCase()
        .isIn(VEHICLE_TYPES)
        .withMessage("Vehicle type must be bus, brt, keke, or taxi");

export const createRouteValidation = [
    ...place("origin", false),
    ...place("destination", false),
    vehicleType(),
    ...stop("boardingPoint", false),
    ...stop("transferPoint", true),
    ...stop("dropOffPoint", false),
    ...fares(false),
];

export const updateRouteValidation = [
    ...place("origin", true),
    ...place("destination", true),
    vehicleType().optional(),
    ...stop("boardingPoint", true),
    ...stop("transferPoint", true),
    ...stop("dropOffPoint", true),
    ...fares(true),
];

// ==========================================
// CONFIRMATIONS & REPORTS
// ==========================================

const rating = (field: string, label: string) =>
    body(field).isInt({ min: 1, max: 5 }).withMessage(`${label} must be between 1 and 5`).toInt();

export const createConfirmationValidation = [
    body("confirmedFare")
        .isFloat({ min: 0, max: 1_000_000 })
        .withMessage("Confirmed fare must be a non-negative number")
        .toFloat(),
    rating("fareFairness", "Fare fairness"),
    body("everOvercharged").isBoolean({ strict: true }).withMessage("Ever overcharged must be true or false"),
    rating("easeFindingTransport", "Ease finding transport"),
    body("notes").optional().isString().isLength({ max: 500 }).withMessage("Notes cannot exceed 500 characters"),
];

export const updateConfirmationValidation = [
    body("confirmedFare")
        .optional()
        .isFloat({ min: 0, max: 1_000_000 })
        .withMessage("Confirmed fare cannot be negative")
        .toFloat(),
    rating("fareFairness", "Fare fairness").optional(),
    body("everOvercharged").optional().isBoolean({ strict: true }).withMessage("Ever overcharged must be true or false"),
    rating("easeFindingTransport", "Ease finding transport").optional(),
    body("notes").optional().isString().isLength({ max: 500 }),
    body("isVerified").optional().isBoolean({ strict: true }),
    body("reportSource").optional().isIn(["user", "moderator", "admin"]),
];

export const createReportValidation = [
    body("routeId").isMongoId().withMessage("Route ID is required"),
    body("reportType").isIn(REPORT_TYPES).withMessage("Invalid report type"),
    body("description")
        .optional()
        .isString()
        .isLength({ max: 500 })
        .withMessage("Description cannot exceed 500 characters"),
];

export const updateReportValidation = [body("status").isIn(REPORT_STATUSES).withMessage("Invalid report status")];

// ==========================================
// SAFETY POINTS
// ==========================================

export const createSafetyPointValidation = [
    body("name").isString().trim().notEmpty().withMessage("Name is required"),
    body("category").isString().trim().toLowerCase().isIn(SAFETY_CATEGORIES).withMessage("Invalid category"),
    body("location").isObject().withMessage("Location must be an object"),
    body("location.latitude").isFloat({ min: -90, max: 90 }).withMessage("Latitude must be a number"),
    body("location.longitude").isFloat({ min: -180, max: 180 }).withMessage("Longitude must be a number"),
    body("address").optional().isString(),
    body("contact").optional().isString(),
];

// ==========================================
// LISTINGS & REVIEWS
// ==========================================

const listingLocation = (optional: boolean) => {
    const chains = [
        body("location").isObject().withMessage("Latitude and longitude are required"),
        body("location.lat").isFloat({ min: -90, max: 90 }).withMessage("Invalid coordinates").toFloat(),
        body("location.lng").isFloat({ min: -180, max: 180 }).withMessage("Invalid coordinates").toFloat(),
    ];
    return optional ? chains.map((chain) => chain.optional()) : chains;
};

const photoUrls = () =>
    body("photoUrls")
        .optional()
        .isArray({ max: 5 })
        .withMessage("photoUrls must be an array of up to 5 URLs")
        .custom((urls: unknown[]) => urls.every((url) => typeof url === "string" && /^https:\/\//.test(url)))
        .withMessage("Each photo URL must be an https URL");

export const createListingValidation = [
    body("description")
        .isString()
        .trim()
        .isLength({ min: 1, max: 2000 })
        .withMessage("Description and location are required"),
    ...listingLocation(false),
    photoUrls(),
];

export const updateListingValidation = [
    body("description")
        .optional()
        .isString()
        .trim()
        .isLength({ min: 1, max: 2000 })
        .withMessage("Description cannot be empty"),
    ...listingLocation(true),
    photoUrls(),
];

export const createReviewValidation = [
    body("rating").isInt({ min: 1, max: 5 }).withMessage("Rating must be between 1 and 5").toInt(),
    body("comment").optional().isString().isLength({ max: 1000 }).withMessage("Comment cannot exceed 1000 characters"),
];

// ==========================================
// TRIPS, USERS, PAYMENTS, ADMIN
// ==========================================

export const createTripValidation = [body("routeId").isMongoId().withMessage("Route ID is required")];

export const tripLocationValidation = [
    body("latitude").isFloat({ min: -90, max: 90 }).withMessage("Invalid coordinates").toFloat(),
    body("longitude").isFloat({ min: -180, max: 180 }).withMessage("Invalid coordinates").toFloat(),
];

const contactChains = (prefix: string) => [
    body(`${prefix}.name`).isString().trim().isLength({ min: 1, max: 80 }).withMessage("Contact name is required"),
    body(`${prefix}.email`).isString().trim().isEmail().withMessage("Contact email must be valid"),
];

export const notifyTripValidation = [body("contact").optional().isObject(), ...contactChains("contact").map((c) => c.optional())];

export const trustedContactsValidation = [
    body("contacts")
        .isArray({ max: MAX_TRUSTED_CONTACTS })
        .withMessage(`You can save up to ${MAX_TRUSTED_CONTACTS} trusted contacts`),
    ...contactChains("contacts.*"),
];

export const initializePaymentValidation = [
    body("plan").isIn(["weekly", "monthly"]).withMessage("Invalid plan. Choose weekly or monthly."),
];

export const adminSubscriptionValidation = [
    body("reason").optional().isString().trim().isLength({ max: 500 }),
    body("status").isIn(SUBSCRIPTION_STATUSES).withMessage("Status must be trial, active or expired"),
    body("days").optional().isInt({ min: 1, max: 366 }).withMessage("Days must be between 1 and 366").toInt(),
    body("endDate").optional().isISO8601().withMessage("endDate must be an ISO date"),
];

// ==========================================
// ADMIN PORTAL
// ==========================================

const reason = (required: boolean, message = "Give a reason") => {
    const chain = body("reason");
    return (
        required
            ? chain.isString().withMessage(message).bail().trim().notEmpty().withMessage(message)
            : chain.optional().isString().withMessage("Reason must be text").trim()
    )
        .isLength({ max: 500 })
        .withMessage("Reason cannot exceed 500 characters");
};

export const adminReportUpdateValidation = [
    ...updateReportValidation,
    body("note").optional().isString().trim().isLength({ max: 500 }).withMessage("Note cannot exceed 500 characters"),
    reason(false),
];

export const adminRouteUpdateValidation = [
    ...updateRouteValidation,
    body("hidden").optional().isBoolean({ strict: true }).withMessage("hidden must be true or false"),
    reason(false),
];

export const adminRouteDeleteValidation = [reason(true, "Give a reason for deleting this route")];

export const adminUserUpdateValidation = [
    body("action").isIn(["verify", "suspend", "unsuspend"]).withMessage("Action must be verify, suspend or unsuspend"),
    reason(false),
];

export const announcementValidation = [
    body("title")
        .isString()
        .trim()
        .isLength({ min: 1, max: ANNOUNCEMENT_TITLE_MAX })
        .withMessage(`Title is required and must be ${ANNOUNCEMENT_TITLE_MAX} characters or fewer`),
    body("body")
        .isString()
        .trim()
        .isLength({ min: 1, max: ANNOUNCEMENT_BODY_MAX })
        .withMessage(`Message is required and must be ${ANNOUNCEMENT_BODY_MAX} characters or fewer`),
    // A path inside the app only, e.g. /routes or /vendor/subscription
    body("url")
        .optional({ values: "falsy" })
        .isString()
        .trim()
        .matches(/^\/(?!\/)[A-Za-z0-9\-._~/?#&=%]*$/)
        .withMessage("Link must be a path inside the app, starting with /")
        .isLength({ max: 300 }),
    body("audience").isIn(ANNOUNCEMENT_AUDIENCES).withMessage("Audience must be all, commuter or business"),
];
