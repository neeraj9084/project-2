import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import multer from "multer";
import { fileFilter } from "./multer.middleware.js";
import { ApiError } from "../utils/ApiError.js";
import { validateVideoContent } from "../services/videoContentValidation.service.js";

const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_VIDEO_BYTES + MAX_THUMBNAIL_BYTES + 128 * 1024;
const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;
let activeUploads = 0;
const parser = multer({ storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.videoTempDir),
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
}), fileFilter, limits: { fileSize: MAX_VIDEO_BYTES, files: 2, fields: 10, fieldSize: 8192, parts: 12 } });

const videoUpload = (fields) => async (req, res, next) => {
    const length = req.headers["content-length"];
    if (req.is("multipart/form-data") && (!length || !/^\d+$/.test(length))) return next(new ApiError(411, "Content-Length is required"));
    if (length && (!Number.isSafeInteger(Number(length)) || Number(length) > MAX_REQUEST_BYTES)) return next(new ApiError(413, "Video upload is too large"));
    if (activeUploads >= 4) return next(new ApiError(503, "Video upload capacity reached"));
    activeUploads++;
    let directory;
    try {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "video-upload-"));
        await fs.chmod(directory, 0o700);
    } catch (error) { if (directory) await fs.rmdir(directory).catch(() => {}); activeUploads--; return next(error); }
    req.videoTempDir = directory;
    const controller = new AbortController();
    req.videoUploadSignal = controller.signal;
    let cleaning;
    const cleanup = () => {
        if (!cleaning) cleaning = (async () => {
            for (let attempt = 0; attempt < 30; attempt++) {
                try {
                    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
                        if (!entry.isFile()) throw new Error("Unexpected temporary entry");
                        await fs.unlink(path.join(directory, entry.name)).catch((error) => { if (error.code !== "ENOENT") throw error; });
                    }
                    await fs.rmdir(directory);
                    return;
                } catch (error) {
                    if (error.code === "ENOENT") return;
                    if (attempt === 29) throw error;
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
            }
        })().catch((error) => { if (error.code !== "ENOENT") console.error("Failed to remove video temporary files"); });
        return cleaning;
    };
    let released = false;
    let uploadTimer;
    const release = () => { if (!released) { released = true; clearTimeout(uploadTimer); activeUploads--; } };
    const interrupted = () => { if (!res.writableFinished) controller.abort(); release(); void cleanup(); };
    req.once("aborted", interrupted);
    res.once("close", interrupted);
    res.once("finish", () => { release(); void cleanup(); });
    uploadTimer = setTimeout(() => { controller.abort(); req.destroy(); release(); void cleanup(); }, UPLOAD_TIMEOUT_MS);
    if (req.aborted || res.destroyed) { interrupted(); return; }
    parser.fields(fields)(req, res, async (error) => {
        clearTimeout(uploadTimer);
        if (error) { await cleanup(); return next(new ApiError(error.code === "LIMIT_FILE_SIZE" ? 413 : 400, "Invalid video upload")); }
        if (req.files?.thumbnail?.[0]?.size > MAX_THUMBNAIL_BYTES) { await cleanup(); return next(new ApiError(413, "Thumbnail is too large")); }
        if (controller.signal.aborted) { await cleanup(); return; }
        try {
            req.videoInputFormat = await validateVideoContent({ video: req.files?.videoFile?.[0], thumbnail: req.files?.thumbnail?.[0], signal: controller.signal });
            if (controller.signal.aborted) { await cleanup(); return; }
            next();
        } catch (validationError) { await cleanup(); next(validationError); }
    });
};
export { videoUpload, MAX_VIDEO_BYTES, MAX_THUMBNAIL_BYTES, MAX_REQUEST_BYTES };
