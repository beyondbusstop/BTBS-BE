import { env } from "../config/env";
import { logger } from "./logger";

const PING_TIMEOUT_MS = 30_000;

let timer: NodeJS.Timeout | undefined;

/**
 * Pings this server's public /health on an interval. The request goes out
 * through the host's proxy and back in, so it counts as inbound traffic and
 * keeps a free Render instance from sleeping. No-op without a public URL.
 */
export const startKeepAlive = (): void => {
    const base = env.keepAliveUrl;
    if (!base || timer) return;

    const url = `${base}/health`;
    const ping = async () => {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
            if (!res.ok) logger.warn({ status: res.status }, "Keep-alive ping got a non-OK status");
        } catch (error) {
            logger.warn({ err: error }, "Keep-alive ping failed");
        }
    };

    timer = setInterval(() => void ping(), env.keepAliveIntervalMs);
    timer.unref();
    logger.info({ url, intervalMs: env.keepAliveIntervalMs }, "Keep-alive ping started");
};

export const stopKeepAlive = (): void => {
    if (timer) clearInterval(timer);
    timer = undefined;
};
