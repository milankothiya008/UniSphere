const mongoose = require("mongoose");

// A PDF in media storage (services/PlacementMediaService); only its description is kept here.
const placementFileSchema = new mongoose.Schema(
    {
        kind: { type: String, enum: ["DOCUMENT"], required: true },
        provider: { type: String, enum: ["cloudinary", "local"], required: true },
        key: { type: String, required: true },
        version: { type: Number, default: null },
        format: { type: String, default: "pdf" },
        name: { type: String, trim: true, maxlength: 200, default: null },
        bytes: { type: Number, default: null }
    },
    { _id: false }
);

module.exports = { placementFileSchema };
