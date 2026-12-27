const AcademicProfile = require("../models/AcademicProfile");
const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementResume = require("../models/PlacementResume");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { AUDIT_ACTIONS, ELIGIBILITY, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D } = require("../constants/Statuses");
const { answerText, readAnswers } = require("../utils/Forms");
const { formatPay } = require("../utils/Pay");
const { parsePagination, paginationMeta, searchRegex } = require("../utils/Query");
const { assertStudent, isAdmin, isStudent } = require("./AuthorizationService");
const { recordAudit } = require("./AuditService");
const { isCoordinatorOf } = require("./PlacementAccessService");
const drives = require("./PlacementDriveService");
const { canApply, criteriaProblems, evaluateDrives } = require("./PlacementEligibilityService");
const lifecycle = require("./PlacementLifecycleService");
const { attach, fileView, media, releaseFile, scopes } = require("./PlacementMediaService");
const mailer = require("./PlacementMailer");
const { referralProblem } = require("./PlacementReferralService");

// Applying to a drive, following the application, and answering an offer — plus the coordinator's list of
// applicants. An application is one resume from the library and answers to the drive's extra questions; it can
// change until the deadline, when it is locked.

const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const conflict = (message) => new AppError(message, 409, ERROR_CODES.INVALID_STATE);
const notFound = (what = "Placement drive") => new AppError(`${what} not found`, 404, ERROR_CODES.NOT_FOUND);

// ---------------------------------------------------------------- Views

const flagView = (flag) => (flag?.note ? { note: flag.note, fixBy: flag.fixBy, flaggedAt: flag.flaggedAt, resolvedAt: flag.resolvedAt } : null);

const offerView = (application, type) =>
    application.offer?.offeredAt
        ? { role: application.offer.role, pay: application.offer.pay, payLabel: formatPay(application.offer.pay, type), respondBy: application.offer.respondBy, offeredAt: application.offer.offeredAt }
        : null;

const myApplicationView = (application) =>
    application &&
    application.status !== A.WITHDRAWN && {
        _id: application._id,
        status: application.status,
        closedReason: application.closedReason,
        referral: application.referral,
        resume: { _id: application.resume.resume, label: application.resume.label, file: fileView(application.resume.file) },
        answers: application.answers,
        flag: application.status === A.APPLIED ? flagView(application.flag) : null,
        offer: offerView(application, application.type),
        offerLetter: fileView(application.offerLetter),
        submittedAt: application.submittedAt,
        lockedAt: application.lockedAt,
        respondedAt: application.respondedAt
    };

/** The rounds as one student may see them: where to go only for the rounds they're shortlisted for. */
const studentRounds = (drive, application, venues) =>
    drive.rounds.map((round) => {
        const result = application?.roundResults.find((item) => String(item.round) === String(round._id));
        const view = drives.roundView(round, venues);
        return result?.shortlisted
            ? { ...view, shortlistedCount: undefined, result: "SHORTLISTED" }
            : { _id: view._id, name: view.name, startAt: view.startAt, endAt: view.endAt, finished: view.finished, started: view.started, result: result ? "NOT_SHORTLISTED" : null };
    });

const isOpen = (drive, now = new Date()) => drive.status === D.PUBLISHED && drive.applyDeadline > now;

/** A drive as a student of its department sees it. */
const studentView = async (actor, drive) => {
    const [found, evaluated, venues] = await Promise.all([PlacementApplication.findOne({ drive: drive._id, applicant: actor._id }).lean(), evaluateDrives(actor, [drive]), drives.venuesOf([drive])]);
    const application = found && found.status !== A.WITHDRAWN ? found : null;
    const { eligibility, referral } = evaluated.get(String(drive._id));
    const open = isOpen(drive);
    return {
        ...drives.baseView(drive),
        viewer: "STUDENT",
        canManage: false,
        open,
        eligibility,
        referral: referral && { status: referral.status, reason: referral.reason, direct: referral.direct, requestedAt: referral.requestedAt },
        canRequestReferral: open && drive.referralsAllowed && !application && referralProblem(eligibility) === null && (!referral || referral.status === "CLOSED"),
        canApply: open && !application && canApply(eligibility),
        application: application && { ...myApplicationView(application), canEdit: open && application.status === A.APPLIED && !application.lockedAt },
        rounds: studentRounds(drive, application, venues)
    };
};

/** A drive's page, for whoever is looking. */
const getDrive = async (actor, id) => {
    const drive = await drives.loadDrive(id);
    if (isStudent(actor)) {
        if (drive.status === D.DRAFT || drive.departmentCode !== actor.departmentCode) throw notFound();
        return studentView(actor, drive);
    }
    return drives.staffView(actor, await drives.loadViewable(actor, id));
};

// ---------------------------------------------------------------- Applying

const loadForStudent = async (actor, driveId) => {
    assertStudent(actor, "Only students can apply to drives");
    const drive = await drives.loadDrive(driveId);
    if (drive.status === D.DRAFT || drive.departmentCode !== actor.departmentCode) throw notFound();
    return drive;
};

const chosenResume = async (actor, resumeId) => {
    const resume = await PlacementResume.findOne({ _id: resumeId, user: actor._id }).lean();
    if (!resume) throw invalid("Choose a resume from your library");
    return resume;
};
const NO_RESUME = { resume: null, label: "", file: null };
const resumeField = (resume) => ({ resume: resume._id, label: resume.label, file: resume.file });

const audit = (action, actor, application, metadata = {}) =>
    recordAudit({ action, actor: actor._id, targetType: "PlacementApplication", targetId: application._id, metadata: { driveId: application.drive, ...metadata } });

/** Applications submitted in the drive's last moments may miss the lock that ran at the deadline. */
const lockIfClosed = async (driveId) => {
    const drive = await PlacementDrive.findById(driveId);
    const current = await lifecycle.closeIfDue(drive);
    if (current.status !== D.PUBLISHED) await lifecycle.lockApplications(current);
    return current;
};

const apply = async (actor, driveId, { resumeId, answers }) => {
    const drive = await loadForStudent(actor, driveId);
    if (!isOpen(drive)) throw new AppError("Applications for this drive are closed", 409, ERROR_CODES.REGISTRATION_CLOSED);
    const existing = await PlacementApplication.findOne({ drive: drive._id, applicant: actor._id }).lean();
    if (existing && existing.status !== A.WITHDRAWN) throw new AppError("You've already applied to this drive", 409, ERROR_CODES.CONFLICT);
    const { eligibility } = (await evaluateDrives(actor, [drive])).get(String(drive._id));
    if (!canApply(eligibility)) throw new AppError(eligibility.reasons[0] || "You're not eligible for this drive", 403, ERROR_CODES.NOT_ELIGIBLE, { reasons: eligibility.reasons });

    const resume = await chosenResume(actor, resumeId);
    const profile = await AcademicProfile.findOne({ user: actor._id }).lean();
    const fields = {
        referral: eligibility.status === ELIGIBILITY.REFERRED,
        snapshot: lifecycle.snapshotOf(actor, profile),
        resume: resumeField(resume),
        answers: readAnswers(drive.questions, answers),
        status: A.APPLIED,
        submittedAt: new Date()
    };
    let application;
    if (existing) {
        application = await PlacementApplication.findOneAndUpdate({ _id: existing._id, status: A.WITHDRAWN }, { $set: fields, $unset: { flag: 1 } }, { returnDocument: "after", runValidators: true });
    } else {
        application = await PlacementApplication.create({ drive: drive._id, type: drive.type, departmentCode: drive.departmentCode, applicant: actor._id, ...fields }).catch((error) => {
            if (error.code === 11000) return null;
            throw error;
        });
    }
    if (!application) throw new AppError("You've already applied to this drive", 409, ERROR_CODES.CONFLICT);

    // The resume was removed from the library (in another tab) before this application could hold on to it.
    if (!(await PlacementResume.exists({ _id: resume._id }))) {
        await PlacementApplication.updateOne({ _id: application._id }, { $set: { status: A.WITHDRAWN, resume: NO_RESUME, answers: [] } });
        await releaseFile(resume.file);
        throw invalid("That resume was just removed from your library. Choose another one.");
    }
    await lockIfClosed(drive._id);
    await audit(AUDIT_ACTIONS.PLACEMENT_APPLIED, actor, application, { referral: fields.referral, resume: resume.label });
    await mailer.applicationReceived(drive, actor, resume.label);
    return getDrive(actor, drive._id);
};

const loadEditable = async (actor, driveId) => {
    const drive = await loadForStudent(actor, driveId);
    const application = await PlacementApplication.findOne({ drive: drive._id, applicant: actor._id, status: { $ne: A.WITHDRAWN } }).lean();
    if (!application) throw notFound("Application");
    if (!isOpen(drive) || application.lockedAt || application.status !== A.APPLIED) throw conflict("The deadline has passed, so your application is locked");
    return { drive, application };
};
const EDITABLE = { status: A.APPLIED, lockedAt: null };
const justLocked = () => conflict("The deadline has just passed, so your application is locked");

/** Swaps the resume and / or changes the answers. This also answers a coordinator's correction request. */
const updateApplication = async (actor, driveId, { resumeId, answers }) => {
    const { drive, application } = await loadEditable(actor, driveId);
    const set = {};
    let resume = null;
    if (resumeId && String(resumeId) !== String(application.resume.resume)) {
        resume = await chosenResume(actor, resumeId);
        set.resume = resumeField(resume);
    }
    if (answers !== undefined) set.answers = readAnswers(drive.questions, answers);
    if (!Object.keys(set).length) throw invalid("Choose another resume or change an answer");
    const flagged = application.flag?.note && !application.flag.resolvedAt;
    if (flagged) set["flag.resolvedAt"] = new Date();

    const saved = await PlacementApplication.updateOne({ _id: application._id, ...EDITABLE }, { $set: set }, { runValidators: true });
    if (!saved.matchedCount) throw justLocked();
    if (resume) {
        if (!(await PlacementResume.exists({ _id: resume._id }))) {
            await PlacementApplication.updateOne({ _id: application._id, ...EDITABLE }, { $set: { resume: application.resume } });
            await releaseFile(resume.file);
            throw invalid("That resume was just removed from your library. Choose another one.");
        }
        await releaseFile(application.resume.file);
    }
    await audit(AUDIT_ACTIONS.PLACEMENT_APPLICATION_UPDATED, actor, application, { resume: resume?.label || null });
    if (flagged && application.flag.flaggedBy) await mailer.flagResolved(drive, actor, application.flag.flaggedBy);
    return getDrive(actor, drive._id);
};

const withdraw = async (actor, driveId) => {
    const { drive, application } = await loadEditable(actor, driveId);
    const saved = await PlacementApplication.updateOne({ _id: application._id, ...EDITABLE }, { $set: { status: A.WITHDRAWN, resume: NO_RESUME, answers: [], referral: false }, $unset: { flag: 1 } });
    if (!saved.matchedCount) throw justLocked();
    await releaseFile(application.resume.file);
    await audit(AUDIT_ACTIONS.PLACEMENT_APPLICATION_WITHDRAWN, actor, application);
    return getDrive(actor, drive._id);
};

/** Everything the student has applied to, newest first. */
const listMine = async (actor) => {
    assertStudent(actor, "Only students have placement applications");
    await lifecycle.expireOffers(new Date(), { applicant: actor._id });
    const applications = await PlacementApplication.find({ applicant: actor._id, status: { $ne: A.WITHDRAWN } }).sort({ submittedAt: -1 }).lean();
    const rows = await PlacementDrive.find({ _id: { $in: applications.map((application) => application.drive) } }).lean();
    const driveOf = new Map(rows.map((drive) => [String(drive._id), drive]));
    return applications
        .filter((application) => driveOf.has(String(application.drive)))
        .map((application) => {
            const drive = driveOf.get(String(application.drive));
            const last = [...drive.rounds].reverse().find((round) => application.roundResults.some((item) => String(item.round) === String(round._id)));
            return {
                ...myApplicationView(application),
                answers: undefined,
                lastRound: last ? { name: last.name, startAt: last.startAt, finished: drives.roundOver(last) } : null,
                drive: {
                    _id: drive._id,
                    type: drive.type,
                    status: drive.status,
                    company: { name: drive.company.name, logo: drive.company.logo },
                    roles: drive.offer.roles,
                    payLabel: formatPay(drive.offer.pay, drive.type),
                    applyDeadline: drive.applyDeadline
                }
            };
        });
};

// ---------------------------------------------------------------- Offers

const loadOffer = async (actor, applicationId) => {
    assertStudent(actor, "Only students answer offers");
    await lifecycle.expireOffers(new Date(), { _id: applicationId, applicant: actor._id });
    const application = await PlacementApplication.findOne({ _id: applicationId, applicant: actor._id });
    if (!application) throw notFound("Application");
    return application;
};

const respondToOffer = async (actor, applicationId, accept, { offerLetter } = {}) => {
    const application = await loadOffer(actor, applicationId);
    if (application.status !== A.OFFERED) {
        throw conflict(application.closedReason === "NO_RESPONSE" ? "The time to answer this offer has passed" : [A.ACCEPTED, A.DECLINED].includes(application.status) ? "You've already answered this offer" : "There is no offer to answer");
    }
    const letter = accept && offerLetter ? attach(offerLetter, scopes.offer(application._id), actor._id, "Offer letter.pdf") : null;
    const now = new Date();
    const answered = await PlacementApplication.findOneAndUpdate(
        { _id: application._id, status: A.OFFERED, "offer.respondBy": { $gt: now } },
        { $set: { status: accept ? A.ACCEPTED : A.DECLINED, respondedAt: now, ...(letter ? { offerLetter: letter } : {}) } },
        { returnDocument: "after" }
    );
    if (!answered) {
        if (letter) await releaseFile(letter);
        throw conflict("This offer has already been answered, or its time has passed");
    }
    if (accept) await lifecycle.ensureRecord(answered);
    const drive = await PlacementDrive.findById(application.drive);
    await audit(accept ? AUDIT_ACTIONS.PLACEMENT_OFFER_ACCEPTED : AUDIT_ACTIONS.PLACEMENT_OFFER_DECLINED, actor, application, { role: application.offer.role, pay: application.offer.pay });
    await mailer.offerAnswered(drive, actor, accept);
    await lifecycle.completeIfSettled(drive._id);
    return getDrive(actor, drive._id);
};

/** The offer letter can also be added (or replaced) after accepting. */
const saveOfferLetter = async (actor, applicationId, { media: upload }) => {
    const application = await loadOffer(actor, applicationId);
    if (application.status !== A.ACCEPTED) throw conflict("Accept the offer first");
    const letter = attach(upload, scopes.offer(application._id), actor._id, "Offer letter.pdf");
    const old = application.offerLetter?.toObject?.() || null;
    await PlacementApplication.updateOne({ _id: application._id, status: A.ACCEPTED }, { $set: { offerLetter: letter } });
    if (old?.key && old.key !== letter.key) await releaseFile(old);
    return getDrive(actor, application.drive);
};

// ---------------------------------------------------------------- Coordinator: applicants and flags

/** One applicant as the coordinator sees them. */
const applicantView = (drive, application) => {
    const problems = application.referral ? [] : criteriaProblems(drive, application.snapshot, application.snapshot.batchCode);
    return {
        _id: application._id,
        applicant: application.applicant,
        snapshot: application.snapshot,
        referral: application.referral,
        // Marks re-verified lower after applying: the coordinator should know before shortlisting.
        criteriaProblems: problems,
        resume: { label: application.resume.label, file: fileView(application.resume.file) },
        answers: drive.questions.map((question) => ({ label: question.label, type: question.type, text: answerText(question, application.answers.find((answer) => String(answer.question) === String(question._id))) })),
        status: application.status,
        closedReason: application.closedReason,
        flag: flagView(application.flag),
        rounds: application.roundResults.map((result) => ({ name: drive.rounds.find((round) => String(round._id) === String(result.round))?.name || "Round", shortlisted: result.shortlisted })),
        offer: offerView(application, drive.type),
        offerLetter: fileView(application.offerLetter),
        submittedAt: application.submittedAt,
        lockedAt: application.lockedAt,
        respondedAt: application.respondedAt
    };
};

const listApplications = async (actor, driveId, query = {}) => {
    const drive = await drives.loadViewable(actor, driveId);
    const pagination = parsePagination(query, { defaultLimit: 25, maxLimit: 200 });
    const filter = { drive: drive._id, status: { $ne: A.WITHDRAWN } };
    if (Object.values(A).includes(query.status) && query.status !== A.WITHDRAWN) filter.status = query.status;
    if (query.source === "REFERRAL") filter.referral = true;
    if (query.source === "FLAGGED") Object.assign(filter, { "flag.note": { $ne: null }, "flag.resolvedAt": null });
    if (query.search) filter.$or = [{ "snapshot.name": searchRegex(query.search) }, { "snapshot.email": searchRegex(query.search) }];
    const [items, total] = await Promise.all([
        PlacementApplication.find(filter).sort({ "snapshot.rollNumber": 1 }).skip(pagination.skip).limit(pagination.limit).lean(),
        PlacementApplication.countDocuments(filter)
    ]);
    return { items: items.map((application) => applicantView(drive, application)), ...paginationMeta(pagination, total) };
};

const loadForReview = async (actor, applicationId) => {
    const application = await PlacementApplication.findById(applicationId).lean();
    if (!application) throw notFound("Application");
    const drive = await drives.loadManaged(actor, application.drive);
    if (!isOpen(drive) || application.status !== A.APPLIED || application.lockedAt) throw conflict("Applications can only be flagged before the deadline");
    return { drive, application };
};

/** Asks the student to correct something before the deadline. */
const flagApplication = async (actor, applicationId, { note, fixBy }) => {
    const { drive, application } = await loadForReview(actor, applicationId);
    const text = String(note || "").trim();
    if (text.length < 5 || text.length > 500) throw invalid("Say what needs fixing, in 5 to 500 characters");
    const by = new Date(fixBy);
    if (!fixBy || Number.isNaN(by.getTime()) || by <= new Date()) throw invalid("Choose a fix-by time in the future");
    if (by > drive.applyDeadline) throw invalid("The fix-by time must be before the apply deadline");
    const flag = { note: text, fixBy: by, flaggedBy: actor._id, flaggedAt: new Date(), resolvedAt: null };
    const saved = await PlacementApplication.findOneAndUpdate({ _id: application._id, ...EDITABLE }, { $set: { flag } }, { returnDocument: "after" }).lean();
    if (!saved) throw conflict("This application was just locked or withdrawn");
    await audit(AUDIT_ACTIONS.PLACEMENT_APPLICATION_FLAGGED, actor, application);
    await mailer.applicationFlagged(drive, application.applicant, flag);
    return applicantView(drive, saved);
};

const clearFlag = async (actor, applicationId) => {
    const { drive, application } = await loadForReview(actor, applicationId);
    const saved = await PlacementApplication.findOneAndUpdate({ _id: application._id, ...EDITABLE }, { $unset: { flag: 1 } }, { returnDocument: "after" }).lean();
    if (!saved) throw conflict("This application was just locked or withdrawn");
    return applicantView(drive, saved);
};

// ---------------------------------------------------------------- Uploads

/** Who may upload a file, and for what. */
const scopeFor = async (actor, { purpose, department, application }) => {
    if (purpose === "RESUME" && isStudent(actor)) return scopes.resume(actor._id);
    if (purpose === "JD" && !isAdmin(actor) && (await isCoordinatorOf(actor, department))) return scopes.jd(String(department).toUpperCase());
    if (purpose === "OFFER_LETTER" && isStudent(actor) && (await PlacementApplication.exists({ _id: application, applicant: actor._id, status: { $in: [A.OFFERED, A.ACCEPTED] } }))) return scopes.offer(application);
    throw new AppError("You can't upload this file", 403, ERROR_CODES.FORBIDDEN);
};

const createUploadTicket = async (actor, request) => media.createUploadTicket(await scopeFor(actor, request), String(actor._id), "DOCUMENT", "pdf");

const uploadLocalFile = async (actor, scope, file) => {
    if (media.providerName() !== "local") throw new AppError("Files are uploaded directly to cloud storage", 400, ERROR_CODES.UPLOAD_ERROR);
    const [, kind, id] = /^(resume|jd|offer)-([A-Za-z0-9]+)$/.exec(scope) || [];
    const request = { resume: { purpose: "RESUME" }, jd: { purpose: "JD", department: id }, offer: { purpose: "OFFER_LETTER", application: id } }[kind];
    if (!request || (await scopeFor(actor, request)) !== scope) throw new AppError("You can't upload this file", 403, ERROR_CODES.FORBIDDEN);
    return { provider: "local", ...(await media.saveLocalFile(file, scope, String(actor._id), { ext: "pdf" })) };
};

module.exports = {
    getDrive,
    studentRounds,
    myApplicationView,
    isOpen,
    apply,
    updateApplication,
    withdraw,
    listMine,
    respondToOffer,
    saveOfferLetter,
    listApplications,
    applicantView,
    flagApplication,
    clearFlag,
    createUploadTicket,
    uploadLocalFile
};
