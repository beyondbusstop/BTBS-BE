import axios from "axios";
import { BrevoClient } from "@getbrevo/brevo";
import nodemailer from "nodemailer";
import { env } from "../config/env";
import { logger } from "./logger";
import type { EmailContent } from "../emails/templates";

// Providers, in order of preference:
// 1. Resend (HTTP API, works on hosts that block SMTP ports, e.g. Render free)
// 2. Brevo (HTTP API)
// 3. SMTP (e.g. Gmail with an App Password)
// 4. Development only: print the email to the log
const resend = env.resend.apiKey
    ? axios.create({
          baseURL: "https://api.resend.com",
          timeout: 15_000,
          headers: { Authorization: `Bearer ${env.resend.apiKey}`, "Content-Type": "application/json" },
      })
    : null;

const brevo = !resend && env.brevo.apiKey && env.brevo.senderEmail ? new BrevoClient({ apiKey: env.brevo.apiKey }) : null;

const smtp =
    !resend && !brevo && env.smtp.host && env.smtp.user && env.smtp.pass
        ? nodemailer.createTransport({
              host: env.smtp.host,
              port: env.smtp.port,
              secure: env.smtp.port === 465,
              auth: { user: env.smtp.user, pass: env.smtp.pass },
              connectionTimeout: 10_000,
          })
        : null;

export const emailProvider = resend ? "resend" : brevo ? "brevo" : smtp ? "smtp" : env.isProduction ? "none" : "log";

const smtpFrom = () => {
    const address = env.smtp.from ?? env.smtp.user!;
    return address.includes("<") ? address : `"${env.brevo.senderName}" <${address}>`;
};

export const sendEmail = async (to: string, content: EmailContent): Promise<void> => {
    if (resend) {
        try {
            await resend.post("/emails", {
                from: env.resend.from,
                to: [to],
                subject: content.subject,
                html: content.html,
                text: content.text,
            });
        } catch (error) {
            // Surface Resend's own message (e.g. unverified domain) instead of a bare status code
            if (axios.isAxiosError(error) && error.response) {
                throw new Error(`Resend ${error.response.status}: ${JSON.stringify(error.response.data)}`);
            }
            throw error;
        }
        return;
    }

    if (brevo) {
        await brevo.transactionalEmails.sendTransacEmail({
            sender: { name: env.brevo.senderName, email: env.brevo.senderEmail! },
            to: [{ email: to }],
            subject: content.subject,
            textContent: content.text,
            htmlContent: content.html,
        });
        return;
    }

    if (smtp) {
        await smtp.sendMail({ from: smtpFrom(), to, subject: content.subject, text: content.text, html: content.html });
        return;
    }

    if (!env.isProduction) {
        // Local development without a provider: print the email so OTPs and
        // links can still be used. Never in production, where this would log secrets.
        logger.info({ to, subject: content.subject }, `Email (dev, not sent):\n${content.text}`);
        return;
    }

    logger.warn({ to, subject: content.subject }, "Email not sent: no email provider is configured");
};

/** Checks the SMTP login at boot so a bad App Password shows up immediately. */
export const verifyEmailProvider = async (): Promise<void> => {
    logger.info({ provider: emailProvider }, "Email provider");
    if (resend && env.resend.from.includes("@resend.dev")) {
        logger.warn("Resend is using its test sender: emails only reach your own Resend account. Verify a domain and set RESEND_FROM.");
    }
    if (!smtp) return;
    try {
        await smtp.verify();
        logger.info({ host: env.smtp.host, user: env.smtp.user }, "SMTP login OK");
    } catch (error) {
        logger.error({ err: error, host: env.smtp.host, port: env.smtp.port }, "SMTP login failed: emails will not send");
    }
};

/**
 * Sends without blocking the HTTP response. Failures are logged, never thrown,
 * so an email-provider outage can't crash the process or fail the request.
 */
export const queueEmail = (to: string, content: EmailContent): void => {
    sendEmail(to, content).catch((error: unknown) => {
        logger.error({ err: error, subject: content.subject }, "Email delivery failed");
    });
};
