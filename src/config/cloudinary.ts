import { v2 as cloudinary, type UploadApiResponse } from "cloudinary";
import { env } from "./env";
import { serviceUnavailable } from "../lib/errors";

cloudinary.config({
    cloud_name: env.cloudinary.cloudName,
    api_key: env.cloudinary.apiKey,
    api_secret: env.cloudinary.apiSecret,
    secure: true,
});

/** Streams an in-memory image buffer to Cloudinary and resolves its HTTPS URL. */
export const uploadImage = (buffer: Buffer, folder: string): Promise<string> => {
    if (!env.cloudinary.cloudName || !env.cloudinary.apiKey || !env.cloudinary.apiSecret) {
        return Promise.reject(serviceUnavailable("Image uploads are not configured"));
    }

    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            { folder, resource_type: "image" },
            (error, result?: UploadApiResponse) => {
                if (error || !result) {
                    reject(error ?? new Error("Cloudinary returned no result"));
                    return;
                }
                resolve(result.secure_url);
            }
        );

        stream.end(buffer);
    });
};
