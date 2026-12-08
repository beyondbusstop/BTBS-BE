import crypto from "node:crypto";
import type { Request, Response } from "express";
import { AxiosError } from "axios";
import { Payment } from "../models/payment.model";
import { Business } from "../models/business.model";
import { AppError, badRequest, notFound, serviceUnavailable } from "../lib/errors";
import { currentUser, param } from "../lib/request";
import { paystack, PLANS, type PaystackTransaction, type PlanName } from "../lib/paystack";
import { logger } from "../lib/logger";
import { env } from "../config/env";
import {
    applySuccessfulPayment,
    refreshSubscriptionStatus,
    subscriptionSummary,
} from "../services/subscription.service";

const paystackFailure = (error: unknown, fallback: string): AppError => {
    const message = (error as AxiosError<{ message?: string }>).response?.data?.message;
    logger.error({ err: error, paystackMessage: message }, fallback);
    return new AppError(502, message ?? fallback);
};

// ==========================================
// INITIALIZE PAYMENT (Paystack checkout)
// ==========================================

export const initializePayment = async (req: Request, res: Response) => {
    const user = currentUser(req);
    if (!env.paystack.secretKey) throw serviceUnavailable("Payments are not configured");

    const plan = req.body.plan as PlanName;
    const selectedPlan = PLANS[plan];

    const business = await Business.findOne({ ownerId: user._id }).select("_id").lean();
    if (!business) throw notFound("Business account not found");

    const reference = `BTBS_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;

    const payment = await Payment.create({
        userId: user._id,
        businessId: business._id,
        reference,
        amount: selectedPlan.amount,
        currency: "NGN",
        plan,
        status: "pending",
    });

    let checkout: { authorization_url: string; access_code: string };
    try {
        const { data } = await paystack.post("/transaction/initialize", {
            email: user.email,
            amount: selectedPlan.amount,
            currency: "NGN",
            reference,
            callback_url: env.paystack.callbackUrl,
            metadata: { plan, businessId: String(business._id) },
        });
        checkout = data.data;
    } catch (error) {
        await Payment.updateOne({ _id: payment._id }, { $set: { status: "failed" } });
        throw paystackFailure(error, "Error initializing payment");
    }

    res.status(200).json({
        success: true,
        message: "Payment initialized successfully",
        payment: {
            id: payment._id,
            reference,
            plan,
            amount: selectedPlan.amount,
            amountInNaira: selectedPlan.amount / 100,
        },
        authorizationUrl: checkout.authorization_url,
        accessCode: checkout.access_code,
    });
};

// ==========================================
// VERIFY PAYMENT
// ==========================================

export const verifyPayment = async (req: Request, res: Response) => {
    const user = currentUser(req);
    const reference = param(req, "reference");

    const payment = await Payment.findOne({ reference, userId: user._id });
    if (!payment) throw notFound("Payment record not found");

    const respondActivated = async (message: string) => {
        const latest = await Payment.findById(payment._id).lean();
        res.status(200).json({
            success: true,
            message,
            subscription: {
                plan: latest?.plan,
                amount: (latest?.amount ?? 0) / 100,
                startDate: latest?.subscriptionStartDate,
                endDate: latest?.subscriptionEndDate,
                status: "active",
            },
            payment: latest,
        });
    };

    // The webhook may already have applied it
    if (payment.status === "success") {
        await respondActivated("Payment already verified");
        return;
    }

    let transaction: PaystackTransaction;
    try {
        const { data } = await paystack.get(`/transaction/verify/${encodeURIComponent(reference)}`);
        transaction = data.data;
    } catch (error) {
        throw paystackFailure(error, "Error verifying payment");
    }

    if (transaction.status !== "success" || transaction.amount !== payment.amount || transaction.currency !== "NGN") {
        // "abandoned"/"ongoing" can still complete later; only a definite failure is final
        if (transaction.status === "failed" || transaction.amount !== payment.amount) {
            await Payment.updateOne({ _id: payment._id, status: "pending" }, { $set: { status: "failed" } });
        }
        throw badRequest(`Payment was not successful (status: ${transaction.status})`);
    }

    const applied = await applySuccessfulPayment(payment);
    await respondActivated(applied ? "Payment verified and premium activated" : "Payment already verified");
};

// ==========================================
// PAYSTACK WEBHOOK
// ==========================================

export const paystackWebhook = async (req: Request, res: Response) => {
    const signature = req.headers["x-paystack-signature"];
    const rawBody = req.body as Buffer;

    if (!env.paystack.secretKey || typeof signature !== "string" || !Buffer.isBuffer(rawBody)) {
        res.status(401).json({ success: false, message: "Missing Paystack signature" });
        return;
    }

    const expected = crypto.createHmac("sha512", env.paystack.secretKey).update(rawBody).digest("hex");
    const valid =
        expected.length === signature.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));

    if (!valid) {
        res.status(401).json({ success: false, message: "Invalid Paystack signature" });
        return;
    }

    const event = JSON.parse(rawBody.toString("utf8")) as { event: string; data: PaystackTransaction };

    // Acknowledge everything we don't act on so Paystack stops retrying
    if (event.event !== "charge.success") {
        res.sendStatus(200);
        return;
    }

    const payment = await Payment.findOne({ reference: event.data.reference });

    if (!payment) {
        logger.warn({ reference: event.data.reference }, "Webhook for unknown payment");
    } else if (event.data.amount !== payment.amount) {
        logger.warn({ reference: payment.reference }, "Webhook amount mismatch");
        await Payment.updateOne({ _id: payment._id, status: { $ne: "success" } }, { $set: { status: "failed" } });
    } else {
        await applySuccessfulPayment(payment);
    }

    res.sendStatus(200);
};

// ==========================================
// SUBSCRIPTION STATUS
// ==========================================

export const getSubscriptionStatus = async (req: Request, res: Response) => {
    const business = await Business.findOne({ ownerId: currentUser(req)._id });
    if (!business) throw notFound("Business account not found");

    await refreshSubscriptionStatus(business);

    res.status(200).json({ success: true, subscription: subscriptionSummary(business) });
};
