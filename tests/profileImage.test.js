import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import express from "express";
import { profileImageUpload } from "../src/middlewares/profileImage.middleware.js";

test("profile image validation bounds content and removes temporary files", async () => {
    const app = express(); let accepted = 0;
    app.post("/", profileImageUpload("avatar"), (req, res) => { accepted++; res.sendStatus(req.headers["x-fail"] ? 500 : 200); });
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).end());
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    try {
        const image = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=2x2", "-frames:v", "1", "-threads", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
        const send = (data, mime = "image/png", filename = "test.png", headers = {}) => { const form = new FormData();
            form.set("avatar", new Blob([data], { type: mime }), filename); return fetch(`http://127.0.0.1:${server.address().port}/`, { method: "POST", headers, body: form }); };
        const large = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=4098x2", "-frames:v", "1", "-threads", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
        assert.equal((await send(image)).status, 200);
        assert.equal((await send(image, "image/png", "test.png", { "x-fail": "1" })).status, 500);
        assert.equal((await send(Buffer.from("not an image"))).status, 400);
        assert.equal((await send(image.subarray(0, 30))).status, 400);
        assert.equal((await send(large)).status, 400);
        assert.equal((await send(image, "image/jpeg")).status, 400);
        assert.equal((await send(image, "image/png", "test.jpg")).status, 400);
        assert.equal((await send(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
        assert.equal(accepted, 2);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual((await fs.readdir("public/temp")).filter((name) => name.startsWith("profile-")), []);
    } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
