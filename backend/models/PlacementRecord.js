const mongoose = require("mongoose");
const { PLACEMENT_TYPES } = require("../constants/Statuses");

const fixed = (definition) => ({ ...definition, immutable: true });
const ref = (model) => fixed({ type: mongoose.Schema.Types.ObjectId, ref: model, required: true });

// An accepted offer: the permanent placement or internship record that analytics and the CTC rule count.
// It is written once and never changes.
const placementRecordSchema = new mongoose.Schema(
    {
        application: { ...ref("PlacementApplication"), unique: true },
        drive: ref("PlacementDrive"),
        student: ref("User"),
        type: fixed({ type: String, enum: Object.values(PLACEMENT_TYPES), required: true }),
        academicYear: fixed({ type: String, required: true }),
        companyName: fixed({ type: String, required: true }),
        companyKey: fixed({ type: String, required: true }),
        sector: fixed({ type: String, default: "" }),
        role: fixed({ type: String, required: true }),
        pay: fixed({ type: Number, required: true, min: 0 }),
        location: fixed({ type: String, default: "" }),
        batchCode: fixed({ type: String, required: true }),
        departmentCode: fixed({ type: String, required: true }),
        referral: fixed({ type: Boolean, default: false }),
        acceptedAt: fixed({ type: Date, required: true })
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

placementRecordSchema.index({ student: 1, type: 1, pay: -1 });
placementRecordSchema.index({ departmentCode: 1, type: 1, academicYear: 1 });

const refuse = () => {
    throw new Error("Placement records can't be changed or removed");
};
["findOneAndDelete", "findOneAndReplace", "deleteOne", "replaceOne"].forEach((operation) => placementRecordSchema.pre(operation, refuse));

module.exports = mongoose.model("PlacementRecord", placementRecordSchema);
