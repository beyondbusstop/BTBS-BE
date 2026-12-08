import { LRUCache } from "lru-cache";
import { getRedis, isRedisReady } from "../config/redis";
import { logger } from "./logger";

// Two-tier cache:
//   1. In-process LRU — zero network cost, absorbs hot keys on each instance.
//   2. Redis (optional) — shared between instances so an expensive result
//      (e.g. a paid Google API call) is computed once for the whole fleet.
// Concurrent misses for the same key share one in-flight load ("single flight"),
// so a burst of identical requests triggers a single upstream call.

const memory = new LRUCache<string, { value: unknown }>({
    max: 10_000,
    ttlAutopurge: false,
});

const inFlight = new Map<string, Promise<unknown>>();

const REDIS_PREFIX = "btbs:cache:";

export const cached = async <T>(
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>
): Promise<T> => {
    const hit = memory.get(key);
    if (hit) return hit.value as T;

    const pending = inFlight.get(key);
    if (pending) return pending as Promise<T>;

    const load = (async () => {
        const redis = getRedis();

        if (redis && isRedisReady()) {
            try {
                const raw = await redis.get(REDIS_PREFIX + key);
                if (raw !== null) {
                    const value = JSON.parse(raw) as T;
                    memory.set(key, { value }, { ttl: ttlSeconds * 1000 });
                    return value;
                }
            } catch (error) {
                logger.warn({ err: error, key }, "Cache read failed");
            }
        }

        const value = await loader();

        if (value !== undefined) {
            memory.set(key, { value }, { ttl: ttlSeconds * 1000 });

            if (redis && isRedisReady()) {
                redis
                    .set(REDIS_PREFIX + key, JSON.stringify(value), "EX", ttlSeconds)
                    .catch((error) => logger.warn({ err: error, key }, "Cache write failed"));
            }
        }

        return value;
    })();

    inFlight.set(key, load);

    try {
        return await load;
    } finally {
        inFlight.delete(key);
    }
};

export const invalidate = async (...keys: string[]): Promise<void> => {
    for (const key of keys) memory.delete(key);

    const redis = getRedis();
    if (redis && isRedisReady() && keys.length > 0) {
        await redis.del(...keys.map((key) => REDIS_PREFIX + key)).catch(() => undefined);
    }
};

/** Rounds a coordinate so nearby requests share a cache entry (3 dp ≈ 110 m). */
export const roundCoord = (value: number, decimals = 3): string => value.toFixed(decimals);
