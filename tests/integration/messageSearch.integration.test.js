import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { openTestDatabase, closeTestDatabase } from "./testDatabase.js";

test("message search treats patterns literally and bounds pagination", { skip: !process.env.TEST_MONGODB_URI && "TEST_MONGODB_URI is not configured" }, async () => {
    const owned = await openTestDatabase();
    try {
        process.env.ACCESS_TOKEN_SECRET = "isolated-message-search-test-secret";
        const { default: jwt } = await import("jsonwebtoken");
        const { default: app } = await import("../../src/app.js");
        const db = mongoose.connection.db;
        const [user, peer, outsider, group] = Array.from({ length: 4 }, () => new mongoose.Types.ObjectId());
        await db.collection("users").insertMany([user, peer, outsider].map((_id) => ({ _id, username: `test_${_id}`, email: `${_id}@invalid.invalid`, fullName: "Test", isActive: true, isVerified: true })));
        await db.collection("conversations").insertOne({ _id: group, type: "group", participants: [user, peer], createdBy: user, isActive: true });
        await db.collection("conversationmembers").insertOne({ conversation: group, user, role: "admin", isActive: true });
        await db.collection("messages").insertMany([{ conversation: group, sender: user, content: "literal .* marker", type: "text", isDeleted: false }, { conversation: group, sender: user, content: "unrelated text", type: "text", isDeleted: false }]);
        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
        try {
            const base = `http://127.0.0.1:${server.address().port}/api/v1/messages/${group}/search`;
            const request = (actor, params) => fetch(`${base}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${jwt.sign({ _id: String(actor), purpose: "access" }, process.env.ACCESS_TOKEN_SECRET, { jwtid: `test-${actor}`, expiresIn: "5m" })}` } });
            const response = await request(user, { query: ".*" });
            assert.equal(response.status, 200);
            assert.deepEqual((await response.json()).data.messages.map((item) => item.content), ["literal .* marker"]);
            assert.equal((await request(user, { query: "x".repeat(101) })).status, 400);
            assert.equal((await request(user, { query: "test", page: "10001" })).status, 400);
            assert.equal((await request(outsider, { query: ".*" })).status, 403);
        } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
    } finally { await closeTestDatabase(owned); }
});
