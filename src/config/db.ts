import mongoose from "mongoose";
import { env } from "./env";
import { logger } from "../lib/logger";

mongoose.set("strictQuery", true);

export const connectDB = async (): Promise<void> => {
    mongoose.connection.on("disconnected", () => logger.warn("MongoDB disconnected"));
    mongoose.connection.on("reconnected", () => logger.info("MongoDB reconnected"));
    mongoose.connection.on("error", (error) => logger.error({ err: error }, "MongoDB error"));

    await mongoose.connect(env.mongoUri, {
        // Connection pool per instance. Each request holds a connection only for
        // the duration of a query, so 50 comfortably serves thousands of req/s.
        maxPoolSize: env.mongoMaxPoolSize,
        minPoolSize: 5,
        serverSelectionTimeoutMS: 10_000,
        socketTimeoutMS: 45_000,
    });

    logger.info("MongoDB connected");
};

export const isDbReady = (): boolean => mongoose.connection.readyState === 1;

export const disconnectDB = async (): Promise<void> => {
    await mongoose.disconnect();
};
