const mongoose = require("mongoose");
const { placementFileSchema } = require("./PlacementSchemas");

// A student's resume library: PDFs with labels such as "SDE" or "Data".
const placementResumeSchema = new mongoose.Schema(
    {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        label: { type: String, trim: true, required: true, maxlength: 40 },
        // The label in lower case, so "SDE" and "sde" can't both exist.
        labelKey: { type: String, required: true },
        file: { type: placementFileSchema, required: true }
    },
    { timestamps: true }
);

placementResumeSchema.index({ user: 1, labelKey: 1 }, { unique: true });
placementResumeSchema.index({ "file.key": 1 }, { unique: true });

module.exports = mongoose.model("PlacementResume", placementResumeSchema);
