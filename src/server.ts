import http from "node:http";
import { env } from "./config/env";
import { connectDB, disconnectDB } from "./config/db";
import { closeRedis } from "./config/redis";
import { logger } from "./lib/logger";
import { createApp } from "./app";
import { initSockets, closeSockets } from "./sockets/trips";
import { startJobs, stopJobs } from "./jobs";
import { verifyEmailProvider } from "./lib/email";
import { startKeepAlive, stopKeepAlive } from "./lib/keepAlive";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const main = async () => {
    // Connect before accepting traffic so the first requests don't fail
    await connectDB();

    const app = createApp();
    const server = http.createServer(app);

    // Must exceed the proxy's idle timeout, or the proxy can reuse a socket
    // the server just closed (sporadic 502s under load)
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;

    initSockets(server);

    server.listen(env.port, "0.0.0.0", () => {
        logger.info({ port: env.port, env: env.nodeEnv }, "Server listening");
    });

    if (env.runJobs) startJobs();
    startKeepAlive();
    void verifyEmailProvider();

    let shuttingDown = false;

    const shutdown = async (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info({ signal }, "Shutting down gracefully");

        const forceExit = setTimeout(() => {
            logger.error("Forced shutdown after timeout");
            process.exit(1);
        }, SHUTDOWN_TIMEOUT_MS);
        forceExit.unref();

        stopJobs();
        stopKeepAlive();
        // Closes sockets and the HTTP server (in-flight requests finish first)
        await closeSockets();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await Promise.allSettled([disconnectDB(), closeRedis()]);

        logger.info("Shutdown complete");
        process.exit(0);
    };

    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
};

process.on("unhandledRejection", (reason) => {
    logger.error({ err: reason }, "Unhandled promise rejection");
});

process.on("uncaughtException", (error) => {
    logger.fatal({ err: error }, "Uncaught exception, exiting");
    process.exit(1);
});

main().catch((error: unknown) => {
    logger.fatal({ err: error }, "Failed to start server");
    process.exit(1);
});
