import mongoose from "mongoose";

import { Share } from "../models/share.model.js";
import { Video } from "../models/video.model.js";

import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { isBlockedBetweenUsers } from "../utils/isBlockedBetweenUsers.js";
import { Message } from "../models/message.model.js";
import { Conversation } from "../models/conversation.model.js";
import { ConversationMember } from "../models/conversationMember.model.js";
import { verifiedAttachment } from "../services/messageAttachmentRegistry.service.js";
import { registerAssetReference } from "../services/cloudinaryAssetReference.service.js";
import { createThumbnailNotifications } from "../services/notificationThumbnailRegistry.service.js";
import { BlockedUser } from "../models/blockedUser.model.js";
import { requireAccessibleVideo } from "../services/videoAccess.service.js";

//====================== shareVideo ========================//

const shareVideo = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    const { shareType = "copy_link" } = req.body;

    if (!req.user?._id) {
        throw new ApiError(
            401,
            "Unauthorized request"
        );
    }

    if (!mongoose.isValidObjectId(videoId)) {
        throw new ApiError(
            400,
            "Invalid video ID"
        );
    }

    const allowedShareTypes = [
        "copy_link",
        "chat",
        "whatsapp",
        "facebook",
        "instagram",
        "telegram",
        "twitter",
        "other"
    ];

    if (!allowedShareTypes.includes(shareType)) {
        throw new ApiError(
            400,
            "Invalid share type"
        );
    }

    if (shareType === "chat") {
        throw new ApiError(
            400,
            "Use shareVideoToChat API for chat sharing"
        );
    }

    const video = await Video.findOne({
        _id: videoId,
        isPublished: true
    })
        .select(
            "_id owner title thumbnail isPublished"
        )
        .lean();

    if (!video) {
        throw new ApiError(
            404,
            "Video not found"
        );
    }

    const blocked = await isBlockedBetweenUsers(
        req.user._id,
        video.owner
    );

    if (blocked) {
        throw new ApiError(
            403,
            "You cannot share this video"
        );
    }

    const share = await Share.create({
        owner: req.user._id,
        video: video._id,
        shareType,
        conversation: null
    });

    const shareCount = await Share.countDocuments({
        video: video._id
    });

    await share.populate([
        {
            path: "owner",
            select: "_id username fullName avatar"
        },
        {
            path: "video",
            select: "_id owner title thumbnail isPublished"
        }
    ]);

    if (
        video.owner &&
        video.owner.toString() !==
            req.user._id.toString()
    ) {
        try {
            await createThumbnailNotifications({
                recipient: video.owner,
                actor: req.user._id,
                type: "system",
                title: "Video Shared",
                message: `${req.user.username} shared your video "${video.title}".`,
                entityType: "video",
                entityId: video._id,
                data: {
                    shareId: share._id,
                    videoId: video._id,
                    videoTitle: video.title,
                    videoThumbnail: video.thumbnail,
                    sharerId: req.user._id,
                    shareType,
                    shareCount,
                    action: "video_shared"
                }
            });
        } catch (error) {
            console.error(
                "Failed to create video share notification:",
                error.message
            );
        }
    }

    return res.status(201).json(
        new ApiResponse(
            201,
            {
                share: {
                    _id: share._id,
                    owner: share.owner,
                    video: share.video,
                    shareType: share.shareType,
                    conversation: share.conversation,
                    createdAt: share.createdAt,
                    updatedAt: share.updatedAt
                },
                shareCount
            },
            "Video shared successfully"
        )
    );
});

//======================  getVideoShareCount ========================//

const getVideoShareCount = asyncHandler(async (req, res) => {
    const { videoId } = req.params;

    if (!req.user?._id) {
        throw new ApiError(
            401,
            "Unauthorized request"
        );
    }

    if (!mongoose.isValidObjectId(videoId)) {
        throw new ApiError(
            400,
            "Invalid video ID"
        );
    }

    const video = await Video.findOne({
        _id: videoId,
        isPublished: true
    })
        .select("_id owner isPublished")
        .lean();

    if (!video) {
        throw new ApiError(
            404,
            "Video not found"
        );
    }

    const blocked = await isBlockedBetweenUsers(
        req.user._id,
        video.owner
    );

    if (blocked) {
        throw new ApiError(
            403,
            "You cannot view share count for this video"
        );
    }

    const shareCount = await Share.countDocuments({
        video: video._id
    });

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                videoId: video._id,
                shareCount
            },
            "Share count fetched successfully"
        )
    );
});

//===================== shareVideoToChat =============================//

const shareVideoToChat = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    const { conversationId, content = "" } = req.body;

    if (!req.user?._id) {
        throw new ApiError(
            401,
            "Unauthorized request"
        );
    }

    if (!mongoose.isValidObjectId(videoId)) {
        throw new ApiError(
            400,
            "Invalid video ID"
        );
    }

    if (!mongoose.isValidObjectId(conversationId)) {
        throw new ApiError(
            400,
            "Invalid conversation ID"
        );
    }

    const video = await Video.findOne({
        _id: videoId,
        isPublished: true
    })
        .select(
            "_id owner title thumbnail videoFile videoPublicId isPublished"
        )
        .lean();

    if (!video) {
        throw new ApiError(
            404,
            "Video not found"
        );
    }

    const blocked = await isBlockedBetweenUsers(
        req.user._id,
        video.owner
    );

    if (blocked) {
        throw new ApiError(
            403,
            "You cannot share this video"
        );
    }

    const conversation = await Conversation.findOne({
        _id: conversationId,
        isActive: true
    }).select(
        "_id participants type"
    );

    if (!conversation) {
        throw new ApiError(
            404,
            "Conversation not found"
        );
    }

    let isMember = false;

    if (conversation.type === "direct") {
        isMember = conversation.participants.some(
            (participant) =>
                participant.toString() ===
                req.user._id.toString()
        );
    } else {
        const member = await ConversationMember.findOne({
            conversation: conversationId,
            user: req.user._id,
            isActive: true
        }).select("_id");

        isMember = !!member;
    }

    if (!isMember) {
        throw new ApiError(
            403,
            "You are not a member of this conversation"
        );
    }

    let message, share;
    const messageId = new mongoose.Types.ObjectId();
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            const destination = await Conversation.findOne({ _id: conversationId, isActive: true }).session(session).lean();
            if (!destination) throw new ApiError(404, "Conversation not found");
            if (destination.type === "direct") {
                if (!destination.participants.some((participant) => String(participant) === String(req.user._id))) throw new ApiError(403, "Conversation unavailable");
                const other = destination.participants.find((participant) => String(participant) !== String(req.user._id));
                if (other && await BlockedUser.exists({ $or: [{ blocker: req.user._id, blockedUser: other }, { blocker: other, blockedUser: req.user._id }] }).session(session)) throw new ApiError(403, "Conversation unavailable");
            } else if (destination.type === "group") {
                if (!await ConversationMember.exists({ conversation: conversationId, user: req.user._id, isActive: true }).session(session)) throw new ApiError(403, "Active group membership required");
            } else throw new ApiError(403, "Conversation unavailable");
            const fenced = await Conversation.updateOne({ _id: conversationId, isActive: true }, { $inc: { membershipVersion: 1 } }, { session });
            if (!fenced.matchedCount) throw new ApiError(404, "Conversation not found");
            await requireAccessibleVideo(videoId, req.user._id, { session });
            const current = await Video.findOne({ _id: videoId, isPublished: true, isDeleted: { $ne: true } })
                .select("videoFile videoPublicId title +videoDeliveryType +mediaRegistry").session(session).lean();
            if (!current) throw new ApiError(404, "Video not found");
            const metadata = current.mediaRegistry?.video;
            const attachment = { url: current.videoFile, publicId: current.videoPublicId,
                resourceType: metadata?.resourceType, deliveryType: current.videoDeliveryType,
                fileName: current.title, mimeType: "video/mp4", size: null, mediaRegistry: metadata };
            if (!verifiedAttachment(attachment)) throw new ApiError(409, "Video identity requires verification before sharing");
            await registerAssetReference({ assetId: metadata.asset, sourceType: "attachment", sourceId: messageId,
                userId: req.user._id, session });
            [message] = await Message.create([{ _id: messageId, conversation: conversation._id,
                sender: req.user._id, type: "video", content: content.trim(), attachment, attachments: [attachment] }], { session });
            [share] = await Share.create([{ owner: req.user._id, video: video._id, shareType: "chat",
                conversation: conversation._id }], { session });
            const updated = await Conversation.updateOne({ _id: conversation._id, isActive: true },
                { $set: { lastMessage: message._id, lastMessageAt: message.createdAt } }, { session });
            if (!updated.matchedCount) throw new ApiError(404, "Conversation not found");
        });
    } finally { await session.endSession(); }
    message = await Message.findById(messageId);

    await message.populate([
        {
            path: "sender",
            select: "_id username fullName avatar"
        },
        {
            path: "conversation",
            select: "_id type participants"
        }
    ]);

    const shareCount = await Share.countDocuments({
        video: video._id
    });

    return res.status(201).json(
        new ApiResponse(
            201,
            {
                message,
                share,
                shareCount
            },
            "Video shared in chat successfully"
        )
    );
});

export {
    shareVideo,
       getVideoShareCount,
       shareVideoToChat
};
