import pino from "pino";
import { env } from "../config/env";

const canPrettyPrint = (): boolean => {
    if (env.isProduction || !process.stdout.isTTY) return false;
    try {
        require.resolve("pino-pretty");
        return true;
    } catch {
        return false;
    }
};

// Structured JSON logs in production (cheap to write, easy to search);
// human-readable output when developing locally.
export const logger = pino({
    level: env.logLevel,
    redact: {
        paths: [
            "req.headers.authorization",
            "req.headers.cookie",
            "*.password",
            "*.newPassword",
            "*.otp",
            "*.token",
        ],
        remove: true,
    },
    ...(canPrettyPrint() && {
        transport: {
            target: "pino-pretty",
            options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" },
        },
    }),
});
