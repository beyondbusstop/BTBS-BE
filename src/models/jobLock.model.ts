import { Schema, model } from "mongoose";

// One document per background job. An instance runs a job only after
// atomically moving `lockedUntil` forward, so with several instances running
// each job still executes once per interval.
const jobLockSchema = new Schema(
    {
        _id: { type: String, required: true },
        lockedUntil: { type: Date, required: true },
        lastRunAt: { type: Date },
    },
    { versionKey: false }
);

export const JobLock = model("JobLock", jobLockSchema);
