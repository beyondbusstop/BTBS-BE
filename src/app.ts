import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import { pinoHttp } from "pino-http";
import { env } from "./config/env";
import { isDbReady } from "./config/db";
import { isRedisReady } from "./config/redis";
import { logger } from "./lib/logger";
import { apiLimiter } from "./middleware/rateLimit";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { apiRouter, paystackWebhook } from "./routes";
import { maps } from "./services/maps";

const { version } = JSON.parse(readFileSync(path.join(__dirname, "..", "package.json"), "utf8")) as { version: string };

export const createApp = () => {
    const app = express();

    // Behind Pxxl/Render's proxy: trust X-Forwarded-For so req.ip is the client
    app.set("trust proxy", env.trustProxy);
    app.disable("x-powered-by");

    app.use(helmet());
    app.use(compression());
    app.use(cors({ origin: env.corsOrigins, credentials: true }));

    app.use(
        pinoHttp({
            logger,
            autoLogging: { ignore: (req) => req.url === "/health" },
            customLogLevel: (_req, res, error) => {
                if (error || res.statusCode >= 500) return "error";
                if (res.statusCode >= 400) return "warn";
                return "info";
            },
            serializers: {
                req: (req) => ({ method: req.method, url: req.url }),
                res: (res) => ({ statusCode: res.statusCode }),
            },
        })
    );

    // Health check for the platform's load balancer: no auth, no rate limit
    app.get("/health", (_req, res) => {
        const healthy = isDbReady();
        res.status(healthy ? 200 : 503).json({
            status: healthy ? "ok" : "degraded",
            db: healthy,
            redis: env.redisUrl ? isRedisReady() : "not configured",
            uptimeSeconds: Math.round(process.uptime()),
        });
    });

    app.get("/", (_req, res) => {
        res.json({
            name: "Beyond the Bus Stop API",
            version,
            baseUrl: "/api",
            mapsProvider: maps.providerName,
            health: "/health",
        });
    });

    // Paystack signs the raw bytes, so this route must see the unparsed body
    app.post("/api/webhooks/paystack", express.raw({ type: "*/*", limit: "100kb" }), paystackWebhook);

    app.use(express.json({ limit: "100kb" }));
    app.use("/api", apiLimiter, apiRouter);

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
};
