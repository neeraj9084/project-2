import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { openTestDatabase, closeTestDatabase } from "./testDatabase.js";

test("video views require access and comment deletion preserves other users' replies", { skip: !process.env.TEST_MONGODB_URI && "TEST_MONGODB_URI is not configured" }, async () => {
    const owned = await openTestDatabase();
    try {
        process.env.ACCESS_TOKEN_SECRET = "isolated-video-engagement-test-secret";
        const { default: jwt } = await import("jsonwebtoken");
        const { default: app } = await import("../../src/app.js");
        const db = mongoose.connection.db;
        const [owner, viewer, author, video, comment, reply] = Array.from({ length: 6 }, () => new mongoose.Types.ObjectId());
        await db.collection("users").insertMany([owner, viewer, author].map((_id) => ({ _id, username: `test_${_id}`, email: `${_id}@invalid.invalid`, fullName: "Test", isActive: true, isVerified: true })));
        await db.collection("videos").insertOne({ _id: video, owner, title: "Test", isPublished: true, isDeleted: false, views: 0 });
        await db.collection("comments").insertMany([{ _id: comment, video, owner: author, content: "parent", likes: [] }, { _id: reply, video, owner: viewer, content: "reply", parentComment: comment, likes: [] }]);
        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
        try {
            const base = `http://127.0.0.1:${server.address().port}/api/v1`;
            const headers = (id) => ({ authorization: `Bearer ${jwt.sign({ _id: String(id), purpose: "access" }, process.env.ACCESS_TOKEN_SECRET, { jwtid: `test-${id}`, expiresIn: "5m" })}` });
            assert.equal((await fetch(`${base}/videos/${video}/views`, { method: "PATCH" })).status, 401);
            assert.equal((await fetch(`${base}/videos/${video}/views`, { method: "PATCH", headers: headers(viewer) })).status, 200);
            await db.collection("blockedusers").insertOne({ blocker: owner, blockedUser: viewer });
            assert.equal((await fetch(`${base}/videos/${video}/views`, { method: "PATCH", headers: headers(viewer) })).status, 404);
            assert.equal((await db.collection("videos").findOne({ _id: video })).views, 1);
            assert.equal((await fetch(`${base}/comments/${comment}`, { method: "DELETE", headers: headers(viewer) })).status, 404);
            assert.equal((await fetch(`${base}/comments/${comment}`, { method: "DELETE", headers: headers(author) })).status, 200);
            assert.equal((await db.collection("comments").findOne({ _id: comment })).content, "[deleted]");
            assert.equal((await db.collection("comments").findOne({ _id: reply })).content, "reply");
            const comments = await fetch(`${base}/comments/video/${video}`, { headers: headers(author) });
            assert.equal(comments.status, 200);
            const root = (await comments.json()).data.find((item) => item._id === String(comment));
            assert.equal(root.owner, null); assert.equal(root.replies[0]._id, String(reply));
            const { fenceAccessibleVideo } = await import("../../src/services/videoAccess.service.js");
            const stale = await mongoose.startSession();
            try {
                stale.startTransaction();
                await db.collection("videos").findOne({ _id: video }, { session: stale });
                await db.collection("videos").updateOne({ _id: video }, { $set: { isPublished: false } });
                await assert.rejects(fenceAccessibleVideo(video, author, { session: stale }), (error) => error.code === 112 || error.hasErrorLabel?.("TransientTransactionError"));
                await stale.abortTransaction();
                assert.equal((await db.collection("videos").findOne({ _id: video })).isPublished, false);
            } finally { await stale.endSession(); }
        } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
    } finally { await closeTestDatabase(owned); }
});
