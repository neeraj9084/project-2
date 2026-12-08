import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileTypeFromFile } from "file-type";
import { isAnimated } from "../middlewares/profileImage.middleware.js";
import { ApiError } from "../utils/ApiError.js";

const run = promisify(execFile);
const videoTypes = { ".mp4": ["video/mp4", "mov"], ".mov": ["video/quicktime", "mov"], ".webm": ["video/webm", "matroska"], ".mkv": ["video/x-matroska", "matroska"] };
const imageTypes = { ".jpg": ["image/jpeg", "mjpeg"], ".jpeg": ["image/jpeg", "mjpeg"], ".png": ["image/png", "png"], ".webp": ["image/webp", "webp"] };
const codecs = new Set(["h264", "hevc", "vp8", "vp9", "av1", "mpeg4"]);
let active = 0;
const fraction = (value) => { const match = /^(\d+)\/(\d+)$/.exec(value || ""); return match && Number(match[2]) ? Number(match[1]) / Number(match[2]) : NaN; };
const inputArgs = (format, file) => ["-protocol_whitelist", "file,pipe", "-f", format, ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", file];

const validateVideoContent = async ({ video, thumbnail, signal, inspect = run }) => {
    if (active >= 2) throw new ApiError(503, "Media validation capacity reached");
    active++;
    try {
        const options = { timeout: 10000, maxBuffer: 65536, windowsHide: true, signal };
        let format;
        if (video) {
            const rule = videoTypes[path.extname(video.originalname || "").toLowerCase()];
            const detected = await fileTypeFromFile(video.path);
            if (!rule || video.mimetype !== rule[0] || detected?.mime !== rule[0]) throw new Error("Invalid video identity");
            format = rule[1];
            const probe = await inspect("ffprobe", ["-v", "error", "-max_alloc", "67108864", ...inputArgs(format, video.path),
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate", "-of", "json"], options);
            const metadata = JSON.parse(probe.stdout), streams = metadata.streams;
            const duration = Number(metadata.format?.duration);
            if (!Array.isArray(streams) || streams.length < 1 || streams.length > 8 || !Number.isFinite(duration) || duration <= 0 || duration > 7200) throw new Error("Invalid video duration or streams");
            const videos = streams.filter((item) => item.codec_type === "video");
            if (videos.length !== 1 || streams.some((item) => !["video", "audio"].includes(item.codec_type))) throw new Error("Unsupported streams");
            const stream = videos[0], rate = fraction(stream.avg_frame_rate), declaredRate = fraction(stream.r_frame_rate);
            if (!codecs.has(stream.codec_name) || !Number.isInteger(stream.width) || !Number.isInteger(stream.height) || stream.width < 1 || stream.height < 1 ||
                stream.width > 3840 || stream.height > 2160 || stream.width * stream.height > 8294400 || !Number.isFinite(rate) || rate <= 0 || rate > 60 || !Number.isFinite(declaredRate) || declaredRate <= 0 || declaredRate > 60) throw new Error("Unsupported video stream");
            await inspect("ffmpeg", ["-v", "error", "-xerror", "-max_alloc", "67108864", "-threads", "1", ...inputArgs(format, video.path), "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-"], options);
        }
        if (thumbnail) {
            const rule = imageTypes[path.extname(thumbnail.originalname || "").toLowerCase()];
            if (!rule || thumbnail.mimetype !== rule[0] || (await fileTypeFromFile(thumbnail.path))?.mime !== rule[0] || isAnimated(await fs.readFile(thumbnail.path), rule[0])) throw new Error("Invalid thumbnail");
            const args = ["-protocol_whitelist", "file,pipe", "-f", "image2pipe", "-c:v", rule[1], "-i", thumbnail.path];
            const probe = await inspect("ffprobe", ["-v", "error", "-max_alloc", "67108864", ...args, "-show_entries", "stream=width,height,codec_name", "-of", "json"], options);
            const stream = JSON.parse(probe.stdout).streams?.[0];
            if (!stream || stream.codec_name !== rule[1] || !Number.isInteger(stream.width) || !Number.isInteger(stream.height) || stream.width < 1 || stream.height < 1 || stream.width > 4096 || stream.height > 4096 || stream.width * stream.height > 16000000) throw new Error("Invalid thumbnail dimensions");
            await inspect("ffmpeg", ["-v", "error", "-xerror", "-max_alloc", "67108864", "-threads", "1", ...args, "-frames:v", "1", "-f", "null", "-"], options);
        }
        return format;
    } catch { throw new ApiError(400, "Invalid or unsupported video or thumbnail"); }
    finally { active--; }
};
export { validateVideoContent, inputArgs };
