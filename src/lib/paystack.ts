import axios from "axios";
import { env } from "../config/env";

export const paystack = axios.create({
    baseURL: "https://api.paystack.co",
    timeout: 15_000,
    headers: {
        Authorization: `Bearer ${env.paystack.secretKey ?? ""}`,
        "Content-Type": "application/json",
    },
});

export interface PaystackTransaction {
    status: string;
    amount: number;
    currency: string;
    reference: string;
}

// Boosted Placement pricing (MVP: ₦1,500/week after a 1-week free trial).
// Amounts are in kobo.
export const PLANS = {
    weekly: { amount: 150_000, durationDays: 7 },
    monthly: { amount: 550_000, durationDays: 30 },
} as const;

export type PlanName = keyof typeof PLANS;

export const isPlanName = (value: unknown): value is PlanName =>
    typeof value === "string" && Object.hasOwn(PLANS, value);

export const TRIAL_DAYS = 7;
