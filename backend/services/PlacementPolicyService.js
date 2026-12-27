const PlacementPolicy = require("../models/PlacementPolicy");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { AUDIT_ACTIONS, THRESHOLD_TYPES } = require("../constants/Statuses");
const { academicYearOf, nextAcademicYear } = require("../utils/AcademicYear");
const { MAX_PAY } = require("../utils/Pay");
const { recordAudit } = require("./AuditService");
const { assertCoordinator, resolveDepartment } = require("./PlacementAccessService");

// The CTC rule: a student placed at CTC X may apply only to placement drives paying at least X + threshold.
// A department without a policy has no such rule. Internships never count towards it.

const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);

/** The policy that applies to a drive of `academicYear`: that year's latest version, or the last year's that has one. */
const effectivePolicy = (departmentCode, academicYear) => PlacementPolicy.findOne({ departmentCode, academicYear: { $lte: academicYear } }).sort({ academicYear: -1, version: -1 }).lean();

/** The least a new drive must pay for a student already placed at `pay`; null when there is no rule. */
const requiredPay = (policy, pay) => {
    if (!policy || pay === null || pay === undefined) return null;
    return policy.thresholdType === THRESHOLD_TYPES.PERCENT ? Math.round((pay * (100 + policy.thresholdValue)) / 100) : pay + policy.thresholdValue;
};

const policyView = (policy) =>
    policy && {
        _id: policy._id,
        academicYear: policy.academicYear,
        version: policy.version,
        thresholdType: policy.thresholdType,
        thresholdValue: policy.thresholdValue,
        setBy: policy.setBy?.name || null,
        createdAt: policy.createdAt
    };

const getPolicy = async (actor, { department } = {}) => {
    const departmentCode = await resolveDepartment(actor, department);
    if (!departmentCode) throw invalid("Choose a department");
    const current = academicYearOf();
    const [effective, history] = await Promise.all([
        effectivePolicy(departmentCode, current),
        PlacementPolicy.find({ departmentCode }).sort({ academicYear: -1, version: -1 }).limit(50).populate("setBy", "name").lean()
    ]);
    return { departmentCode, academicYear: current, effective: policyView(history.find((row) => String(row._id) === String(effective?._id)) || effective), history: history.map(policyView) };
};

const savePolicy = async (actor, { departmentCode: requested, academicYear, thresholdType, thresholdValue }) => {
    const departmentCode = await assertCoordinator(actor, requested);
    const current = academicYearOf();
    if (![current, nextAcademicYear(current)].includes(academicYear)) throw invalid("Choose this academic year or the next one");
    if (!Object.values(THRESHOLD_TYPES).includes(thresholdType)) throw invalid("Choose a fixed amount or a percentage");
    const value = Number(thresholdValue);
    const fixed = thresholdType === THRESHOLD_TYPES.FIXED;
    if (thresholdValue === "" || thresholdValue === null || !Number.isFinite(value) || value < 0 || value > (fixed ? MAX_PAY : 500)) {
        throw invalid(fixed ? "Enter the amount in rupees a year" : "Enter a percentage from 0 to 500");
    }
    const rounded = fixed ? Math.round(value) : Math.round(value * 100) / 100;

    for (let attempt = 0; ; attempt += 1) {
        const latest = await PlacementPolicy.findOne({ departmentCode, academicYear }).sort({ version: -1 }).lean();
        if (latest?.thresholdType === thresholdType && latest.thresholdValue === rounded) break;
        try {
            const policy = await PlacementPolicy.create({ departmentCode, academicYear, version: (latest?.version || 0) + 1, thresholdType, thresholdValue: rounded, setBy: actor._id });
            await recordAudit({
                action: AUDIT_ACTIONS.PLACEMENT_POLICY_SAVED,
                actor: actor._id,
                targetType: "PlacementPolicy",
                targetId: policy._id,
                metadata: { departmentCode, academicYear, version: policy.version, thresholdType, thresholdValue: rounded }
            });
            break;
        } catch (error) {
            // Another coordinator saved this version number a moment earlier: take the next one.
            if (error.code !== 11000 || attempt >= 4) throw error;
        }
    }
    return getPolicy(actor, { department: departmentCode });
};

module.exports = { effectivePolicy, requiredPay, getPolicy, savePolicy };
