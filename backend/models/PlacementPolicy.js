const mongoose = require("mongoose");
const { THRESHOLD_TYPES } = require("../constants/Statuses");

// A department's CTC rule for an academic year. A student placed at CTC X may only apply to placement drives
// that pay at least X plus the threshold. Every change is a new version; earlier ones are kept.
const placementPolicySchema = new mongoose.Schema(
    {
        departmentCode: { type: String, uppercase: true, trim: true, required: true },
        academicYear: { type: String, required: true },
        version: { type: Number, required: true, min: 1 },
        thresholdType: { type: String, enum: Object.values(THRESHOLD_TYPES), required: true },
        // Rupees a year (FIXED) or a percentage of the student's CTC (PERCENT).
        thresholdValue: { type: Number, required: true, min: 0 },
        setBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
    },
    { timestamps: true }
);

placementPolicySchema.index({ departmentCode: 1, academicYear: -1, version: -1 }, { unique: true });

module.exports = mongoose.model("PlacementPolicy", placementPolicySchema);
