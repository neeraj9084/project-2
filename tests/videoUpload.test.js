import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { execFileSync } from "node:child_process";
import { videoUpload, MAX_THUMBNAIL_BYTES } from "../src/middlewares/videoUpload.middleware.js";
import { compressVideo } from "../src/utils/ffmpeg.js";

test("video temporary uploads are private, bounded and removed on failure", async () => {
    const app = express();
    app.use(express.static("public"));
    app.post("/upload", videoUpload([{ name: "videoFile", maxCount: 1 }, { name: "thumbnail", maxCount: 1 }]), (req, res) => {
        res.status(400).json({ file: req.files.videoFile[0].path, dir: req.videoTempDir });
    });
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).end());
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const fixture = path.join(os.tmpdir(), `video-validation-${Date.now()}-${process.pid}.mp4`);
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=1", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", fixture]);
        const data = await fs.readFile(fixture); await fs.unlink(fixture);
        const form = new FormData(); form.set("videoFile", new Blob([data], { type: "video/mp4" }), "test.mp4");
        const response = await fetch(`${base}/upload`, { method: "POST", body: form });
        assert.equal(response.status, 400);
        const body = await response.json();
        assert.equal(path.dirname(body.dir), os.tmpdir());
        assert.equal((await fetch(`${base}/temp/${path.basename(body.file)}`)).status, 404);
        for (let attempt = 0; attempt < 30; attempt++) {
            try { await fs.access(body.dir); await new Promise((resolve) => setTimeout(resolve, 100)); }
            catch (error) { if (error.code === "ENOENT") break; throw error; }
        }
        await assert.rejects(fs.access(body.dir), { code: "ENOENT" });
        const oversize = new FormData(); oversize.set("thumbnail", new Blob([Buffer.alloc(MAX_THUMBNAIL_BYTES + 1)], { type: "image/png" }), "test.png");
        assert.equal((await fetch(`${base}/upload`, { method: "POST", body: oversize })).status, 413);
    } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("FFmpeg timeout kills the child and releases capacity only on exit", async () => {
    let killed = false;
    const fakeSpawn = () => {
        const child = new EventEmitter(); child.pid = 42; child.stderr = { resume() {} };
        child.kill = () => { killed = true; setImmediate(() => child.emit("close", null)); return true; };
        return child;
    };
    assert.equal(await compressVideo("input", "output", { spawnProcess: fakeSpawn, timeoutMs: 10 }), null);
    assert.equal(killed, true);
});

test("FFmpeg capacity stays occupied until killed children close", async () => {
    const children = [];
    const fakeSpawn = () => {
        const child = new EventEmitter(); child.pid = 43; child.stderr = { resume() {} };
        child.kill = () => true; children.push(child); return child;
    };
    const first = compressVideo("a", "a-out", { spawnProcess: fakeSpawn, timeoutMs: 10 });
    const second = compressVideo("b", "b-out", { spawnProcess: fakeSpawn, timeoutMs: 10 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await compressVideo("c", "c-out", { spawnProcess: fakeSpawn }), null);
    assert.equal(children.length, 2);
    children.forEach((child) => child.emit("close", null));
    assert.deepEqual(await Promise.all([first, second]), [null, null]);
});

test("interrupted multipart uploads remove their temporary directory", async () => {
    const initial = new Set((await fs.readdir(os.tmpdir())).filter((name) => name.startsWith("video-upload-")));
    const app = express();
    app.post("/upload", videoUpload([{ name: "videoFile", maxCount: 1 }]), (_req, res) => res.sendStatus(200));
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    try {
        const request = http.request({ host: "127.0.0.1", port: server.address().port, path: "/upload", method: "POST",
            headers: { "content-type": "multipart/form-data; boundary=synthetic", "content-length": "100000" } });
        request.on("error", () => {});
        request.write("--synthetic\r\nContent-Disposition: form-data; name=\"videoFile\"; filename=\"x.mp4\"\r\nContent-Type: video/mp4\r\n\r\npartial");
        await new Promise((resolve) => setTimeout(resolve, 200));
        request.destroy();
        for (let i = 0; i < 50; i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            if (!(await fs.readdir(os.tmpdir())).some((name) => name.startsWith("video-upload-") && !initial.has(name))) return;
        }
        assert.fail("interrupted upload left a temporary directory");
    } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
