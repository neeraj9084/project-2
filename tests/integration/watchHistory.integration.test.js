import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { openTestDatabase, closeTestDatabase } from "./testDatabase.js";

test("watch history excludes videos from blocked users", { skip: !process.env.TEST_MONGODB_URI && "TEST_MONGODB_URI is not configured" }, async () => {
    const owned = await openTestDatabase();
    try {
        process.env.ACCESS_TOKEN_SECRET = "isolated-watch-history-test-secret";
        const { default: jwt } = await import("jsonwebtoken");
        const { default: app } = await import("../../src/app.js");
        const db = mongoose.connection.db;
        const [user, blocked, visibleOwner, hiddenVideo, visibleVideo, unpublishedVideo] = Array.from({ length: 6 }, () => new mongoose.Types.ObjectId());
        await db.collection("users").insertOne({ _id: user, username: `test_${user}`, email: `${user}@invalid.invalid`, fullName: "Test", isActive: true, isVerified: true });
        await db.collection("blockedusers").insertOne({ blocker: user, blockedUser: blocked });
        await db.collection("videos").insertMany([{ _id: hiddenVideo, owner: blocked, title: "Hidden", isPublished: true, isDeleted: false }, { _id: visibleVideo, owner: visibleOwner, title: "Visible", isPublished: true, isDeleted: false }, { _id: unpublishedVideo, owner: visibleOwner, title: "Unpublished", videoFile: "private-url", isPublished: false, isDeleted: false }]);
        await db.collection("watchhistories").insertMany([{ user, video: hiddenVideo }, { user, video: visibleVideo }, { user, video: unpublishedVideo }]);
        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
        try {
            const token = jwt.sign({ _id: String(user), purpose: "access" }, process.env.ACCESS_TOKEN_SECRET, { jwtid: `test-${user}`, expiresIn: "5m" });
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/watch-history`, { headers: { authorization: `Bearer ${token}` } });
            assert.equal(response.status, 200);
            const body = await response.json();
            assert.deepEqual(body.data.map((item) => item.video._id), [String(visibleVideo)]);
            const conversation = new mongoose.Types.ObjectId();
            await db.collection("conversations").insertOne({ _id: conversation, type: "direct", isActive: true, participants: [user, blocked] });
            const shareResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/shares/video/${visibleVideo}/chat`, {
                method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                body: JSON.stringify({ conversationId: String(conversation) })
            });
            assert.equal(shareResponse.status, 403);
            assert.equal(await db.collection("messages").countDocuments({ conversation }), 0);
            const playlist = new mongoose.Types.ObjectId();
            await db.collection("playlists").insertOne({ _id: playlist, owner: user, name: "Test", isPublic: true, videos: [hiddenVideo, visibleVideo, unpublishedVideo] });
            const playlistResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/playlists/${playlist}`, { headers: { authorization: `Bearer ${token}` } });
            assert.equal(playlistResponse.status, 200);
            assert.deepEqual((await playlistResponse.json()).data.videos.map((item) => item._id), [String(visibleVideo)]);
            const addBlocked = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/playlists/${playlist}/videos/${hiddenVideo}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
            assert.equal(addBlocked.status, 404);
            const commentId = new mongoose.Types.ObjectId();
            await db.collection("comments").insertOne({ _id: commentId, video: unpublishedVideo, owner: visibleOwner, content: "Test", likes: [] });
            const commentLike = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/comments/${commentId}/like`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
            assert.equal(commentLike.status, 404);
            assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/comments/${commentId}`)).status, 401);
        } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
    } finally { await closeTestDatabase(owned); }
});
