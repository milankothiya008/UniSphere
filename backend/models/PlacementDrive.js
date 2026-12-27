const mongoose = require("mongoose");
const { formQuestionSchema } = require("./FormSchemas");
const { placementFileSchema } = require("./PlacementSchemas");
const { PLACEMENT_TYPES, PLACEMENT_DRIVE_STATUS, REVIEW_SECTIONS, ROUND_MODES } = require("../constants/Statuses");

const percent = { type: Number, min: 0, max: 100, default: null };

// A published selection round. Publishing it also publishes who made it (`shortlist`), so every round starts
// with its candidates known.
const roundSchema = new mongoose.Schema(
    {
        name: { type: String, trim: true, required: true, maxlength: 80 },
        mode: { type: String, enum: [ROUND_MODES.ONLINE, ROUND_MODES.OFFLINE], required: true },
        startAt: { type: Date, required: true },
        endAt: { type: Date, required: true },
        venue: { type: mongoose.Schema.Types.ObjectId, ref: "Venue", default: null },
        meetingLink: { type: String, trim: true, maxlength: 500, default: null },
        instructions: { type: String, trim: true, maxlength: 1000, default: "" },
        shortlist: { type: [mongoose.Schema.Types.ObjectId], default: [] },
        // False until every application carries this round's result (finished later if the server stopped).
        applied: { type: Boolean, default: false },
        publishedAt: { type: Date, required: true },
        // Goes up when the time or place changes, so each change is emailed once.
        revision: { type: Number, default: 1 },
        finishedAt: { type: Date, default: null },
        remindersSent: { type: [String], default: [] }
    },
    { timestamps: true }
);

const placementDriveSchema = new mongoose.Schema(
    {
        type: { type: String, enum: Object.values(PLACEMENT_TYPES), required: true },
        departmentCode: { type: String, uppercase: true, required: true },
        academicYear: { type: String, required: true },
        status: { type: String, enum: Object.values(PLACEMENT_DRIVE_STATUS), default: PLACEMENT_DRIVE_STATUS.DRAFT },

        company: {
            name: { type: String, trim: true, required: true, maxlength: 120 },
            // The name in lower case without punctuation: how the same company is recognised across drives.
            key: { type: String, required: true },
            logo: { type: String, trim: true, maxlength: 500, default: null },
            sector: { type: String, trim: true, maxlength: 80, default: "" }
        },
        description: { type: String, trim: true, maxlength: 6000, default: "" },
        jd: { type: placementFileSchema, default: null },

        offer: {
            roles: { type: [{ type: String, trim: true, maxlength: 80 }], default: [] },
            // Rupees: CTC a year for placements, stipend a month for internships (utils/Pay).
            pay: { type: Number, min: 0, default: null },
            location: { type: String, trim: true, maxlength: 200, default: "" },
            bond: { type: String, trim: true, maxlength: 300, default: "" },
            joiningDate: { type: Date, default: null },
            ppoPossible: { type: Boolean, default: false }
        },
        criteria: {
            batch: { type: String, default: null },
            minCgpa: { type: Number, min: 0, max: 10, default: null },
            maxBacklogs: { type: Number, min: 0, max: 60, default: null },
            minTenth: percent,
            minTwelfth: percent
        },
        referralsAllowed: { type: Boolean, default: false },
        applyDeadline: { type: Date, default: null },
        plannedRounds: { type: [{ type: String, trim: true, maxlength: 80 }], default: [] },
        questions: { type: [formQuestionSchema()], default: [] },

        // Copies of an earlier drive: the sections still to be confirmed before it can be published.
        reviewRequired: { type: [{ type: String, enum: REVIEW_SECTIONS }], default: [] },
        sourceDrive: { type: mongoose.Schema.Types.ObjectId, ref: "PlacementDrive", default: null },

        rounds: { type: [roundSchema], default: [] },
        // Deadline reminders already sent ("24h", "2h"); starts again when the deadline moves.
        remindersSent: { type: [String], default: [] },

        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        publishedAt: { type: Date, default: null },
        // When applications closed, and whether every application has been snapshotted and locked since.
        lockedAt: { type: Date, default: null },
        applicationsLocked: { type: Boolean, default: false },
        finalSelectionAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        // Goes up with every edit: two coordinators can't overwrite each other's changes.
        revision: { type: Number, default: 1 }
    },
    { timestamps: true }
);

placementDriveSchema.index({ departmentCode: 1, status: 1, applyDeadline: 1 });
placementDriveSchema.index({ status: 1, applyDeadline: 1 });
placementDriveSchema.index({ "company.key": 1 });
// Venue bookings held by offline rounds.
placementDriveSchema.index({ "rounds.venue": 1, "rounds.startAt": 1 });

module.exports = mongoose.model("PlacementDrive", placementDriveSchema);
