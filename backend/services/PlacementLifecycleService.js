const AcademicProfile = require("../models/AcademicProfile");
const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementRecord = require("../models/PlacementRecord");
const PlacementReferral = require("../models/PlacementReferral");
const User = require("../models/User");
const { AUDIT_ACTIONS, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_CLOSED_REASONS: CLOSED, PLACEMENT_DRIVE_STATUS: D, REFERRAL_STATUS } = require("../constants/Statuses");
const { rollNumberOf } = require("../utils/UniversityRules");
const { recordAudit } = require("./AuditService");
const { isVerified } = require("./PlacementEligibilityService");
const mailer = require("./PlacementMailer");

// Steps a drive goes through on its own. MongoDB may run without transactions here, so each step first claims its
// change with one conditional update and then does the rest in a way that can safely be repeated: if the server
// stops halfway, the next visit or sweep (PlacementReminderService) finishes the job.

const MARKS = ["cgpa", "activeBacklogs", "tenth", "twelfth", "diploma"];

/** The student's details as a company gets them. Marks come from the verified profile. */
const snapshotOf = (user, marks) => ({
    name: user.name,
    email: user.email,
    rollNumber: rollNumberOf(user.email),
    phone: user.phone || null,
    departmentCode: user.departmentCode,
    batchCode: user.batchCode,
    ...Object.fromEntries(MARKS.map((field) => [field, marks?.[field] ?? null]))
});

/** Freezes every application of a drive whose deadline has passed. */
const lockApplications = async (drive) => {
    const now = new Date();
    const open = await PlacementApplication.find({ drive: drive._id, lockedAt: null, status: { $ne: A.WITHDRAWN } }).select("applicant snapshot").lean();
    if (open.length) {
        const ids = open.map((application) => application.applicant);
        const [users, profiles] = await Promise.all([User.find({ _id: { $in: ids } }).select("name email phone departmentCode batchCode").lean(), AcademicProfile.find({ user: { $in: ids } }).lean()]);
        const userOf = new Map(users.map((user) => [String(user._id), user]));
        const profileOf = new Map(profiles.map((profile) => [String(profile.user), profile]));
        await PlacementApplication.bulkWrite(
            open.map((application) => {
                const user = userOf.get(String(application.applicant));
                const profile = profileOf.get(String(application.applicant));
                // Marks edited after applying and not verified again don't count: keep the ones applied with.
                const snapshot = user ? snapshotOf(user, isVerified(profile, now) ? profile : application.snapshot) : application.snapshot;
                return { updateOne: { filter: { _id: application._id, lockedAt: null }, update: { $set: { lockedAt: drive.lockedAt || now, snapshot } } } };
            })
        );
    }
    await PlacementReferral.updateMany({ drive: drive._id, status: REFERRAL_STATUS.PENDING }, { $set: { status: REFERRAL_STATUS.CLOSED, decidedAt: now } });
    await PlacementDrive.updateOne({ _id: drive._id }, { $set: { applicationsLocked: true } });
};

/** Closes a drive whose deadline has passed. Called on every visit and by the sweep; returns the current drive. */
const closeIfDue = async (drive, now = new Date()) => {
    if (drive.status === D.PUBLISHED && drive.applyDeadline <= now) {
        const closed = await PlacementDrive.findOneAndUpdate({ _id: drive._id, status: D.PUBLISHED, applyDeadline: { $lte: now } }, { $set: { status: D.APPLICATIONS_CLOSED, lockedAt: now } }, { returnDocument: "after" });
        if (closed) {
            await lockApplications(closed);
            const count = await PlacementApplication.countDocuments({ drive: drive._id, status: { $ne: A.WITHDRAWN } });
            await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_CLOSED, actor: closed.createdBy, targetType: "PlacementDrive", targetId: closed._id, fromState: D.PUBLISHED, toState: D.APPLICATIONS_CLOSED, metadata: { applications: count } });
            await mailer.applicationsClosed(closed, count);
        }
        return PlacementDrive.findById(drive._id);
    }
    if (![D.DRAFT, D.PUBLISHED].includes(drive.status) && !drive.applicationsLocked) {
        await lockApplications(drive);
        return PlacementDrive.findById(drive._id);
    }
    return drive;
};

const applicantsOf = async (filter) => (await PlacementApplication.find(filter).select("applicant").lean()).map((application) => application.applicant);

/** Writes a published round's result onto every application still in the running, then tells everyone once. */
const applyRound = async (drive, round) => {
    const running = { drive: drive._id, status: { $in: [A.APPLIED, A.SHORTLISTED] }, "roundResults.round": { $ne: round._id } };
    const result = (shortlisted) => ({ $push: { roundResults: { round: round._id, shortlisted, publishedAt: round.publishedAt } } });
    await PlacementApplication.updateMany({ ...running, _id: { $in: round.shortlist } }, { $set: { status: A.SHORTLISTED }, ...result(true) });
    await PlacementApplication.updateMany({ ...running, _id: { $nin: round.shortlist } }, { $set: { status: A.NOT_SHORTLISTED, closedReason: CLOSED.NOT_SHORTLISTED }, ...result(false) });

    const claimed = await PlacementDrive.updateOne({ _id: drive._id, rounds: { $elemMatch: { _id: round._id, applied: false } } }, { $set: { "rounds.$.applied": true } });
    if (!claimed.modifiedCount) return;
    const outcome = (shortlisted) => ({ drive: drive._id, roundResults: { $elemMatch: { round: round._id, shortlisted } } });
    await mailer.roundPublished(drive, round, await applicantsOf(outcome(true)), await applicantsOf(outcome(false)));
};

/** The permanent record of an accepted offer. Safe to repeat: there is one per application. */
const ensureRecord = async (application) => {
    const drive = await PlacementDrive.findById(application.drive).lean();
    try {
        await PlacementRecord.create({
            application: application._id,
            drive: drive._id,
            student: application.applicant,
            type: drive.type,
            academicYear: drive.academicYear,
            companyName: drive.company.name,
            companyKey: drive.company.key,
            sector: drive.company.sector || "",
            role: application.offer.role,
            pay: application.offer.pay,
            location: drive.offer.location || "",
            batchCode: application.snapshot.batchCode,
            departmentCode: drive.departmentCode,
            referral: application.referral,
            acceptedAt: application.respondedAt || new Date()
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
    await PlacementApplication.updateOne({ _id: application._id }, { $set: { recordedAt: new Date() } });
};

/** Finalists nobody chose: told once, and still open to a later offer until the drive is completed. */
const closeFinalists = async (drive) => {
    const waiting = { drive: drive._id, status: { $in: [A.APPLIED, A.SHORTLISTED] } };
    const userIds = await applicantsOf(waiting);
    if (!userIds.length) return 0;
    await PlacementApplication.updateMany(waiting, { $set: { status: A.NOT_SHORTLISTED, closedReason: CLOSED.NOT_SELECTED } });
    await mailer.notSelected(drive, userIds);
    return userIds.length;
};

/** Completes the drive by itself once offers have gone out and there is nobody left who could be offered a place. */
const completeIfSettled = async (driveId) => {
    const open = await PlacementApplication.exists({
        drive: driveId,
        $or: [{ status: { $in: [A.APPLIED, A.SHORTLISTED, A.OFFERED] } }, { closedReason: { $in: [CLOSED.NOT_SELECTED, CLOSED.NO_RESPONSE] } }]
    });
    if (open) return;
    const drive = await PlacementDrive.findOneAndUpdate(
        { _id: driveId, status: D.IN_ROUNDS, finalSelectionAt: { $ne: null } },
        { $set: { status: D.COMPLETED, completedAt: new Date() } },
        { returnDocument: "after" }
    );
    if (drive) await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_COMPLETED, actor: drive.createdBy, targetType: "PlacementDrive", targetId: drive._id, fromState: D.IN_ROUNDS, toState: D.COMPLETED });
};

/** Offers left unanswered at their deadline count as declined. */
const expireOffers = async (now = new Date(), filter = {}) => {
    const due = await PlacementApplication.find({ ...filter, status: A.OFFERED, "offer.respondBy": { $lte: now } }).populate("applicant", "name email");
    let expired = 0;
    for (const application of due) {
        const claimed = await PlacementApplication.updateOne(
            { _id: application._id, status: A.OFFERED, "offer.respondBy": { $lte: now } },
            { $set: { status: A.DECLINED, closedReason: CLOSED.NO_RESPONSE, respondedAt: now } }
        );
        if (!claimed.modifiedCount) continue;
        expired += 1;
        const drive = await PlacementDrive.findById(application.drive);
        await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_OFFER_EXPIRED, actor: drive.createdBy, targetType: "PlacementApplication", targetId: application._id, metadata: { driveId: drive._id } });
        if (application.applicant) await mailer.offerExpired(drive, application.applicant);
        await completeIfSettled(drive._id);
    }
    return expired;
};

module.exports = { snapshotOf, lockApplications, closeIfDue, applyRound, ensureRecord, closeFinalists, completeIfSettled, expireOffers };
