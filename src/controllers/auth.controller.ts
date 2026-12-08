import type { Request, Response } from "express";
import bcrypt from "bcrypt";
import { User, type UserDocument, type UserRole } from "../models/user.model";
import { Business } from "../models/business.model";
import { badRequest, forbidden, notFound, tooManyRequests } from "../lib/errors";
import { currentUser } from "../lib/request";
import { generateOtp, hashOtp, otpMatches, MAX_OTP_ATTEMPTS, OTP_TTL_MINUTES } from "../lib/otp";
import { queueEmail } from "../lib/email";
import { otpEmail, passwordChangedEmail } from "../emails/templates";
import { uploadImage } from "../config/cloudinary";
import { forgetAuthUser, isSuspended, signToken, SUSPENDED_MESSAGE } from "../middleware/auth";
import { TRIAL_DAYS } from "../lib/paystack";
import { addDays, formatLagosTime } from "../lib/time";

const BCRYPT_ROUNDS = 10;

// Compared against when an email is unknown, so login takes the same time
// whether or not the account exists (no user enumeration by timing).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("btbs-dummy-password", BCRYPT_ROUNDS);

const normaliseEmail = (value: unknown): string => String(value ?? "").trim().toLowerCase();

const sendRegistrationOtp = (email: string, name: string | null | undefined, otp: string) =>
    queueEmail(email, otpEmail({ name, otp, minutesValid: OTP_TTL_MINUTES, purpose: "register" }));

const duplicateAccountMessage = (existingRole: string, requestedRole: UserRole): string => {
    if (existingRole === requestedRole) {
        return requestedRole === "business" ? "Business already exists" : "User already exists";
    }
    return existingRole === "business"
        ? "An account with this email already exists as a business. Please use a different email or contact support."
        : "An account with this email already exists as a commuter. Please use a different email or contact support.";
};

// ==========================================
// REGISTER
// ==========================================

export const registerCommuter = async (req: Request, res: Response) => {
    const email = normaliseEmail(req.body.email);
    const fullName = String(req.body.fullName).trim();

    const existing = await User.findOne({ email }).select("role").lean();
    if (existing) throw badRequest(duplicateAccountMessage(existing.role ?? "commuter", "commuter"));

    const { otp, expiresAt } = generateOtp();

    const user = await User.create({
        fullName,
        email,
        password: await bcrypt.hash(req.body.password, BCRYPT_ROUNDS),
        role: "commuter",
        otp: hashOtp(otp),
        otpExpiry: expiresAt,
        isVerified: false,
    });

    sendRegistrationOtp(email, fullName, otp);

    res.status(201).json({
        message: "User registered successfully. OTP email sent.",
        user: { id: user._id, fullName: user.fullName, email: user.email, role: user.role },
    });
};

export const registerBusiness = async (req: Request, res: Response) => {
    const email = normaliseEmail(req.body.email);
    const businessName = String(req.body.businessName).trim();
    const category = String(req.body.category).trim();

    const existing = await User.findOne({ email }).select("role").lean();
    if (existing) throw badRequest(duplicateAccountMessage(existing.role ?? "commuter", "business"));

    const { otp, expiresAt } = generateOtp();

    const user = await User.create({
        businessName,
        email,
        password: await bcrypt.hash(req.body.password, BCRYPT_ROUNDS),
        category,
        role: "business",
        otp: hashOtp(otp),
        otpExpiry: expiresAt,
    });

    // 1-week free Boosted Placement trial starts at registration
    const now = new Date();
    let business;
    try {
        business = await Business.create({
            ownerId: user._id,
            businessName,
            category,
            trialStartDate: now,
            trialEndDate: addDays(now, TRIAL_DAYS),
            subscriptionStatus: "trial",
        });
    } catch (error) {
        // Don't leave a vendor login without its business profile
        await User.deleteOne({ _id: user._id });
        throw error;
    }

    sendRegistrationOtp(email, businessName, otp);

    res.status(201).json({
        success: true,
        message: "Business registered successfully. OTP sent.",
        user: {
            id: business._id,
            businessName: business.businessName,
            email: user.email,
            category: business.category,
            subscriptionStatus: business.subscriptionStatus,
            trialEndDate: business.trialEndDate,
        },
    });
};

// ==========================================
// LOGIN
// ==========================================

export const loginUser = async (req: Request, res: Response) => {
    const email = normaliseEmail(req.body.email);
    const expectedRole = req.body.expectedRole as "commuter" | "business" | undefined;

    const user = await User.findOne({ email }).select("+password");

    const passwordOk = await bcrypt.compare(String(req.body.password), user?.password ?? DUMMY_PASSWORD_HASH);

    if (!user || !passwordOk) throw badRequest("Invalid credentials");
    if (isSuspended(user)) throw forbidden(SUSPENDED_MESSAGE);

    if (expectedRole && user.role !== expectedRole && !(user.role === "admin" && expectedRole === "commuter")) {
        throw forbidden(
            expectedRole === "commuter"
                ? "This account is registered as a vendor. Please use the vendor login."
                : "This account is registered as a commuter. Please use the commuter login."
        );
    }

    if (!user.isVerified) throw forbidden("Please verify your email address before logging in");

    res.status(200).json({
        message: "Login successful",
        user: {
            id: user._id,
            fullName: user.fullName,
            businessName: user.businessName,
            email: user.email,
            role: user.role,
            token: signToken(user._id, user.role as UserRole),
        },
    });
};

export const profile = (req: Request, res: Response) => {
    res.status(200).json({ success: true, data: currentUser(req) });
};

// ==========================================
// EMAIL VERIFICATION
// ==========================================

const checkOtp = async (
    user: UserDocument,
    candidate: unknown,
    fields: { hash: "otp" | "resetPasswordOtp"; expiry: "otpExpiry" | "resetPasswordOtpExpiry"; attempts: "otpAttempts" | "resetPasswordOtpAttempts" },
    messages: { missing: string; expired: string }
): Promise<void> => {
    if (!user[fields.hash]) throw badRequest(messages.missing);

    if ((user[fields.attempts] ?? 0) >= MAX_OTP_ATTEMPTS) {
        throw tooManyRequests("Too many incorrect attempts. Please request a new OTP.");
    }

    if (!otpMatches(candidate, user[fields.hash])) {
        await User.updateOne({ _id: user._id }, { $inc: { [fields.attempts]: 1 } });
        throw badRequest("Invalid OTP");
    }

    const expiry = user[fields.expiry];
    if (!expiry || expiry < new Date()) throw badRequest(messages.expired);
};

export const verifyOtp = async (req: Request, res: Response) => {
    const user = await User.findOne({ email: normaliseEmail(req.body.email) }).select("+otp +otpExpiry +otpAttempts");

    if (!user) throw notFound("User not found");
    if (user.isVerified) throw badRequest("User already verified");

    await checkOtp(
        user,
        req.body.otp,
        { hash: "otp", expiry: "otpExpiry", attempts: "otpAttempts" },
        { missing: "Invalid OTP", expired: "OTP expired" }
    );

    await User.updateOne(
        { _id: user._id },
        { $set: { isVerified: true }, $unset: { otp: 1, otpExpiry: 1, otpAttempts: 1 } }
    );
    forgetAuthUser(user._id);

    res.status(200).json({ success: true, message: "Account verified successfully" });
};

export const resendOtp = async (req: Request, res: Response) => {
    const email = normaliseEmail(req.body.email);
    const user = await User.findOne({ email }).select("isVerified fullName businessName");

    if (!user) throw notFound("User not found");
    if (user.isVerified) throw badRequest("Account already verified");

    const { otp, expiresAt } = generateOtp();
    await User.updateOne({ _id: user._id }, { $set: { otp: hashOtp(otp), otpExpiry: expiresAt, otpAttempts: 0 } });

    sendRegistrationOtp(email, user.fullName ?? user.businessName, otp);

    res.status(200).json({ message: "OTP resent successfully" });
};

// ==========================================
// PASSWORD RESET
// ==========================================

export const forgotPassword = async (req: Request, res: Response) => {
    const email = normaliseEmail(req.body.email);
    const user = await User.findOne({ email }).select("fullName businessName");

    // Same response whether or not the account exists (no email enumeration)
    if (user) {
        const { otp, expiresAt } = generateOtp();
        await User.updateOne(
            { _id: user._id },
            { $set: { resetPasswordOtp: hashOtp(otp), resetPasswordOtpExpiry: expiresAt, resetPasswordOtpAttempts: 0 } }
        );
        queueEmail(
            email,
            otpEmail({ name: user.fullName ?? user.businessName, otp, minutesValid: OTP_TTL_MINUTES, purpose: "reset" })
        );
    }

    res.status(200).json({ success: true, message: "If the email exists, a password reset OTP has been sent." });
};

const findForReset = async (emailInput: unknown) => {
    const user = await User.findOne({ email: normaliseEmail(emailInput) }).select(
        "+resetPasswordOtp +resetPasswordOtpExpiry +resetPasswordOtpAttempts"
    );
    if (!user) throw badRequest("Invalid email or OTP");
    return user;
};

export const verifyResetOtp = async (req: Request, res: Response) => {
    const user = await findForReset(req.body.email);

    await checkOtp(
        user,
        req.body.otp,
        { hash: "resetPasswordOtp", expiry: "resetPasswordOtpExpiry", attempts: "resetPasswordOtpAttempts" },
        { missing: "No password reset request found", expired: "OTP has expired" }
    );

    res.status(200).json({ success: true, message: "OTP verified successfully. You can now reset your password." });
};

export const resetPassword = async (req: Request, res: Response) => {
    const user = await findForReset(req.body.email);

    await checkOtp(
        user,
        req.body.otp,
        { hash: "resetPasswordOtp", expiry: "resetPasswordOtpExpiry", attempts: "resetPasswordOtpAttempts" },
        {
            missing: "No password reset request found. Please request a new OTP.",
            expired: "OTP has expired. Please request a new OTP.",
        }
    );

    await User.updateOne(
        { _id: user._id },
        {
            $set: { password: await bcrypt.hash(String(req.body.newPassword), BCRYPT_ROUNDS) },
            $unset: { resetPasswordOtp: 1, resetPasswordOtpExpiry: 1, resetPasswordOtpAttempts: 1 },
        }
    );
    forgetAuthUser(user._id);

    queueEmail(
        user.email,
        passwordChangedEmail({ name: user.fullName ?? user.businessName, changedAt: formatLagosTime(new Date()) })
    );

    res.status(200).json({ success: true, message: "Password reset successfully" });
};

// ==========================================
// PROFILE
// ==========================================

const optionalText = (value: unknown, label: string): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim()) {
        throw badRequest(`${label} must be a valid non-empty string`);
    }
    return value.trim();
};

export const updateProfile = async (req: Request, res: Response) => {
    const authUser = currentUser(req);
    const user = await User.findById(authUser._id);
    if (!user) throw notFound("User not found");

    if (user.role === "business") {
        const { businessName, category, businessAddress } = req.body;

        if (businessName === undefined && category === undefined && businessAddress === undefined) {
            throw badRequest("No profile fields provided for update");
        }

        const name = optionalText(businessName, "Business name");
        const cat = optionalText(category, "Business category");

        if (businessAddress !== undefined && businessAddress !== null && typeof businessAddress !== "string") {
            throw badRequest("Business address must be a string");
        }

        if (name !== undefined) user.businessName = name;
        if (cat !== undefined) user.category = cat;
        if (businessAddress !== undefined) {
            user.businessAddress = businessAddress === null ? undefined : businessAddress.trim();
        }

        await user.save();

        await Business.updateOne(
            { ownerId: user._id },
            {
                $set: {
                    ...(name !== undefined && { businessName: name }),
                    ...(cat !== undefined && { category: cat }),
                    ...(businessAddress !== undefined && { businessAddress: user.businessAddress }),
                },
            }
        );

        forgetAuthUser(user._id);

        res.status(200).json({
            success: true,
            message: "Business profile updated successfully",
            user: {
                id: user._id,
                businessName: user.businessName,
                category: user.category,
                businessAddress: user.businessAddress ?? null,
                email: user.email,
                role: user.role,
            },
        });
        return;
    }

    if (user.role === "commuter") {
        if (req.body.fullName === undefined) throw badRequest("No profile fields provided for update");

        user.fullName = optionalText(req.body.fullName, "Full name")!;
        await user.save();
        forgetAuthUser(user._id);

        res.status(200).json({
            success: true,
            message: "Profile updated successfully",
            user: { id: user._id, fullName: user.fullName, email: user.email, role: user.role },
        });
        return;
    }

    throw forbidden("Profile update is not available for this account");
};

export const uploadProfilePicture = async (req: Request, res: Response) => {
    const authUser = currentUser(req);
    if (!req.file) throw badRequest("Profile picture is required");

    const url = await uploadImage(req.file.buffer, "btbs/profile-pictures");

    const user = await User.findByIdAndUpdate(authUser._id, { $set: { profilePicture: url } }, { returnDocument: "after" });
    if (!user) throw notFound("User not found");
    forgetAuthUser(user._id);

    res.status(200).json({
        success: true,
        message: "Profile picture updated successfully",
        profilePicture: user.profilePicture,
        user: {
            id: user._id,
            fullName: user.fullName,
            businessName: user.businessName,
            email: user.email,
            category: user.category,
            businessAddress: user.businessAddress ?? null,
            role: user.role,
            profilePicture: user.profilePicture,
        },
    });
};
