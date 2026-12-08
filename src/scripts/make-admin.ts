// Grants the admin role to an existing, verified account.
// Usage: npm run make-admin -- someone@example.com

import mongoose from "mongoose";
import { connectDB } from "../config/db";
import { User } from "../models/user.model";

const main = async () => {
    const email = process.argv[2]?.trim().toLowerCase();
    if (!email) {
        console.error("Usage: npm run make-admin -- <email>");
        process.exit(1);
    }

    await connectDB();

    const user = await User.findOneAndUpdate({ email }, { $set: { role: "admin" } }, { returnDocument: "after" });
    console.log(user ? `${email} is now an admin. Sign in on the admin portal (or the app login).` : `No account found for ${email}`);

    await mongoose.disconnect();
};

main().catch(async (error) => {
    console.error(error);
    await mongoose.disconnect();
    process.exit(1);
});
