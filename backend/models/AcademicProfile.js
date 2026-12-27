const mongoose = require("mongoose");
const { ACADEMIC_PROFILE_STATUS } = require("../constants/Statuses");

const percent = { type: Number, min: 0, max: 100, default: null };

// A student's marks. The department's placement coordinator verifies them for a semester; only verified marks
// count for eligibility, and any change puts them back to pending.
const academicProfileSchema = new mongoose.Schema(
    {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
        departmentCode: { type: String, uppercase: true, required: true },
        batchCode: { type: String, required: true },
        cgpa: { type: Number, min: 0, max: 10, required: true },
        activeBacklogs: { type: Number, min: 0, max: 60, required: true },
        tenth: percent,
        twelfth: percent,
        diploma: percent,
        status: { type: String, enum: Object.values(ACADEMIC_PROFILE_STATUS), default: ACADEMIC_PROFILE_STATUS.PENDING },
        // Goes up with every change, so an approval only applies to the marks the coordinator actually saw.
        revision: { type: Number, default: 1 },
        // The semester it is verified for, e.g. "2026-2" (utils/AcademicYear).
        verifiedSemester: { type: String, default: null },
        verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        verifiedAt: { type: Date, default: null },
        submittedAt: { type: Date, default: Date.now }
    },
    { timestamps: true }
);

academicProfileSchema.index({ departmentCode: 1, batchCode: 1, status: 1 });

module.exports = mongoose.model("AcademicProfile", academicProfileSchema);
