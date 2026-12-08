import { Router } from "express";
import { authorize, optionalAuth, protect } from "../middleware/auth";
import { validate, validateObjectIdParam as id } from "../middleware/validate";
import { upload } from "../middleware/upload";
import { requireActiveSubscription } from "../middleware/subscription";
import { adminWriteLimiter, authLimiter, mapsLimiter, otpLimiter, writeLimiter } from "../middleware/rateLimit";
import * as v from "../validators";
import * as auth from "../controllers/auth.controller";
import * as routes from "../controllers/route.controller";
import * as confirmations from "../controllers/confirmation.controller";
import * as reports from "../controllers/report.controller";
import * as trips from "../controllers/trip.controller";
import * as listings from "../controllers/listing.controller";
import * as reviews from "../controllers/review.controller";
import * as analytics from "../controllers/analytics.controller";
import * as payments from "../controllers/payment.controller";
import * as places from "../controllers/places.controller";
import * as safety from "../controllers/safetyPoint.controller";
import * as users from "../controllers/user.controller";
import * as admin from "../controllers/admin.controller";
import * as adminUsers from "../controllers/adminUsers.controller";
import * as adminRoutes from "../controllers/adminRoutes.controller";
import * as adminMetrics from "../controllers/adminMetrics.controller";
import * as announcements from "../controllers/announcement.controller";
import * as notifications from "../controllers/notification.controller";

const business = [protect, authorize("business")];
const adminOnly = [protect, authorize("admin")];

// ==========================================
// /api/auth
// ==========================================
const authRouter = Router();
authRouter.post("/register-commuter", authLimiter, v.commuterRegisterValidation, validate, auth.registerCommuter);
authRouter.post("/register-business", authLimiter, v.businessRegisterValidation, validate, auth.registerBusiness);
authRouter.post("/login", authLimiter, v.loginValidation, validate, auth.loginUser);
authRouter.post("/verify-otp", otpLimiter, v.verifyOtpValidation, validate, auth.verifyOtp);
authRouter.post("/resend-otp", authLimiter, v.emailOnlyValidation, validate, auth.resendOtp);
authRouter.post("/forgot-password", authLimiter, v.emailOnlyValidation, validate, auth.forgotPassword);
authRouter.post("/verify-reset-otp", otpLimiter, v.verifyOtpValidation, validate, auth.verifyResetOtp);
authRouter.post("/reset-password", otpLimiter, v.resetPasswordValidation, validate, auth.resetPassword);
authRouter.get("/profile", protect, auth.profile);
authRouter.patch("/profile", protect, auth.updateProfile);
authRouter.post("/profile/avatar", protect, upload.single("profilePicture"), auth.uploadProfilePicture);

// ==========================================
// /api/routes  (search is public; contributing needs an account)
// ==========================================
const routeRouter = Router();
routeRouter.get("/search", optionalAuth, routes.searchRoutes);
routeRouter.get("/", routes.getAllRoutes);
routeRouter.post("/create", protect, writeLimiter, v.createRouteValidation, validate, routes.createRoute);
routeRouter.get("/:id", id("id"), routes.getRouteById);
routeRouter.put("/:id", protect, authorize("business", "admin"), id("id"), v.updateRouteValidation, validate, routes.updateRoute);
routeRouter.delete("/:id", ...adminOnly, id("id"), routes.deleteRoute);

// ==========================================
// /api/confirmations  (post-trip fare confirmation)
// ==========================================
const confirmationRouter = Router();
confirmationRouter.get("/routes/:routeId", id("routeId"), confirmations.getRouteConfirmations);
confirmationRouter.post("/:routeId", protect, writeLimiter, id("routeId"), v.createConfirmationValidation, validate, confirmations.createConfirmation);
confirmationRouter.patch("/:confirmationId", protect, id("confirmationId"), v.updateConfirmationValidation, validate, confirmations.updateConfirmation);
confirmationRouter.delete("/:confirmationId", protect, id("confirmationId"), confirmations.deleteConfirmation);

// ==========================================
// /api/reports  (incorrect route / outdated fare)
// ==========================================
const reportRouter = Router();
reportRouter.post("/", protect, writeLimiter, v.createReportValidation, validate, reports.createReport);
reportRouter.get("/route/:routeId", ...adminOnly, id("routeId"), reports.getRouteReports);
reportRouter.patch("/:reportId", ...adminOnly, adminWriteLimiter, id("reportId"), v.adminReportUpdateValidation, validate, reports.updateReportStatus);

// ==========================================
// /api/trips  (trip sharing)
// ==========================================
const tripRouter = Router();
tripRouter.post("/", protect, v.createTripValidation, validate, trips.createTrip);
tripRouter.get("/public/:shareToken", trips.getPublicTrip);
tripRouter.get("/public/:shareToken/directions", mapsLimiter, trips.getTripDirections);
tripRouter.get("/:tripId", protect, id("tripId"), trips.getTrip);
tripRouter.patch("/:tripId/start", protect, id("tripId"), trips.startTrip);
tripRouter.patch("/:tripId/end", protect, id("tripId"), trips.endTrip);
tripRouter.get("/:tripId/share", protect, id("tripId"), trips.shareTrip);
tripRouter.post("/:tripId/notify", protect, writeLimiter, id("tripId"), v.notifyTripValidation, validate, trips.notifyContacts);
tripRouter.patch("/:tripId/location", protect, id("tripId"), v.tripLocationValidation, validate, trips.updateTripLocation);

// ==========================================
// /api/users/me  (saved routes, recent searches, trusted contacts)
// ==========================================
const userRouter = Router();
userRouter.use(protect);
userRouter.get("/me/saved-routes", users.getSavedRoutes);
userRouter.post("/me/saved-routes/:routeId", id("routeId"), users.saveRoute);
userRouter.delete("/me/saved-routes/:routeId", id("routeId"), users.unsaveRoute);
userRouter.get("/me/recent-searches", users.getRecentSearches);
userRouter.delete("/me/recent-searches", users.clearRecentSearches);
userRouter.get("/me/trusted-contacts", users.getTrustedContacts);
userRouter.put("/me/trusted-contacts", v.trustedContactsValidation, validate, users.setTrustedContacts);

// ==========================================
// /api/places + /api/locations  (maps; OpenStreetMap or Google)
// ==========================================
const placesRouter = Router();
placesRouter.use(mapsLimiter);
placesRouter.get("/autocomplete", places.autocomplete);
placesRouter.get("/details/:placeId", places.placeDetails);
placesRouter.get("/reverse-geocode", places.reverseGeocode);

const locationsRouter = Router();
locationsRouter.use(mapsLimiter);
locationsRouter.get("/search", places.searchLocations);
locationsRouter.get("/nearby", places.searchNearby);

// ==========================================
// /api/safety-points  (team-curated)
// ==========================================
const safetyRouter = Router();
safetyRouter.get("/", safety.getSafetyPoints);
safetyRouter.get("/category/:category", safety.getByCategory);
safetyRouter.post("/", ...adminOnly, v.createSafetyPointValidation, validate, safety.createSafetyPoint);

// ==========================================
// /api/listings  (business listings / Boosted Placement)
// ==========================================
const listingRouter = Router();
listingRouter.get("/", listings.getPublicListings);
listingRouter.get("/my", ...business, listings.getMyListings);
listingRouter.post("/upload", ...business, upload.array("photos", 5), listings.uploadListingPhotos);
listingRouter.post("/", ...business, requireActiveSubscription, v.createListingValidation, validate, listings.createListing);
listingRouter.get("/:listingId", optionalAuth, id("listingId"), listings.getListingById);
listingRouter.put("/:listingId", ...business, requireActiveSubscription, id("listingId"), v.updateListingValidation, validate, listings.updateListing);
listingRouter.delete("/:listingId", ...business, id("listingId"), listings.deleteListing);

// ==========================================
// /api/reviews
// ==========================================
const reviewRouter = Router();
reviewRouter.get("/:listingId", id("listingId"), reviews.getListingReviews);
reviewRouter.post("/:listingId", protect, writeLimiter, id("listingId"), v.createReviewValidation, validate, reviews.createReview);

// ==========================================
// /api/analytics, /api/payments, /api/subscription  (advertisers)
// ==========================================
const analyticsRouter = Router();
analyticsRouter.get("/business", ...business, analytics.getBusinessAnalytics);
analyticsRouter.get("/listings", ...business, analytics.getListingPerformance);

const paymentRouter = Router();
paymentRouter.post("/initialize", ...business, v.initializePaymentValidation, validate, payments.initializePayment);
paymentRouter.get("/verify/:reference", ...business, payments.verifyPayment);

const subscriptionRouter = Router();
subscriptionRouter.get("/status", ...business, payments.getSubscriptionStatus);

// ==========================================
// /api/admin  (team operations)
// ==========================================
// Every write here records an AuditLog entry.
const adminRouter = Router();
adminRouter.use(...adminOnly, adminWriteLimiter);
adminRouter.get("/stats", admin.getStats);
adminRouter.get("/metrics", adminMetrics.getMetrics);

adminRouter.get("/businesses", admin.listBusinesses);
adminRouter.patch("/businesses/:businessId/subscription", id("businessId"), v.adminSubscriptionValidation, validate, admin.updateBusinessSubscription);
adminRouter.get("/payments", admin.listPayments);

adminRouter.get("/reports", reports.listReports);
adminRouter.patch("/reports/:reportId", id("reportId"), v.adminReportUpdateValidation, validate, reports.updateReportStatus);

adminRouter.get("/routes", adminRoutes.listRoutes);
adminRouter.get("/routes/:routeId", id("routeId"), adminRoutes.getRoute);
adminRouter.patch("/routes/:routeId", id("routeId"), v.adminRouteUpdateValidation, validate, adminRoutes.updateRoute);
adminRouter.delete("/routes/:routeId", id("routeId"), v.adminRouteDeleteValidation, validate, adminRoutes.deleteRoute);

adminRouter.get("/users", adminUsers.listUsers);
adminRouter.get("/users/:userId", id("userId"), adminUsers.getUser);
adminRouter.patch("/users/:userId", id("userId"), v.adminUserUpdateValidation, validate, adminUsers.updateUser);

adminRouter.get("/announcements/audience", announcements.previewAudience);
adminRouter.get("/announcements", announcements.listAnnouncements);
adminRouter.get("/announcements/:announcementId", id("announcementId"), announcements.getAnnouncement);
adminRouter.post("/announcements", v.announcementValidation, validate, announcements.createAnnouncement);

adminRouter.get("/audit-log", admin.listAuditLog);

// ==========================================
// /api/notifications  (in-app inbox + web push)
// ==========================================
const notificationRouter = Router();
notificationRouter.get("/vapid-public-key", notifications.getVapidPublicKey);
notificationRouter.use(protect);
notificationRouter.get("/", notifications.listNotifications);
notificationRouter.get("/unread-count", notifications.getUnreadCount);
notificationRouter.post("/read-all", notifications.markAllRead);
notificationRouter.patch("/:notificationId/read", id("notificationId"), notifications.markRead);
notificationRouter.post("/subscriptions", notifications.subscribe);
notificationRouter.delete("/subscriptions", notifications.unsubscribe);

// ==========================================
// MOUNT
// ==========================================
export const apiRouter = Router();
apiRouter.use("/auth", authRouter);
apiRouter.use("/routes", routeRouter);
apiRouter.use("/confirmations", confirmationRouter);
apiRouter.use("/reports", reportRouter);
apiRouter.use("/trips", tripRouter);
apiRouter.use("/users", userRouter);
apiRouter.use("/places", placesRouter);
apiRouter.use("/locations", locationsRouter);
apiRouter.use("/safety-points", safetyRouter);
apiRouter.use("/listings", listingRouter);
apiRouter.use("/reviews", reviewRouter);
apiRouter.use("/analytics", analyticsRouter);
apiRouter.use("/payments", paymentRouter);
apiRouter.use("/subscription", subscriptionRouter);
apiRouter.use("/admin", adminRouter);
apiRouter.use("/notifications", notificationRouter);

// The Paystack webhook needs the raw body for signature checks, so it is
// mounted in app.ts before the JSON parser.
export { paystackWebhook } from "../controllers/payment.controller";
