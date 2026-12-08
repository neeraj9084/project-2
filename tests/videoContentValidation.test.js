import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { validateVideoContent } from "../src/services/videoContentValidation.service.js";

test("video content validation rejects spoofed, malformed, audio-only and unsafe metadata", async () => {
    const base = path.join(os.tmpdir(), `video-validation-test-${crypto.randomUUID()}`);
    const videoPath = `${base}.mp4`, audioPath = `${base}-audio.mp4`, imagePath = `${base}.png`, largePath = `${base}-large.png`;
    try {
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=1", "-t", "1", "-c:v", "libx264", "-y", videoPath]);
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=1000", "-t", "1", "-c:a", "aac", "-y", audioPath]);
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=2x2", "-frames:v", "1", "-threads", "1", "-y", imagePath]);
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=4098x2", "-frames:v", "1", "-threads", "1", "-y", largePath]);
        const video = { path: videoPath, originalname: "video.mp4", mimetype: "video/mp4" };
        const thumbnail = { path: imagePath, originalname: "image.png", mimetype: "image/png" };
        assert.equal(await validateVideoContent({ video, thumbnail }), "mov");
        await assert.rejects(validateVideoContent({ video: { ...video, mimetype: "video/webm" } }), /Invalid or unsupported/);
        await assert.rejects(validateVideoContent({ video: { ...video, originalname: "video.mkv", mimetype: "video/x-matroska" } }), /Invalid or unsupported/);
        await assert.rejects(validateVideoContent({ video: { ...video, path: audioPath } }), /Invalid or unsupported/);
        await assert.rejects(validateVideoContent({ thumbnail: { ...thumbnail, originalname: "image.jpg", mimetype: "image/jpeg" } }), /Invalid or unsupported/);
        await assert.rejects(validateVideoContent({ thumbnail: { ...thumbnail, path: largePath } }), /Invalid or unsupported/);
        const metadata = { format: { duration: "1" }, streams: [{ codec_type: "video", codec_name: "h264", width: 32, height: 32, avg_frame_rate: "1/1", r_frame_rate: "1/1" }] };
        for (const change of [{ format: { duration: "7201" } }, { streams: [{ ...metadata.streams[0], width: 4000 }] },
            { streams: [{ ...metadata.streams[0], avg_frame_rate: "120/1" }] }, { streams: [{ ...metadata.streams[0], codec_name: "unsupported" }] },
            { streams: [metadata.streams[0], ...Array.from({ length: 8 }, () => ({ codec_type: "audio" }))] }]) {
            await assert.rejects(validateVideoContent({ video, inspect: async () => ({ stdout: JSON.stringify({ ...metadata, ...change }) }) }), /Invalid or unsupported/);
        }
        await assert.rejects(validateVideoContent({ video, inspect: async () => { throw new Error("synthetic timeout"); } }), /Invalid or unsupported/);
        const fullVideo = await fs.readFile(videoPath);
        await fs.writeFile(videoPath, fullVideo.subarray(0, Math.min(64, fullVideo.length)));
        await assert.rejects(validateVideoContent({ video }), /Invalid or unsupported/);
        await fs.writeFile(videoPath, Buffer.from("not a video"));
        await assert.rejects(validateVideoContent({ video }), /Invalid or unsupported/);
    } finally { await Promise.all([videoPath, audioPath, imagePath, largePath].map((file) => fs.unlink(file).catch(() => {}))); }
});
