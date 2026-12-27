const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementReferral = require("../models/PlacementReferral");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { ACCOUNT_TYPES } = require("../constants/Roles");
const { AUDIT_ACTIONS, ELIGIBILITY, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D, REFERRAL_STATUS: R } = require("../constants/Statuses");
const { searchRegex } = require("../utils/Query");
const { rollNumberOf } = require("../utils/UniversityRules");
const { assertStudent } = require("./AuthorizationService");
const { recordAudit } = require("./AuditService");
const { evaluateStudents } = require("./PlacementEligibilityService");
const { loadDrive, loadManaged, loadViewable } = require("./PlacementDriveService");
const mailer = require("./PlacementMailer");

// Referrals let a student who misses a drive's criteria apply anyway, if a coordinator of the department agrees.
// The coordinator's decision is final; the CTC rule can't be referred around.

const conflict = (message) => new AppError(message, 409, ERROR_CODES.INVALID_STATE);
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const notFound = () => new AppError("Referral request not found", 404, ERROR_CODES.NOT_FOUND);

const assertReferralsOpen = (drive) => {
    if (drive.status !== D.PUBLISHED) throw conflict("Applications for this drive are closed");
    if (!drive.referralsAllowed) throw conflict("This drive doesn't take referrals");
};

const eligibilityOf = async (drive, user) => (await evaluateStudents(drive, [user])).get(String(user._id));

/** Why a referral isn't possible for this student, or null. */
const referralProblem = (eligibility) => {
    if ([ELIGIBILITY.ELIGIBLE, ELIGIBILITY.REFERRED].includes(eligibility.status)) return "is already able to apply";
    if (eligibility.status === ELIGIBILITY.BLOCKED_BY_CTC) return "is blocked by the CTC rule, which a referral can't change";
    if (eligibility.needsProfile) return "needs a verified academic profile first";
    return null;
};

const audit = (action, actor, referral, metadata = {}) =>
    recordAudit({ action, actor: actor._id, targetType: "PlacementReferral", targetId: referral._id, metadata: { driveId: referral.drive, studentId: referral.student, ...metadata } });

/** A student asks to be referred. */
const requestReferral = async (actor, driveId, { reason }) => {
    assertStudent(actor, "Only students can ask for a referral");
    const drive = await loadDrive(driveId);
    if (drive.status === D.DRAFT || drive.departmentCode !== actor.departmentCode) throw new AppError("Placement drive not found", 404, ERROR_CODES.NOT_FOUND);
    assertReferralsOpen(drive);
    const text = String(reason || "").trim();
    if (text.length < 10 || text.length > 1000) throw invalid("Explain why you should be referred, in 10 to 1000 characters");
    const problem = referralProblem(await eligibilityOf(drive, actor));
    if (problem) {
        const said = { "is already able to apply": "You can already apply to this drive", "needs a verified academic profile first": "Get your academic profile verified first" }[problem];
        throw conflict(said || "The CTC rule blocks this drive, and a referral can't change that");
    }

    const now = new Date();
    const existing = await PlacementReferral.findOne({ drive: drive._id, student: actor._id }).lean();
    if (existing?.status === R.PENDING) throw conflict("You've already asked for a referral. The coordinator will decide soon.");
    if (existing?.status === R.DECLINED) throw conflict("The coordinator declined your referral for this drive, and that decision is final");
    let referral;
    if (existing) {
        // Closed when referrals were turned off; they're on again.
        referral = await PlacementReferral.findOneAndUpdate(
            { _id: existing._id, status: R.CLOSED },
            { $set: { status: R.PENDING, reason: text, requestedAt: now, decidedAt: null, decidedBy: null } },
            { returnDocument: "after" }
        );
    } else {
        referral = await PlacementReferral.create({ drive: drive._id, student: actor._id, reason: text, requestedAt: now }).catch((error) => {
            if (error.code === 11000) return null;
            throw error;
        });
    }
    if (!referral) throw conflict("You've already asked for a referral. The coordinator will decide soon.");

    // Referrals turned off, or the deadline passed, while this was being saved.
    const current = await PlacementDrive.findById(drive._id).select("status referralsAllowed").lean();
    if (current.status !== D.PUBLISHED || !current.referralsAllowed) {
        await PlacementReferral.updateOne({ _id: referral._id, status: R.PENDING }, { $set: { status: R.CLOSED, decidedAt: now } });
        throw conflict("Referrals for this drive have just closed");
    }
    await audit(AUDIT_ACTIONS.PLACEMENT_REFERRAL_REQUESTED, actor, referral);
    await mailer.referralRequested(drive, actor);
    return { status: referral.status, reason: referral.reason, requestedAt: referral.requestedAt };
};

const listReferrals = async (actor, driveId) => {
    const drive = await loadViewable(actor, driveId);
    const rows = await PlacementReferral.find({ drive: drive._id }).populate("student", "name email avatar batchCode departmentCode").populate("decidedBy", "name").sort({ requestedAt: -1 }).lean();
    const known = rows.filter((row) => row.student);
    const students = known.map((row) => row.student);
    const [eligibility, applied] = await Promise.all([
        evaluateStudents(drive, students),
        PlacementApplication.find({ drive: drive._id, status: { $ne: A.WITHDRAWN } }).distinct("applicant")
    ]);
    const hasApplied = new Set(applied.map(String));
    const order = [R.PENDING, R.APPROVED, R.DECLINED, R.CLOSED];
    return known
        .map((row) => ({
            _id: row._id,
            student: { _id: row.student._id, name: row.student.name, avatar: row.student.avatar, batchCode: row.student.batchCode, rollNumber: rollNumberOf(row.student.email) },
            reason: row.reason,
            status: row.status,
            direct: row.direct,
            requestedAt: row.requestedAt,
            decidedAt: row.decidedAt,
            decidedBy: row.decidedBy?.name || null,
            // What the student is missing, so the coordinator knows what they are waiving.
            problems: eligibility.get(String(row.student._id)).reasons,
            applied: hasApplied.has(String(row.student._id))
        }))
        .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
};

const decideReferral = async (actor, referralId, approve) => {
    const existing = await PlacementReferral.findById(referralId).lean();
    if (!existing) throw notFound();
    const drive = await loadManaged(actor, existing.drive);
    assertReferralsOpen(drive);
    const referral = await PlacementReferral.findOneAndUpdate(
        { _id: existing._id, status: R.PENDING },
        { $set: { status: approve ? R.APPROVED : R.DECLINED, decidedBy: actor._id, decidedAt: new Date() } },
        { returnDocument: "after" }
    );
    if (!referral) throw conflict("This request has already been decided");
    await audit(approve ? AUDIT_ACTIONS.PLACEMENT_REFERRAL_APPROVED : AUDIT_ACTIONS.PLACEMENT_REFERRAL_DECLINED, actor, referral);
    await mailer.referralDecided(drive, referral.student, approve);
    return listReferrals(actor, drive._id);
};

/** A coordinator refers a student without a request (or approves the one that is waiting). */
const referDirectly = async (actor, driveId, { student: studentId, reason }) => {
    const drive = await loadManaged(actor, driveId);
    assertReferralsOpen(drive);
    const student = await User.findOne({ _id: studentId, accountType: ACCOUNT_TYPES.STUDENT, isActive: true, isEmailVerified: true, departmentCode: drive.departmentCode });
    if (!student) throw invalid(`Choose a ${drive.departmentCode} student`);
    const existing = await PlacementReferral.findOne({ drive: drive._id, student: student._id }).lean();
    if (existing?.status === R.DECLINED) throw conflict(`${student.name}'s referral was declined, and that decision is final`);
    const problem = referralProblem(await eligibilityOf(drive, student));
    if (problem) throw conflict(`${student.name} ${problem}`);

    const now = new Date();
    const decision = { status: R.APPROVED, decidedBy: actor._id, decidedAt: now };
    let referral;
    if (existing) {
        const direct = existing.status !== R.PENDING;
        referral = await PlacementReferral.findOneAndUpdate({ _id: existing._id, status: { $in: [R.PENDING, R.CLOSED] } }, { $set: { ...decision, direct } }, { returnDocument: "after" });
    } else {
        referral = await PlacementReferral.create({ drive: drive._id, student: student._id, reason: String(reason || "").trim().slice(0, 1000), direct: true, requestedAt: now, ...decision }).catch((error) => {
            if (error.code === 11000) return null;
            throw error;
        });
    }
    if (!referral) throw conflict("This student's referral was just changed. Refresh and try again.");
    await audit(AUDIT_ACTIONS.PLACEMENT_REFERRAL_APPROVED, actor, referral, { direct: referral.direct });
    await mailer.referralDecided(drive, student._id, true, { direct: referral.direct });
    return listReferrals(actor, drive._id);
};

/** Students of the department a coordinator can refer, by name or roll number. */
const findStudents = async (actor, driveId, search) => {
    const drive = await loadManaged(actor, driveId);
    const text = String(search || "").trim();
    if (text.length < 2) return [];
    const students = await User.find({
        accountType: ACCOUNT_TYPES.STUDENT,
        isActive: true,
        isEmailVerified: true,
        departmentCode: drive.departmentCode,
        $or: [{ name: searchRegex(text) }, { email: searchRegex(text) }]
    })
        .select("name email avatar batchCode departmentCode")
        .sort({ name: 1 })
        .limit(10)
        .lean();
    const eligibility = await evaluateStudents(drive, students);
    return students.map((student) => {
        const status = eligibility.get(String(student._id));
        return { _id: student._id, name: student.name, avatar: student.avatar, batchCode: student.batchCode, rollNumber: rollNumberOf(student.email), reasons: status.reasons, problem: referralProblem(status) };
    });
};

module.exports = { requestReferral, listReferrals, decideReferral, referDirectly, findStudents, referralProblem };
