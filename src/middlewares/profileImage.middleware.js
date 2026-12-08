import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import multer from "multer";
import { fileTypeFromFile } from "file-type";
import { ApiError } from "../utils/ApiError.js";

const run = promisify(execFile);
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16_000_000;
const allowed = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
let processing = 0;
let uploads = 0;

const remove = async (file) => {
    if (!file?.path) return;
    try { await fs.unlink(file.path); } catch (error) { if (error.code !== "ENOENT") console.error("Failed to remove temporary profile image"); }
};

const isAnimated = (data, mime) => {
    if (mime === "image/png") {
        for (let offset = 8; offset + 12 <= data.length;) {
            const size = data.readUInt32BE(offset), end = offset + size + 12;
            if (end > data.length) throw new Error("Truncated PNG");
            if (data.toString("ascii", offset + 4, offset + 8) === "acTL") return true;
            offset = end;
        }
    }
    if (mime === "image/webp") {
        for (let offset = 12; offset + 8 <= data.length;) {
            const size = data.readUInt32LE(offset + 4), end = offset + 8 + size + (size % 2);
            if (end > data.length) throw new Error("Truncated WebP");
            if (["ANIM", "ANMF"].includes(data.toString("ascii", offset, offset + 4))) return true;
            offset = end;
        }
    }
    return false;
};

// Keep decoding bounded across concurrent requests. Reject rather than queue
// unbounded temporary files while decoder capacity is exhausted.
const profileImageUpload = (field) => {
    const parser = multer({ storage: multer.diskStorage({ destination: "./public/temp",
        filename: (_req, _file, cb) => cb(null, `profile-${crypto.randomUUID()}`) }),
        limits: { fileSize: MAX_BYTES, files: 1, fields: 4, fieldSize: 8192, parts: 5 } }).single(field);
    return (req, res, next) => {
        const length = req.headers["content-length"];
        if (req.is("multipart/form-data") && (!length || !/^\d+$/.test(length))) return next(new ApiError(411, "Content-Length is required"));
        if (length && Number(length) > MAX_BYTES + 65536) return next(new ApiError(413, "Image request too large"));
        if (uploads >= 4) return next(new ApiError(503, "Image upload busy; retry later"));
        uploads++;
        let released = false;
        const release = () => { if (!released) { released = true; uploads--; } };
        res.once("finish", release);
        res.once("close", release);
        parser(req, res, async (error) => {
            if (error) { await remove(req.file); return next(new ApiError(error.code === "LIMIT_FILE_SIZE" ? 413 : 400, "Invalid image upload")); }
            const file = req.file;
            if (!file) return next();
            try {
                const name = file.originalname;
                if (!name || name.length > 200 || /[\/\\\x00-\x1f\x7f]/.test(name)) throw new ApiError(400, "Invalid image filename");
                const mime = allowed[path.extname(name).toLowerCase()];
                if (!mime || file.mimetype !== mime || (await fileTypeFromFile(file.path))?.mime !== mime) throw new ApiError(400, "Image content does not match its type");
                if (processing >= 2) throw new ApiError(503, "Image validation busy; retry later");
                processing++;
                try {
                    if (isAnimated(await fs.readFile(file.path), mime)) throw new Error("Animated image");
                    const options = { timeout: 5000, maxBuffer: 32768, windowsHide: true };
                    const result = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name", "-of", "json", file.path], options);
                    const stream = JSON.parse(result.stdout).streams?.[0];
                    const expected = { "image/jpeg": "mjpeg", "image/png": "png", "image/webp": "webp" }[mime];
                    if (!stream || stream.codec_name !== expected || !Number.isInteger(stream.width) || !Number.isInteger(stream.height) ||
                        stream.width < 1 || stream.height < 1 || stream.width > MAX_DIMENSION || stream.height > MAX_DIMENSION || stream.width * stream.height > MAX_PIXELS) throw new Error("Invalid image dimensions");
                    await run("ffmpeg", ["-v", "error", "-xerror", "-max_alloc", "67108864", "-threads", "1", "-i", file.path, "-frames:v", "1", "-f", "null", "-"], options);
                } catch { throw new ApiError(400, "Malformed image or invalid dimensions"); }
                finally { processing--; }
                let cleaned = false;
                const cleanup = () => { if (!cleaned) { cleaned = true; void remove(file); } };
                res.once("finish", cleanup);
                res.once("close", cleanup);
                next();
            } catch (validationError) { await remove(file); next(validationError); }
        });
    };
};
export { profileImageUpload, isAnimated, MAX_BYTES, MAX_DIMENSION, MAX_PIXELS };
