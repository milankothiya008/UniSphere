const mongoose = require("mongoose");
const { REFERRAL_STATUS } = require("../constants/Statuses");

// A student who doesn't meet a drive's criteria asks to be referred (or a coordinator refers them directly).
const placementReferralSchema = new mongoose.Schema(
    {
        drive: { type: mongoose.Schema.Types.ObjectId, ref: "PlacementDrive", required: true },
        student: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        reason: { type: String, trim: true, maxlength: 1000, default: "" },
        status: { type: String, enum: Object.values(REFERRAL_STATUS), default: REFERRAL_STATUS.PENDING },
        // Made by a coordinator without a request.
        direct: { type: Boolean, default: false },
        requestedAt: { type: Date, default: Date.now },
        decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        decidedAt: { type: Date, default: null }
    },
    { timestamps: true }
);

placementReferralSchema.index({ drive: 1, student: 1 }, { unique: true });
placementReferralSchema.index({ student: 1, status: 1 });
placementReferralSchema.index({ status: 1, drive: 1 });

module.exports = mongoose.model("PlacementReferral", placementReferralSchema);
