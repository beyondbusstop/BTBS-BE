// HTML email templates. Every interpolated value goes through escapeHtml.
// Table-based layout with inline styles so Gmail, Outlook and Apple Mail
// render the same. Colours match the app's tokens (src/index.css).

import { env } from "../config/env";

export interface EmailContent {
    subject: string;
    text: string;
    html: string;
}

const escapeHtml = (value: unknown): string =>
    String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const C = {
    ink: "#111827",
    inkSoft: "#374151",
    inkMuted: "#6b7280",
    inkFaint: "#9ca3af",
    surface: "#f6f7f9",
    line: "#e5e7eb",
    brand: "#00a996",
    brandDark: "#0a6b5c",
    brandTint: "#e6f6f4",
    accent: "#ffc72c",
};

const FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// Must be a public URL: email clients can't load images from localhost.
const LOGO_URL = process.env.EMAIL_LOGO_URL?.trim() || "https://beyondthebusstop.vercel.app/btbs.png";

const heading = (text: string) =>
    `<h1 style="margin:0 0 12px;font-family:${FONT};font-size:24px;line-height:32px;font-weight:700;color:${C.ink};letter-spacing:-0.3px;">${escapeHtml(text)}</h1>`;

const paragraph = (html: string, extra = "") =>
    `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:24px;color:${C.inkSoft};${extra}">${html}</p>`;

const small = (html: string) =>
    `<p style="margin:0;font-family:${FONT};font-size:14px;line-height:22px;color:${C.inkMuted};">${html}</p>`;

const button = (label: string, href: string) => `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
  <tr>
    <td style="border-radius:999px;background:${C.ink};">
      <a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(label)}</a>
    </td>
  </tr>
</table>`;

const layout = (params: { title: string; preheader: string; body: string; footerNote: string }): string => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light only" />
  <title>${escapeHtml(params.title)}</title>
  <style>
    @media (max-width: 600px) {
      .card { padding: 28px 20px !important; }
      .otp { font-size: 30px !important; letter-spacing: 8px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${C.surface};-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(params.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.surface};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
          <tr>
            <td class="card" style="background:#ffffff;border:1px solid ${C.line};border-radius:16px;padding:32px 36px 40px;">
              <img src="${escapeHtml(LOGO_URL)}" width="112" alt="Beyond the Bus Stop" style="display:block;width:112px;height:auto;border:0;margin:0 0 28px;" />
              ${params.body}
            </td>
          </tr>
          <tr>
            <td style="padding:24px 4px 0;">
              <p style="margin:0 0 6px;font-family:${FONT};font-size:13px;line-height:20px;color:${C.inkMuted};">${params.footerNote}</p>
              <p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.inkFaint};">Beyond the Bus Stop &middot; Fair fares for every Lagos commute &middot; <a href="${escapeHtml(env.frontendUrl)}" style="color:${C.inkFaint};text-decoration:underline;">beyondthebusstop</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

const firstName = (name?: string | null) => (name ? name.trim().split(/\s+/)[0] : "");

export const otpEmail = (params: {
    name?: string | null;
    otp: string;
    minutesValid: number;
    purpose: "register" | "reset";
}): EmailContent => {
    const isRegister = params.purpose === "register";
    const first = firstName(params.name);
    const greeting = first ? `Hi ${first},` : "Hi there,";
    const title = isRegister ? "Confirm your email" : "Reset your password";
    const intro = isRegister
        ? "Enter this code in the app to finish creating your account."
        : "Enter this code in the app to choose a new password.";
    const subject = isRegister
        ? `${params.otp} is your BTBS verification code`
        : `${params.otp} is your BTBS password reset code`;

    const text = `${greeting}

${intro}

${params.otp}

This code expires in ${params.minutesValid} minutes. If you didn't ask for it, you can ignore this email. Your account is safe.

Beyond the Bus Stop`;

    const body = `
      ${heading(title)}
      ${paragraph(escapeHtml(greeting), "margin-bottom:8px;")}
      ${paragraph(escapeHtml(intro))}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
        <tr>
          <td align="center" style="background:${C.surface};border:1px solid ${C.line};border-radius:12px;padding:24px 12px;">
            <div class="otp" style="font-family:'SF Mono',SFMono-Regular,Menlo,Consolas,monospace;font-size:36px;line-height:44px;font-weight:700;letter-spacing:12px;color:${C.ink};padding-left:12px;">${escapeHtml(params.otp)}</div>
            <div style="margin-top:8px;font-family:${FONT};font-size:13px;line-height:18px;color:${C.inkMuted};">Expires in ${params.minutesValid} minutes</div>
          </td>
        </tr>
      </table>
      ${small("Never share this code. BTBS will never ask for it by phone, text or chat.")}`;

    return {
        subject,
        text,
        html: layout({
            title: subject,
            preheader: `Your code is ${params.otp}. It expires in ${params.minutesValid} minutes.`,
            body,
            footerNote: "You're receiving this because someone used this email address on Beyond the Bus Stop. If that wasn't you, ignore this email.",
        }),
    };
};

export const passwordChangedEmail = (params: { name?: string | null; changedAt?: string } = {}): EmailContent => {
    const subject = "Your BTBS password was changed";
    const first = firstName(params.name);
    const greeting = first ? `Hi ${first},` : "Hi there,";
    const when = params.changedAt ? ` on ${params.changedAt}` : "";
    const loginUrl = `${env.frontendUrl}/auth/login`;

    const text = `${greeting}

The password for your Beyond the Bus Stop account was changed${when}.

If this was you, there's nothing else to do.
If it wasn't, reset your password now at ${loginUrl} (tap "Forgot password?") and contact support.

Beyond the Bus Stop`;

    const body = `
      ${heading("Your password was changed")}
      ${paragraph(escapeHtml(greeting), "margin-bottom:8px;")}
      ${paragraph(`The password for your Beyond the Bus Stop account was changed${escapeHtml(when)}.`)}
      ${paragraph("If this was you, there's nothing else to do.")}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
        <tr>
          <td style="background:#fff8e1;border-left:4px solid ${C.accent};border-radius:8px;padding:16px 18px;">
            <p style="margin:0;font-family:${FONT};font-size:15px;line-height:22px;color:${C.ink};"><strong>Wasn't you?</strong> Reset your password straight away using &ldquo;Forgot password?&rdquo; on the login page.</p>
          </td>
        </tr>
      </table>
      ${button("Go to login", loginUrl)}`;

    return {
        subject,
        text,
        html: layout({
            title: subject,
            preheader: "If this was you, there's nothing else to do.",
            body,
            footerNote: "We send this for your security whenever your password changes.",
        }),
    };
};

const VEHICLE_LABELS: Record<string, string> = { bus: "Danfo", brt: "BRT", keke: "Keke", taxi: "Taxi", train: "Train" };

export const tripShareEmail = (params: {
    contactName?: string | null;
    senderName: string;
    originName: string;
    destinationName: string;
    vehicleType: string;
    boardingPoint: string;
    dropOffPoint: string;
    fareLow: number;
    fareHigh: number;
    estimatedArrival?: string | null;
    shareUrl: string;
}): EmailContent => {
    const sender = params.senderName;
    const subject = `${sender} is on the way to ${params.destinationName}`;
    const first = firstName(params.contactName);
    const greeting = first ? `Hi ${first},` : "Hi there,";
    const vehicle = VEHICLE_LABELS[params.vehicleType] ?? params.vehicleType;
    const naira = (n: number) => `₦${Number(n).toLocaleString("en-NG")}`;
    const fare = params.fareLow === params.fareHigh ? naira(params.fareLow) : `${naira(params.fareLow)} – ${naira(params.fareHigh)}`;

    const text = `${greeting}

${sender} added you as a trusted contact and shared their trip with you.

${params.originName} → ${params.destinationName} by ${vehicle}
Boarding at: ${params.boardingPoint}
Getting off at: ${params.dropOffPoint}
Expected fare: ${fare}
${params.estimatedArrival ? `Expected arrival: around ${params.estimatedArrival}\n` : ""}
Follow the trip live: ${params.shareUrl}

Beyond the Bus Stop`;

    const row = (label: string, value: string, last = false) => `
        <tr>
          <td style="padding:12px 0;${last ? "" : `border-bottom:1px solid ${C.line};`}font-family:${FONT};font-size:14px;line-height:20px;color:${C.inkMuted};width:42%;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:12px 0;${last ? "" : `border-bottom:1px solid ${C.line};`}font-family:${FONT};font-size:15px;line-height:20px;color:${C.ink};font-weight:600;text-align:right;">${escapeHtml(value)}</td>
        </tr>`;

    const rows = [
        ["Boarding at", params.boardingPoint],
        ["Getting off at", params.dropOffPoint],
        ["Expected fare", fare],
        ...(params.estimatedArrival ? [["Expected arrival", `Around ${params.estimatedArrival}`]] : []),
    ];

    const body = `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">
        <tr>
          <td style="background:${C.brandTint};border-radius:999px;padding:6px 12px;font-family:${FONT};font-size:13px;font-weight:600;line-height:16px;color:${C.brandDark};">&#9679;&nbsp; Live trip</td>
        </tr>
      </table>
      ${heading(`${sender} shared a trip with you`)}
      ${paragraph(escapeHtml(greeting), "margin-bottom:8px;")}
      ${paragraph(`${escapeHtml(sender)} added you as a trusted contact. You can follow along on a live map until they arrive.`)}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;border:1px solid ${C.line};border-radius:12px;">
        <tr>
          <td style="padding:20px 20px 4px;">
            <p style="margin:0 0 2px;font-family:${FONT};font-size:13px;line-height:18px;color:${C.inkMuted};">${escapeHtml(vehicle)}</p>
            <p style="margin:0 0 8px;font-family:${FONT};font-size:18px;line-height:26px;font-weight:700;color:${C.ink};">${escapeHtml(params.originName)} <span style="color:${C.brand};">&rarr;</span> ${escapeHtml(params.destinationName)}</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              ${rows.map(([label, value], i) => row(label, value, i === rows.length - 1)).join("")}
            </table>
          </td>
        </tr>
      </table>
      ${button("Follow the trip live", params.shareUrl)}
      ${small(`Button not working? Copy this link: <a href="${escapeHtml(params.shareUrl)}" style="color:${C.brandDark};word-break:break-all;">${escapeHtml(params.shareUrl)}</a>`)}`;

    return {
        subject,
        text,
        html: layout({
            title: subject,
            preheader: `${params.originName} → ${params.destinationName} by ${vehicle}. Follow along live.`,
            body,
            footerNote: `You're receiving this because ${escapeHtml(sender)} listed you as a trusted contact on Beyond the Bus Stop.`,
        }),
    };
};
