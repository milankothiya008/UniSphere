const AcademicProfile = require("../models/AcademicProfile");
const PlacementRecord = require("../models/PlacementRecord");
const PlacementReferral = require("../models/PlacementReferral");
const { ACADEMIC_PROFILE_STATUS, ELIGIBILITY, PLACEMENT_TYPES, REFERRAL_STATUS } = require("../constants/Statuses");
const { semesterOf } = require("../utils/AcademicYear");
const { formatPay } = require("../utils/Pay");
const { effectivePolicy, requiredPay } = require("./PlacementPolicyService");

// Whether a student may apply to a drive. Only marks verified for the current semester count. The CTC rule comes
// first and a referral can't get around it; a referral does stand in for criteria the student doesn't meet.

const isVerified = (profile, now = new Date()) => profile?.status === ACADEMIC_PROFILE_STATUS.VERIFIED && String(profile.verifiedSemester || "") >= semesterOf(now);

const batchName = (code) => (/^\d{2}$/.test(String(code)) ? `20${code}` : code);

/** The criteria someone with these marks doesn't meet, in words. */
const criteriaProblems = (drive, marks, batchCode) => {
    const { batch, minCgpa, maxBacklogs, minTenth, minTwelfth } = drive.criteria || {};
    const problems = [];
    const has = (value) => value !== null && value !== undefined;
    if (batch && batch !== batchCode) problems.push(`Open to batch ${batchName(batch)} only`);
    if (has(minCgpa) && !(marks.cgpa >= minCgpa)) problems.push(`CGPA ${marks.cgpa} is below ${minCgpa}`);
    if (has(maxBacklogs) && marks.activeBacklogs > maxBacklogs) {
        problems.push(`${marks.activeBacklogs} active backlog${marks.activeBacklogs === 1 ? "" : "s"} (${maxBacklogs ? `at most ${maxBacklogs}` : "none"} allowed)`);
    }
    if (has(minTenth) && !(marks.tenth >= minTenth && has(marks.tenth))) problems.push(has(marks.tenth) ? `10th ${marks.tenth}% is below ${minTenth}%` : "10th percentage is missing");
    if (has(minTwelfth)) {
        // Diploma students have no 12th marks; their diploma counts instead.
        const [label, value] = has(marks.twelfth) ? ["12th", marks.twelfth] : ["Diploma", marks.diploma];
        if (!has(value)) problems.push("12th / diploma percentage is missing");
        else if (value < minTwelfth) problems.push(`${label} ${value}% is below ${minTwelfth}%`);
    }
    return problems;
};

const profileProblem = (profile) => {
    if (!profile) return "Add your academic profile first";
    return profile.status === ACADEMIC_PROFILE_STATUS.PENDING ? "Your academic profile is waiting for verification" : "Your academic profile needs verifying for this semester";
};

/**
 * { status, reasons, needsProfile }. `user` needs departmentCode and batchCode; `placedAt` is the student's highest
 * accepted placement CTC; `referral` their referral for this drive, if any.
 */
const evaluate = ({ drive, user, profile, placedAt = null, policy = null, referral = null, now = new Date() }) => {
    const result = (status, reasons = [], extra = {}) => ({ status, reasons, needsProfile: false, ...extra });
    if (user.departmentCode !== drive.departmentCode) return result(ELIGIBILITY.NOT_ELIGIBLE, [`For ${drive.departmentCode} students`]);

    if (drive.type === PLACEMENT_TYPES.PLACEMENT) {
        const required = requiredPay(policy, placedAt);
        if (required !== null && (drive.offer?.pay ?? 0) < required) {
            return result(ELIGIBILITY.BLOCKED_BY_CTC, [`You're placed at ${formatPay(placedAt)}, so you can apply to drives of ${formatPay(required)} or more`]);
        }
    }
    if (!isVerified(profile, now)) return result(ELIGIBILITY.NOT_ELIGIBLE, [profileProblem(profile)], { needsProfile: true });

    const problems = criteriaProblems(drive, profile, user.batchCode);
    if (!problems.length) return result(ELIGIBILITY.ELIGIBLE);
    if (referral?.status === REFERRAL_STATUS.APPROVED) return result(ELIGIBILITY.REFERRED, problems);
    return result(ELIGIBILITY.NOT_ELIGIBLE, problems);
};

const canApply = (eligibility) => [ELIGIBILITY.ELIGIBLE, ELIGIBILITY.REFERRED].includes(eligibility.status);

/** Highest accepted placement CTC per student. */
const placedAtFor = async (userIds) => {
    const rows = await PlacementRecord.find({ student: { $in: userIds }, type: PLACEMENT_TYPES.PLACEMENT }).select("student pay").lean();
    const best = new Map();
    rows.forEach((row) => best.set(String(row.student), Math.max(best.get(String(row.student)) ?? 0, row.pay)));
    return best;
};

const byKey = (rows, key) => new Map(rows.map((row) => [String(row[key]), row]));

/** One drive, many students: Map of user id → eligibility. */
const evaluateStudents = async (drive, users) => {
    const ids = users.map((user) => user._id);
    const [profiles, placed, referrals, policy] = await Promise.all([
        AcademicProfile.find({ user: { $in: ids } }).lean(),
        placedAtFor(ids),
        PlacementReferral.find({ drive: drive._id, student: { $in: ids } }).lean(),
        effectivePolicy(drive.departmentCode, drive.academicYear)
    ]);
    const profileOf = byKey(profiles, "user");
    const referralOf = byKey(referrals, "student");
    return new Map(
        users.map((user) => {
            const id = String(user._id);
            return [id, evaluate({ drive, user, profile: profileOf.get(id), placedAt: placed.get(id) ?? null, policy, referral: referralOf.get(id) })];
        })
    );
};

/** One student, many drives: Map of drive id → { eligibility, referral }. */
const evaluateDrives = async (user, drives) => {
    const [profile, placed, referrals] = await Promise.all([
        AcademicProfile.findOne({ user: user._id }).lean(),
        placedAtFor([user._id]),
        PlacementReferral.find({ student: user._id, drive: { $in: drives.map((drive) => drive._id) } }).lean()
    ]);
    const referralOf = byKey(referrals, "drive");
    const policies = new Map();
    for (const drive of drives) {
        const key = `${drive.departmentCode}:${drive.academicYear}`;
        if (!policies.has(key)) policies.set(key, await effectivePolicy(drive.departmentCode, drive.academicYear));
    }
    return new Map(
        drives.map((drive) => {
            const referral = referralOf.get(String(drive._id)) || null;
            const policy = policies.get(`${drive.departmentCode}:${drive.academicYear}`);
            return [String(drive._id), { referral, eligibility: evaluate({ drive, user, profile, placedAt: placed.get(String(user._id)) ?? null, policy, referral }) }];
        })
    );
};

module.exports = { isVerified, criteriaProblems, evaluate, canApply, evaluateStudents, evaluateDrives, placedAtFor, batchName };
