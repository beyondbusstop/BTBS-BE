import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";

const paymentSchema = new Schema(
    {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
        reference: { type: String, required: true, unique: true },
        amount: { type: Number, required: true }, // kobo
        currency: { type: String, default: "NGN" },
        plan: { type: String, enum: ["weekly", "monthly"], required: true },
        status: { type: String, enum: ["pending", "success", "failed"], default: "pending" },
        paidAt: { type: Date },
        subscriptionStartDate: { type: Date },
        subscriptionEndDate: { type: Date },
    },
    { timestamps: true }
);

paymentSchema.index({ businessId: 1, createdAt: -1 });
paymentSchema.index({ status: 1, paidAt: -1 });

export type PaymentFields = InferSchemaType<typeof paymentSchema>;
export type PaymentDocument = HydratedDocument<PaymentFields>;

export const Payment = model("Payment", paymentSchema);
