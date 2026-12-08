import { Video } from "../models/video.model.js";
import { BlockedUser } from "../models/blockedUser.model.js";
import { ApiError } from "../utils/ApiError.js";

// Ordinary playback and interaction require a published, non-deleted video.
// Owner editing and administrative moderation retain their existing policies.
const requireAccessibleVideo = async (videoId, userId, { session } = {}) => {
    let query = Video.findOne({ _id: videoId, isPublished: true, isDeleted: { $ne: true } });
    if (session) query = query.session(session);
    const video = await query.lean();
    if (!video || !userId) throw new ApiError(404, "Video not found");
    let blocked = BlockedUser.exists({ $or: [{ blocker: userId, blockedUser: video.owner }, { blocker: video.owner, blockedUser: userId }] });
    if (session) blocked = blocked.session(session);
    if (await blocked) throw new ApiError(404, "Video not found");
    return video;
};
const blockedVideoOwners = async (userId) => {
    const blocks = await BlockedUser.find({ $or: [{ blocker: userId }, { blockedUser: userId }] }).select("blocker blockedUser").lean();
    return blocks.map((block) => String(block.blocker) === String(userId) ? block.blockedUser : block.blocker);
};
// Serialize with updates and tombstones of this video, so a transaction that
// saw an old published state must retry before it can commit a side effect.
const fenceAccessibleVideo = async (videoId, userId, { session } = {}) => {
    if (!session?.inTransaction()) throw new Error("An active transaction is required");
    const video = await requireAccessibleVideo(videoId, userId, { session });
    const result = await Video.updateOne({ _id: video._id, owner: video.owner, isPublished: true, isDeleted: { $ne: true } },
        { $inc: { accessFence: 1 } }, { session, timestamps: false });
    if (result.matchedCount !== 1) throw new ApiError(404, "Video not found");
    return video;
};
export { requireAccessibleVideo, blockedVideoOwners, fenceAccessibleVideo };
