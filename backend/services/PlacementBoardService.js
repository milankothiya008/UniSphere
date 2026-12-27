const AcademicProfile = require("../models/AcademicProfile");
const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementRecord = require("../models/PlacementRecord");
const PlacementReferral = require("../models/PlacementReferral");
const PlacementResume = require("../models/PlacementResume");
const { ACADEMIC_PROFILE_STATUS, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D, REFERRAL_STATUS } = require("../constants/Statuses");
const { semesterOf } = require("../utils/AcademicYear");
const { formatPay } = require("../utils/Pay");
const { assertStudent } = require("./AuthorizationService");
const { coordinatorDepartments, coordinatorIds } = require("./PlacementAccessService");
const { isOpen, listMine } = require("./PlacementApplicationService");
const { closeDue, roundOver, roundView, venuesOf } = require("./PlacementDriveService");
const { evaluateDrives } = require("./PlacementEligibilityService");
const { profileView } = require("./PlacementProfileService");

// The placement board a student opens, and the "needs attention" counts a coordinator sees.

const RESULT_DAYS = 30;

const driveCard = (drive) => ({
    _id: drive._id,
    type: drive.type,
    status: drive.status,
    company: { name: drive.company.name, logo: drive.company.logo, sector: drive.company.sector },
    offer: { roles: drive.offer.roles, payLabel: formatPay(drive.offer.pay, drive.type), location: drive.offer.location, ppoPossible: drive.offer.ppoPossible },
    batch: drive.criteria.batch,
    applyDeadline: drive.applyDeadline,
    publishedAt: drive.publishedAt
});

/** Round id → how the student did, for the rounds they were considered for. */
const roundOutcomes = async (userId) =>
    new Map(
        (await PlacementApplication.find({ applicant: userId }).select("roundResults").lean()).flatMap((application) =>
            application.roundResults.map((result) => [String(result.round), result.shortlisted ? "SHORTLISTED" : "NOT_SHORTLISTED"])
        )
    );

/** Open drives with the student's own status, the rounds coming up, and the latest results. */
const getBoard = async (actor) => {
    assertStudent(actor, "The placement board is for students");
    await closeDue({ departmentCode: actor.departmentCode });
    const now = new Date();
    const mine = await listMine(actor);
    const referred = await PlacementReferral.find({ student: actor._id, status: { $in: [REFERRAL_STATUS.PENDING, REFERRAL_STATUS.APPROVED] } }).distinct("drive");
    const appliedTo = new Map(mine.map((application) => [String(application.drive._id), application]));

    // Drives for the student's batch, plus any other they were referred to or applied for.
    const drives = await PlacementDrive.find({
        departmentCode: actor.departmentCode,
        status: { $in: [D.PUBLISHED, D.APPLICATIONS_CLOSED, D.IN_ROUNDS, D.COMPLETED] },
        $or: [{ "criteria.batch": actor.batchCode }, { _id: { $in: [...referred, ...appliedTo.keys()] } }]
    })
        .sort({ applyDeadline: 1 })
        .lean();
    const open = drives.filter((drive) => isOpen(drive, now));
    const [evaluated, venues, profile, resumes, records, coordinators, considered] = await Promise.all([
        evaluateDrives(actor, open),
        venuesOf(drives),
        AcademicProfile.findOne({ user: actor._id }).lean(),
        PlacementResume.countDocuments({ user: actor._id }),
        PlacementRecord.find({ student: actor._id }).sort({ acceptedAt: -1 }).lean(),
        coordinatorIds(actor.departmentCode),
        roundOutcomes(actor._id)
    ]);

    const upcoming = [];
    const results = [];
    const since = now.getTime() - RESULT_DAYS * 86400000;
    for (const drive of drives) {
        const application = appliedTo.get(String(drive._id));
        for (const round of drive.rounds) {
            const outcome = considered.get(String(round._id)) || null;
            if (outcome === "SHORTLISTED" && !roundOver(round, now)) upcoming.push({ ...roundView(round, venues, now), shortlistedCount: undefined, drive: driveCard(drive) });
            if (round.publishedAt.getTime() >= since) {
                results.push({ key: String(round._id), kind: "ROUND", name: round.name, at: round.publishedAt, count: round.shortlist.length, mine: outcome, drive: driveCard(drive) });
            }
        }
        if (drive.finalSelectionAt && drive.finalSelectionAt.getTime() >= since) {
            results.push({ key: `${drive._id}-final`, kind: "FINAL", name: "Final selection", at: drive.finalSelectionAt, mine: application?.offer ? "OFFERED" : application ? "NOT_SELECTED" : null, drive: driveCard(drive) });
        }
    }

    return {
        profile: profileView(profile),
        resumes,
        records: records.map((record) => ({ _id: record._id, type: record.type, company: record.companyName, role: record.role, payLabel: formatPay(record.pay, record.type), location: record.location, academicYear: record.academicYear, acceptedAt: record.acceptedAt })),
        hasCoordinator: coordinators.length > 0,
        open: open.map((drive) => {
            const application = appliedTo.get(String(drive._id));
            const { eligibility, referral } = evaluated.get(String(drive._id));
            return { ...driveCard(drive), eligibility, referral: referral?.status || null, application: application ? { status: application.status, flag: application.flag } : null };
        }),
        offers: mine.filter((application) => application.status === A.OFFERED),
        upcoming: upcoming.sort((a, b) => a.startAt - b.startAt),
        results: results.sort((a, b) => b.at - a.at).slice(0, 10)
    };
};

/** What needs doing in each department the coordinator runs. */
const attention = async (actor) => {
    const codes = await coordinatorDepartments(actor);
    if (!codes.length) return [];
    await closeDue({ departmentCode: { $in: codes } });
    const now = new Date();
    const current = semesterOf(now);
    return Promise.all(
        codes.map(async (departmentCode) => {
            const drives = await PlacementDrive.find({ departmentCode, status: { $ne: D.COMPLETED } }).lean();
            const running = drives.filter((drive) => [D.APPLICATIONS_CLOSED, D.IN_ROUNDS].includes(drive.status));
            const [profiles, referrals] = await Promise.all([
                AcademicProfile.countDocuments({ departmentCode, $or: [{ status: ACADEMIC_PROFILE_STATUS.PENDING }, { verifiedSemester: { $lt: current } }] }),
                PlacementReferral.countDocuments({ drive: { $in: drives.filter((drive) => drive.status === D.PUBLISHED).map((drive) => drive._id) }, status: REFERRAL_STATUS.PENDING })
            ]);
            return {
                departmentCode,
                drafts: drives.filter((drive) => drive.status === D.DRAFT).length,
                open: drives.filter((drive) => drive.status === D.PUBLISHED).length,
                profilesToVerify: profiles,
                pendingReferrals: referrals,
                // Closed drives waiting for the next shortlist, final selection or completion.
                waiting: running
                    .filter((drive) => !drive.rounds.length || roundOver(drive.rounds[drive.rounds.length - 1], now))
                    .map((drive) => ({ _id: drive._id, company: drive.company.name, step: drive.finalSelectionAt ? "OFFERS" : drive.rounds.length ? "NEXT_ROUND" : "SHORTLIST" }))
            };
        })
    );
};

module.exports = { getBoard, attention };
