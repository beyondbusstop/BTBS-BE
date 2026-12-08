import Redis from "ioredis";
import { env } from "./env";
import { logger } from "../lib/logger";

let client: Redis | null = null;

/**
 * Shared Redis client, or null when REDIS_URL is not configured.
 * Everything that uses Redis falls back to in-process memory without it,
 * which is fine for a single instance.
 */
export const getRedis = (): Redis | null => {
    if (!env.redisUrl) return null;

    if (!client) {
        // Commands issued while (re)connecting are queued briefly and fail after
        // two retries. The cache skips Redis entirely unless it is ready, and
        // rate limiting lets requests through on store errors, so a Redis
        // outage degrades the app instead of taking it down.
        client = new Redis(env.redisUrl, { maxRetriesPerRequest: 2 });

        let lastErrorLog = 0;
        client.on("error", (error) => {
            // Avoid flooding logs while Redis is reconnecting
            if (Date.now() - lastErrorLog > 30_000) {
                lastErrorLog = Date.now();
                logger.error({ err: error }, "Redis error");
            }
        });
        client.on("ready", () => logger.info("Redis connected"));
    }

    return client;
};

export const isRedisReady = (): boolean => client?.status === "ready";

export const closeRedis = async (): Promise<void> => {
    if (client) {
        await client.quit().catch(() => undefined);
        client = null;
    }
};
