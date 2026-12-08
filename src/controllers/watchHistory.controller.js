import { WatchHistory } from "../models/watchHistory.model.js";
import { BlockedUser } from "../models/blockedUser.model.js";
import mongoose from "mongoose";

import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { fenceAccessibleVideo } from "../services/videoAccess.service.js";

//==================== addToWatchHistory ====================//

const addToWatchHistory = asyncHandler(async (req, res) => {

    const { videoId } = req.params;

    if (!mongoose.isValidObjectId(videoId)) throw new ApiError(400, "Invalid video ID");
    const userId = req.user._id;
    const session = await mongoose.startSession();
    let history;
    try {
        await session.withTransaction(async () => {
            await fenceAccessibleVideo(videoId, userId, { session });
            history = await WatchHistory.findOneAndUpdate({ user: userId, video: videoId },
                { $set: { watchedAt: new Date() } }, { upsert: true, returnDocument: "after", session, runValidators: true });
        });
    } finally { await session.endSession(); }

    return res
        .status(200)
        .json(
            new ApiResponse(
                200,
                history,
                "Video added to watch history successfully"
            )
        );
});

//===================== getWatchHistory ========================//

const getWatchHistory = asyncHandler(async (req, res) => {

    const userId = req.user._id;

    const blockedUsers = await BlockedUser.find({
        $or: [
            {
                blocker: userId
            },
            {
                blockedUser: userId
            }
        ]
    })
        .select("blocker blockedUser")
        .lean();

    const blockedUserIds = blockedUsers.map((block) =>
        block.blocker.toString() === userId.toString()
            ? block.blockedUser
            : block.blocker
    );

    const history = await WatchHistory.find({
        user: userId
    })
        .populate({
            path: "video",
            match: {
                isDeleted: { $ne: true },
                isPublished: true,
                owner: {
                    $nin: blockedUserIds
                }
            }
        })
        .sort({
            watchedAt: -1
        });

    const filteredHistory = history.filter(
        (item) => item.video
    );

    return res
        .status(200)
        .json(
            new ApiResponse(
                200,
                filteredHistory,
                "Watch history fetched successfully"
            )
        );
});

//===================== removeFromWatchHistory ======================//

const removeFromWatchHistory = asyncHandler(async(req, res) => {

    const { videoId } = req.params;

    if(!videoId) {
        throw new ApiError(400, " Video ID is required")
    }
    
    const userId = req.user._id;

    const watchHistory = await WatchHistory.findOneAndDelete({
        user: userId,
        video: videoId
    })

     if(!watchHistory) {
    throw new ApiError(404, "Video not found in the watch history")
 }
  
  return res
  .status(200)
  .json(
    new ApiResponse(
        200,
         watchHistory,
        "video removed from history successfully"
    )
  )
  })

 //==================== ClearWatchHistory ============================//
 
 const  clearWatchHistory = asyncHandler(async(req, res) => {

    const userId = req.user._id;

   const result = await WatchHistory.deleteMany({
    user: userId
   });

   if(result.deletedCount === 0) {
    throw new ApiError (404, "Watch history is already empty")
   }

   return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            result,
            "Watch history cleared successfully"
        )
    );
 })
export{
    addToWatchHistory,
    getWatchHistory,
    removeFromWatchHistory,
    clearWatchHistory 

}
