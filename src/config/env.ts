// Centralised, validated environment configuration.
// Import `env` instead of reading process.env directly so missing config fails
// fast at boot rather than at the first request that needs it.

const required = (name: string): string => {
    const value = process.env[name]?.trim();
    if (!value) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
};

const optional = (name: string): string | undefined => {
    const value = process.env[name]?.trim();
    return value ? value : undefined;
};

const integer = (name: string, fallback: number): number => {
    const raw = optional(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value)) {
        throw new Error(`Environment variable ${name} must be an integer`);
    }
    return value;
};

const list = (name: string, fallback: string[]): string[] => {
    const raw = optional(name);
    if (!raw) return fallback;
    return raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
};

const nodeEnv = optional("NODE_ENV") ?? "development";

export const env = {
    nodeEnv,
    isProduction: nodeEnv === "production",
    port: integer("PORT", 5000),
    logLevel: optional("LOG_LEVEL") ?? "info",

    // Number of proxies in front of the app (Pxxl/Render/etc. = 1). Needed so
    // req.ip is the real client IP for rate limiting.
    trustProxy: integer("TRUST_PROXY", 1),

    mongoUri: required("MONGO_URI"),
    mongoMaxPoolSize: integer("MONGO_MAX_POOL_SIZE", 50),

    jwtSecret: required("JWT_SECRET"),
    jwtExpiresIn: optional("JWT_EXPIRES_IN") ?? "1d",

    corsOrigins: list("CORS_ORIGINS", [
        "http://localhost:5173",
        "http://localhost:3000",
        "https://beyondthebusstop.vercel.app",
    ]),
    frontendUrl: (optional("FRONTEND_URL") ?? "https://beyondthebusstop.vercel.app").replace(/\/+$/, ""),

    // Optional. When set, cache, rate limits and Socket.IO rooms are shared
    // across every running instance (required to run more than one instance).
    redisUrl: optional("REDIS_URL"),

    // Background jobs (subscription expiry, confidence decay, stale trips).
    // A Mongo lock makes them safe to leave on in every instance.
    runJobs: optional("RUN_JOBS") !== "false",

    // Keep-alive: the free Render plan sleeps after 15 min without inbound
    // traffic. The server pings its own public /health every few minutes so it
    // never goes idle. Render sets RENDER_EXTERNAL_URL itself; KEEPALIVE_URL
    // overrides it. Unset both (e.g. locally) and no ping runs.
    keepAliveUrl: (optional("KEEPALIVE_URL") ?? optional("RENDER_EXTERNAL_URL"))?.replace(/\/+$/, ""),
    keepAliveIntervalMs: integer("KEEPALIVE_INTERVAL_MS", 3 * 60_000),

    // Maps provider: "osm" (free OpenStreetMap services, the default) or
    // "google" (needs GOOGLE_MAPS_API_KEY). Switching needs no code change.
    mapsProvider: (optional("MAPS_PROVIDER") ?? "osm").toLowerCase() === "google" ? ("google" as const) : ("osm" as const),
    googleMapsApiKey: optional("GOOGLE_MAPS_API_KEY"),
    osm: {
        // Public endpoints by default; point these at a hosted or self-hosted
        // instance (e.g. Geoapify/Stadia/your own server) before heavy traffic.
        photonUrl: (optional("OSM_PHOTON_URL") ?? "https://photon.komoot.io").replace(/\/+$/, ""),
        nominatimUrl: (optional("OSM_NOMINATIM_URL") ?? "https://nominatim.openstreetmap.org").replace(/\/+$/, ""),
        overpassUrl: optional("OSM_OVERPASS_URL") ?? "https://overpass-api.de/api/interpreter",
        osrmUrl: (optional("OSM_OSRM_URL") ?? "https://router.project-osrm.org").replace(/\/+$/, ""),
        // OSM services require an identifying User-Agent
        userAgent: optional("OSM_USER_AGENT") ?? "BeyondTheBusStop/1.0 (+https://beyondthebusstop.vercel.app)",
        // Optional. When set, nearby essentials come from Geoapify Places (OSM
        // data, keyed, free tier 3,000 credits/day) before falling back to the
        // public Overpass and Photon servers, which often refuse cloud hosts.
        geoapifyApiKey: optional("GEOAPIFY_API_KEY"),
    },

    brevo: {
        apiKey: optional("BREVO_API_KEY"),
        senderEmail: optional("BREVO_SENDER_EMAIL"),
        senderName: optional("BREVO_SENDER_NAME") ?? "Beyond the Bus Stop",
    },

    // Resend (HTTP API, works on Render's free plan). Preferred when set.
    // RESEND_FROM must be on a domain verified in Resend, e.g.
    // "Beyond the Bus Stop <noreply@yourdomain.com>". Without a verified
    // domain Resend only delivers to your own Resend account's email.
    resend: {
        apiKey: optional("RESEND_API_KEY"),
        from: optional("RESEND_FROM") ?? "Beyond the Bus Stop <onboarding@resend.dev>",
    },

    // SMTP (e.g. Gmail with an App Password). Used when Brevo is not set.
    // Note: Render's free tier blocks outbound SMTP ports; use Brevo there.
    smtp: {
        host: optional("SMTP_HOST"),
        port: integer("SMTP_PORT", 465),
        user: optional("SMTP_USER"),
        pass: optional("SMTP_PASS"),
        from: optional("SMTP_FROM"),
    },

    // Web push. Generate a key pair once with: npx web-push generate-vapid-keys
    // Without keys, notifications still appear in the in-app inbox.
    webPush: {
        publicKey: optional("VAPID_PUBLIC_KEY"),
        privateKey: optional("VAPID_PRIVATE_KEY"),
        subject: optional("VAPID_SUBJECT") ?? "https://beyondthebusstop.vercel.app",
    },

    paystack: {
        secretKey: optional("PAYSTACK_SECRET_KEY"),
        callbackUrl: optional("PAYSTACK_CALLBACK_URL"),
    },

    cloudinary: {
        cloudName: optional("CLOUDINARY_CLOUD_NAME"),
        apiKey: optional("CLOUDINARY_API_KEY"),
        apiSecret: optional("CLOUDINARY_API_SECRET"),
    },
} as const;
