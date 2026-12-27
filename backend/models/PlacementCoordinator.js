const mongoose = require("mongoose");

// A faculty member the admin put in charge of a department's placement and internship drives. A department
// can have several coordinators, and a faculty member can coordinate several departments.
const placementCoordinatorSchema = new mongoose.Schema(
    {
        departmentCode: { type: String, uppercase: true, trim: true, required: true },
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
    },
    { timestamps: true }
);

placementCoordinatorSchema.index({ departmentCode: 1, user: 1 }, { unique: true });
placementCoordinatorSchema.index({ user: 1 });

module.exports = mongoose.model("PlacementCoordinator", placementCoordinatorSchema);
