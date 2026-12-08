import mongoose from "mongoose";

import { CopyrightClaim } from "../models/copyrightClaim.model.js";

import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { Notification } from "../models/notification.model.js";
import { createVideoModerationHolds } from "../services/assetModerationHold.service.js";
import { activeModerationAdmins } from "../services/moderationNotification.service.js";
import { User } from "../models/user.model.js";
import { requireAccessibleVideo, fenceAccessibleVideo } from "../services/videoAccess.service.js";

//=========================== submitCopyrightClaim ===========================

const submitCopyrightClaim = asyncHandler(async (req, res) => {

    const claimantId = req.user._id;
    const { videoId } = req.params;
    const { reason, description } = req.body || {};

    if (!claimantId) {
        throw new ApiError(401, "Unauthorized request");
    }

    if (
        !videoId ||
        !mongoose.Types.ObjectId.isValid(videoId)
    ) {
        throw new ApiError(400, "Invalid video ID");
    }

    if (
        typeof reason !== "string" ||
        !reason.trim()
    ) {
        throw new ApiError(
            400,
            "Copyright claim reason is required"
        );
    }

    if (
        typeof description !== "string" ||
        !description.trim()
    ) {
        throw new ApiError(
            400,
            "Copyright claim description is required"
        );
    }

    const trimmedReason = reason.trim();
    const trimmedDescription = description.trim();

    if (trimmedDescription.length > 2000) {
        throw new ApiError(
            400,
            "Description cannot exceed 2000 characters"
        );
    }

    const video = await requireAccessibleVideo(videoId, claimantId);

    if (!video) {
        throw new ApiError(404, "Video not found");
    }

    if (video.owner.equals(claimantId)) {
        throw new ApiError(
            400,
            "You cannot submit a copyright claim against your own video"
        );
    }

    const existingClaim = await CopyrightClaim.findOne({
        claimant: claimantId,
        video: videoId,
        status: {
            $in: ["pending", "approved"],
        },
    })
        .select("_id status")
        .lean();

    if (existingClaim) {
        throw new ApiError(
            409,
            `You already have a ${existingClaim.status} copyright claim for this video`
        );
    }

    let claim;

    try {
        const session = await mongoose.startSession();
        try { await session.withTransaction(async () => {
        const current = await fenceAccessibleVideo(videoId, claimantId, { session });
        if (current.owner.equals(claimantId)) throw new ApiError(400, "You cannot submit a copyright claim against your own video");
        const claimant = await User.updateOne({ _id: claimantId, isActive: true, deletionRequestedAt: null, anonymizedAt: null }, { $inc: { moderationNotificationFence: 1 } }, { session, timestamps: false });
        if (claimant.matchedCount !== 1) throw new ApiError(403, "Account unavailable");
        if (await CopyrightClaim.exists({ claimant: claimantId, video: videoId, status: { $in: ["pending", "approved"] } }).session(session)) throw new ApiError(409, "You already have an active copyright claim for this video");
        [claim] = await CopyrightClaim.create([{
            claimant: claimantId,
            video: videoId,
            reason: trimmedReason,
            description: trimmedDescription,
        }], { session });
        await createVideoModerationHolds({ caseType: "copyright", caseId: claim._id, videoId, actor: claimantId, session });
        const notifications = [];
        if (await User.exists({ _id: current.owner, isActive: true, deletionRequestedAt: null, anonymizedAt: null }).session(session)) notifications.push({
            recipient: current.owner, actor: claimantId, type: "system", title: "New Copyright Claim",
            message: `A copyright claim has been submitted against your video "${current.title}".`, entityType: "video", entityId: current._id,
            data: { claimId: claim._id, videoId: current._id, videoTitle: current.title, claimantId, reason: claim.reason, status: claim.status, action: "copyright_claim_submitted" }
        });
        const admins = await activeModerationAdmins({ session });
        for (const admin of admins) if (!admin._id.equals(current.owner)) notifications.push({ recipient: admin._id, adminOnly: true, actor: claimantId, type: "report_update",
            title: "New Copyright Claim", message: `A copyright claim was submitted for "${current.title}".`, entityType: "report", entityId: claim._id,
            data: { claimId: claim._id, videoId: current._id, status: claim.status, action: "copyright_claim_created" } });
        if (notifications.length) await Notification.insertMany(notifications, { session });
        }); } finally { await session.endSession(); }
    } catch (error) {

        if (error?.code === 11000) {
            throw new ApiError(
                409,
                "You already have an active copyright claim for this video"
            );
        }

        throw error;
    }

    // 🔔 Notify video owner
    return res.status(201).json(
        new ApiResponse(
            201,
            {
                claimId: claim._id,
                videoId: claim.video,
                reason: claim.reason,
                status: claim.status,
                submittedAt: claim.createdAt,
            },
            "Copyright claim submitted successfully"
        )
    );
});

//========================== getMyCopyrightClaims ==============================

const getMyCopyrightClaims = asyncHandler(async (req, res) => {

    const claims = await CopyrightClaim.find({
        claimant: req.user._id
    })
        .populate({
            path: "video",
            match: { isPublished: true, isDeleted: { $ne: true } },
            select: "_id title thumbnail owner"
        })
        .sort({ createdAt: -1 })
        .lean();

    for (const claim of claims) {
        if (claim.video && !await requireAccessibleVideo(claim.video._id, req.user._id).catch((error) => { if (error.statusCode !== 404) throw error; return null; })) claim.video = null;
    }
    return res.status(200).json(
        new ApiResponse(
            200,
            claims,
            "Your copyright claims fetched successfully"
        )
    );
});

export {
    submitCopyrightClaim,
    getMyCopyrightClaims
};
