import { Router } from "express";

import {
    publishAVideo,
    getAllVideos,
    getVideoById,
    updateVideo,
    deleteVideo,
    incrementVideoViews,
    togglePublishStatus,
    getMyVideos
} from "../controllers/video.controller.js";

import { verifyJWT } from "../middlewares/auth.middleware.js";
import { videoUpload } from "../middlewares/videoUpload.middleware.js";
import { rateLimit } from "express-rate-limit";

const viewLimiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => String(req.user._id) });

const router = Router();


// Publish Video
router
    .route("/publish")
    .post(
        verifyJWT,
        videoUpload([
            {
                name: "videoFile",
                maxCount: 1
            },
            {
                name: "thumbnail",
                maxCount: 1
            }
        ]),
        publishAVideo
    );


// Get All Videos
router
    .route("/")
    .get(
        verifyJWT,
        getAllVideos);


// Get My Videos
router
    .route("/my-videos")
    .get(
        verifyJWT,
        getMyVideos
    );


// Increment Video Views
router
    .route("/:videoId/views")
    .patch(
        verifyJWT,
        viewLimiter,
        incrementVideoViews
    );


// Toggle Publish Status
router
    .route("/:videoId/toggle-publish")
    .patch(
        verifyJWT,
        togglePublishStatus
    );

// Get / Update / Delete Video - Login Required
router
    .route("/:videoId")
    .get(
        verifyJWT,
        getVideoById
    )
    .patch(
        verifyJWT,
        videoUpload([
            {
                name: "thumbnail",
                maxCount: 1
            }
        ]),
        updateVideo
    )
    .delete(
        verifyJWT,
        deleteVideo
    );

export default router;
