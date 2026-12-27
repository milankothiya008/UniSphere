const mongoose = require("mongoose");
const { formAnswerSchema } = require("./FormSchemas");
const { placementFileSchema } = require("./PlacementSchemas");
const { PLACEMENT_TYPES, PLACEMENT_APPLICATION_STATUS, PLACEMENT_CLOSED_REASONS } = require("../constants/Statuses");

const placementApplicationSchema = new mongoose.Schema(
    {
        drive: { type: mongoose.Schema.Types.ObjectId, ref: "PlacementDrive", required: true },
        type: { type: String, enum: Object.values(PLACEMENT_TYPES), required: true },
        departmentCode: { type: String, uppercase: true, required: true },
        applicant: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        // Applied through a coordinator's referral rather than by meeting the criteria.
        referral: { type: Boolean, default: false },
        // The student's details as they stood at the deadline: what the company is given.
        snapshot: {
            name: { type: String, default: "" },
            email: { type: String, default: "" },
            rollNumber: { type: String, default: "" },
            phone: { type: String, default: null },
            departmentCode: { type: String, default: "" },
            batchCode: { type: String, default: "" },
            cgpa: { type: Number, default: null },
            activeBacklogs: { type: Number, default: null },
            tenth: { type: Number, default: null },
            twelfth: { type: Number, default: null },
            diploma: { type: Number, default: null }
        },
        // The chosen resume. The file outlives its library entry while an application uses it.
        resume: {
            resume: { type: mongoose.Schema.Types.ObjectId, default: null },
            label: { type: String, default: "" },
            file: { type: placementFileSchema, default: null }
        },
        answers: { type: [formAnswerSchema], default: [] },
        status: { type: String, enum: Object.values(PLACEMENT_APPLICATION_STATUS), default: PLACEMENT_APPLICATION_STATUS.APPLIED },
        // A coordinator's request to correct something before the deadline.
        flag: {
            note: { type: String, trim: true, maxlength: 500, default: null },
            fixBy: { type: Date, default: null },
            flaggedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
            flaggedAt: { type: Date, default: null },
            resolvedAt: { type: Date, default: null }
        },
        // One entry per round the student was considered for.
        roundResults: {
            type: [new mongoose.Schema({ round: { type: mongoose.Schema.Types.ObjectId, required: true }, shortlisted: { type: Boolean, required: true }, publishedAt: { type: Date, required: true } }, { _id: false })],
            default: []
        },
        offer: {
            role: { type: String, trim: true, maxlength: 80, default: null },
            pay: { type: Number, min: 0, default: null },
            respondBy: { type: Date, default: null },
            offeredAt: { type: Date, default: null },
            offeredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }
        },
        offerLetter: { type: placementFileSchema, default: null },
        submittedAt: { type: Date, default: Date.now },
        lockedAt: { type: Date, default: null },
        respondedAt: { type: Date, default: null },
        // Set once the accepted offer has its permanent record (models/PlacementRecord).
        recordedAt: { type: Date, default: null },
        closedReason: { type: String, enum: [...Object.values(PLACEMENT_CLOSED_REASONS), null], default: null }
    },
    { timestamps: true }
);

placementApplicationSchema.index({ drive: 1, applicant: 1 }, { unique: true });
placementApplicationSchema.index({ drive: 1, status: 1 });
placementApplicationSchema.index({ applicant: 1, createdAt: -1 });
placementApplicationSchema.index({ status: 1, "offer.respondBy": 1 });
placementApplicationSchema.index({ "resume.file.key": 1 });

module.exports = mongoose.model("PlacementApplication", placementApplicationSchema);
