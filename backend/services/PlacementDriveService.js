const mongoose = require("mongoose");
const AcademicBatch = require("../models/AcademicBatch");
const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementReferral = require("../models/PlacementReferral");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { AUDIT_ACTIONS, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D, PLACEMENT_TYPES, REFERRAL_STATUS, REVIEW_SECTIONS } = require("../constants/Statuses");
const { academicYearOf } = require("../utils/AcademicYear");
const { normalizeQuestions } = require("../utils/Forms");
const { formatPay, MAX_PAY } = require("../utils/Pay");
const { parsePagination, paginationMeta, searchRegex } = require("../utils/Query");
const { isAdmin } = require("./AuthorizationService");
const { recordAudit } = require("./AuditService");
const access = require("./PlacementAccessService");
const { evaluateStudents } = require("./PlacementEligibilityService");
const { closeIfDue } = require("./PlacementLifecycleService");
const { attach, fileView, releaseFile, scopes } = require("./PlacementMediaService");
const mailer = require("./PlacementMailer");

// Drives from the coordinator's side: drafting, reusing an earlier drive, publishing, and the few things that may
// still change while applications are open.

const HOUR = 3600000;
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const conflict = (message) => new AppError(message, 409, ERROR_CODES.INVALID_STATE);
const notFound = () => new AppError("Placement drive not found", 404, ERROR_CODES.NOT_FOUND);
const changedMeanwhile = () => new AppError("Someone else just changed this drive. Refresh the page and try again.", 409, ERROR_CODES.CONFLICT);

/** How the same company is recognised across drives: its name without case, spaces or punctuation. */
const companyKey = (name) => {
    const text = String(name || "").trim().toLowerCase();
    return text.normalize("NFKD").replace(/[^a-z0-9]+/g, "") || text;
};

const loadDrive = async (id) => {
    const drive = mongoose.isValidObjectId(id) ? await PlacementDrive.findById(id) : null;
    if (!drive) throw notFound();
    return closeIfDue(drive);
};

/** A drive the signed-in coordinator runs. */
const loadManaged = async (actor, id) => {
    const drive = await loadDrive(id);
    await access.assertCoordinator(actor, drive.departmentCode);
    return drive;
};

/** A drive the signed-in coordinator runs, or any published one for the admin. */
const loadViewable = async (actor, id) => {
    const drive = await loadDrive(id);
    await access.assertCanView(actor, drive.departmentCode);
    if (isAdmin(actor) && drive.status === D.DRAFT) throw notFound();
    return drive;
};

// ---------------------------------------------------------------- Reading the form

const text = (value, max, label) => {
    const out = String(value ?? "").trim();
    if (out.length > max) throw invalid(`${label} can be up to ${max} characters`);
    return out;
};

const number = (value, { label, max, whole = false }) => {
    if (value === null || value === undefined || value === "") return null;
    const out = Number(value);
    if (!Number.isFinite(out) || out < 0 || out > max || (whole && !Number.isInteger(out))) throw invalid(`${label} must be ${whole ? "a whole number" : "a number"} from 0 to ${max}`);
    return whole ? out : Math.round(out * 100) / 100;
};

const date = (value, label) => {
    if (value === null || value === undefined || value === "") return null;
    const out = new Date(value);
    if (Number.isNaN(out.getTime()) || out.getUTCFullYear() < 2000 || out.getUTCFullYear() > 2100) throw invalid(`${label} isn't a valid date`);
    return out;
};

const list = (values, { max, length, label }) => {
    const out = [...new Set((Array.isArray(values) ? values : []).map((value) => text(value, length, label)).filter(Boolean))];
    if (out.length > max) throw invalid(`Add up to ${max} ${label.toLowerCase()}s`);
    return out;
};

const imageUrl = (value) => {
    if (!value) return null;
    const url = String(value).trim();
    if (!/^(https?:\/\/[^\s]+|\/uploads\/[^\s]+)$/i.test(url) || url.length > 500) throw invalid("Upload the company logo again");
    return url;
};

const questionsFrom = (input) => {
    const seen = new Set();
    return normalizeQuestions(input, { what: "drive" }).map((question) => {
        const own = question._id && mongoose.isValidObjectId(question._id) && !seen.has(String(question._id));
        const _id = own ? question._id : new mongoose.Types.ObjectId();
        seen.add(String(_id));
        return { ...question, _id };
    });
};

/** The form's fields, checked one by one. A draft may leave things out; publishing needs the rest (publishProblems). */
const readForm = async (payload, { actor, departmentCode, existing = null }) => {
    const before = existing || {};
    const type = existing ? existing.type : payload.type;
    if (!Object.values(PLACEMENT_TYPES).includes(type)) throw invalid("Choose placement or internship");
    const company = { ...(before.company || {}), ...(payload.company || {}) };
    const offer = { ...(before.offer || {}), ...(payload.offer || {}) };
    const criteria = { ...(before.criteria || {}), ...(payload.criteria || {}) };
    const given = (field, fallback) => (payload[field] === undefined ? (before[field] ?? fallback) : payload[field]);

    const name = text(company.name, 120, "The company name");
    if (name.length < 2) throw invalid("Enter the company name");
    const internship = type === PLACEMENT_TYPES.INTERNSHIP;
    const pay = number(offer.pay, { label: internship ? "The stipend" : "The CTC", max: MAX_PAY });

    const batch = criteria.batch ? String(criteria.batch) : null;
    if (batch && batch !== before.criteria?.batch && !(await AcademicBatch.exists({ code: batch, isActive: true }))) throw invalid("Choose the batch this drive is for");

    const fields = {
        type,
        company: { name, key: companyKey(name), logo: imageUrl(company.logo), sector: text(company.sector, 80, "The sector") },
        description: text(given("description", ""), 6000, "The description"),
        offer: {
            roles: list(offer.roles, { max: 10, length: 80, label: "Role" }),
            pay: pay === null ? null : Math.round(pay),
            location: text(offer.location, 200, "The location"),
            bond: text(offer.bond, 300, "The bond"),
            joiningDate: date(offer.joiningDate, "The joining date"),
            ppoPossible: internship && Boolean(offer.ppoPossible)
        },
        criteria: {
            batch,
            minCgpa: number(criteria.minCgpa, { label: "The minimum CGPA", max: 10 }),
            maxBacklogs: number(criteria.maxBacklogs, { label: "The most backlogs allowed", max: 60, whole: true }),
            minTenth: number(criteria.minTenth, { label: "The minimum 10th %", max: 100 }),
            minTwelfth: number(criteria.minTwelfth, { label: "The minimum 12th %", max: 100 })
        },
        referralsAllowed: Boolean(given("referralsAllowed", false)),
        applyDeadline: date(given("applyDeadline", null), "The apply deadline"),
        plannedRounds: list(given("plannedRounds", []), { max: 10, length: 80, label: "Round" }),
        questions: payload.questions === undefined ? before.questions || [] : questionsFrom(payload.questions)
    };
    if (fields.applyDeadline && fields.offer.joiningDate && fields.offer.joiningDate <= fields.applyDeadline) throw invalid("The joining date must be after the apply deadline");
    // Verified last, so a mistake elsewhere in the form doesn't use up the upload.
    if (payload.jd === null) fields.jd = null;
    else if (payload.jd?.provider) fields.jd = attach(payload.jd, scopes.jd(departmentCode), actor._id, `${name} JD.pdf`);
    else fields.jd = before.jd || null;
    return fields;
};

const SECTION_PROBLEMS = {
    DATES: (drive, now) => [
        !drive.applyDeadline && "Set the apply deadline",
        drive.applyDeadline && drive.applyDeadline <= now && "The apply deadline must be in the future",
        drive.applyDeadline && drive.offer.joiningDate && drive.offer.joiningDate <= drive.applyDeadline && "The joining date must be after the apply deadline"
    ],
    CTC: (drive) => [
        !drive.offer.roles.length && "Add at least one role",
        drive.type === PLACEMENT_TYPES.PLACEMENT ? !(drive.offer.pay > 0) && "Enter the CTC" : drive.offer.pay === null && "Enter the stipend (0 if unpaid)"
    ],
    CRITERIA: (drive) => [!drive.criteria.batch && "Choose the batch this drive is for"],
    ROUNDS: () => [],
    JD: (drive) => [!drive.jd?.key && !drive.description && "Add the job description (a PDF or text)"]
};
const REVIEW_LABELS = { DATES: "dates", CTC: "CTC and roles", CRITERIA: "criteria", ROUNDS: "rounds", JD: "job description" };

const publishProblems = (drive, now = new Date()) => [
    ...REVIEW_SECTIONS.flatMap((section) => SECTION_PROBLEMS[section](drive, now)).filter(Boolean),
    ...REVIEW_SECTIONS.filter((section) => drive.reviewRequired.includes(section)).map((section) => `Review and confirm the ${REVIEW_LABELS[section]}`)
];

// ---------------------------------------------------------------- Views

const roundOver = (round, now = new Date()) => Boolean(round.finishedAt) || round.endAt <= now;

const roundView = (round, venues, now = new Date()) => {
    const venue = round.venue ? venues.get(String(round.venue)) : null;
    return {
        _id: round._id,
        name: round.name,
        mode: round.mode,
        startAt: round.startAt,
        endAt: round.endAt,
        venue: venue ? { _id: venue._id, name: venue.name, location: venue.location } : null,
        meetingLink: round.meetingLink,
        instructions: round.instructions,
        shortlistedCount: round.shortlist.length,
        publishedAt: round.publishedAt,
        finished: roundOver(round, now),
        started: round.startAt <= now
    };
};

const venuesOf = async (drives) => {
    const ids = drives.flatMap((drive) => drive.rounds.map((round) => round.venue).filter(Boolean));
    if (!ids.length) return new Map();
    const rows = await mongoose.model("Venue").find({ _id: { $in: ids } }).select("name location").lean();
    return new Map(rows.map((venue) => [String(venue._id), venue]));
};

/** What everyone who can see the drive sees. */
const baseView = (drive) => ({
    _id: drive._id,
    type: drive.type,
    departmentCode: drive.departmentCode,
    academicYear: drive.academicYear,
    status: drive.status,
    company: { name: drive.company.name, logo: drive.company.logo, sector: drive.company.sector },
    description: drive.description,
    jd: fileView(drive.jd),
    offer: { ...(drive.offer.toObject?.() || drive.offer), payLabel: formatPay(drive.offer.pay, drive.type) },
    criteria: drive.criteria,
    referralsAllowed: drive.referralsAllowed,
    applyDeadline: drive.applyDeadline,
    plannedRounds: drive.plannedRounds,
    questions: drive.questions,
    publishedAt: drive.publishedAt,
    completedAt: drive.completedAt,
    finalSelectionAt: drive.finalSelectionAt
});

/** Applications per status for each drive: Map of drive id → { total, referrals, APPLIED: n, ... }. */
const countsFor = async (driveIds) => {
    const [rows, pending] = await Promise.all([
        PlacementApplication.aggregate([{ $match: { drive: { $in: driveIds } } }, { $group: { _id: { drive: "$drive", status: "$status" }, count: { $sum: 1 }, referred: { $sum: { $cond: ["$referral", 1, 0] } } } }]),
        PlacementReferral.aggregate([{ $match: { drive: { $in: driveIds }, status: REFERRAL_STATUS.PENDING } }, { $group: { _id: "$drive", count: { $sum: 1 } } }])
    ]);
    const counts = new Map(driveIds.map((id) => [String(id), { total: 0, referred: 0, pendingReferrals: 0 }]));
    rows.forEach((row) => {
        const entry = counts.get(String(row._id.drive));
        entry[row._id.status] = row.count;
        if (row._id.status !== A.WITHDRAWN) {
            entry.total += row.count;
            entry.referred += row.referred;
        }
    });
    pending.forEach((row) => {
        counts.get(String(row._id)).pendingReferrals = row.count;
    });
    return counts;
};

/** The drive as its coordinators (and the admin, read-only) see it. */
const staffView = async (actor, drive) => {
    const now = new Date();
    const [counts, venues, canManage, source, flagged] = await Promise.all([
        countsFor([drive._id]),
        venuesOf([drive]),
        access.isCoordinatorOf(actor, drive.departmentCode),
        drive.sourceDrive ? PlacementDrive.findById(drive.sourceDrive).select("company.name departmentCode academicYear").lean() : null,
        PlacementApplication.countDocuments({ drive: drive._id, status: A.APPLIED, "flag.note": { $ne: null }, "flag.resolvedAt": null })
    ]);
    const last = drive.rounds[drive.rounds.length - 1];
    const closed = [D.APPLICATIONS_CLOSED, D.IN_ROUNDS].includes(drive.status);
    const roundsDone = !last || roundOver(last, now);
    const tally = counts.get(String(drive._id));
    return {
        ...baseView(drive),
        viewer: canManage ? "COORDINATOR" : "ADMIN",
        canManage,
        revision: drive.revision,
        counts: { ...tally, flagged },
        rounds: drive.rounds.map((round) => roundView(round, venues, now)),
        reviewRequired: drive.reviewRequired,
        publishProblems: drive.status === D.DRAFT ? publishProblems(drive, now) : [],
        source: source && { company: source.company.name, departmentCode: source.departmentCode, academicYear: source.academicYear },
        canPublishRound: canManage && closed && !drive.finalSelectionAt && roundsDone,
        canSelect: canManage && drive.status === D.IN_ROUNDS && Boolean(last) && roundsDone,
        canComplete: canManage && closed && !tally.OFFERED
    };
};

const summaryView = (drive, counts) => ({
    ...baseView(drive),
    description: undefined,
    questions: undefined,
    jd: undefined,
    counts: counts.get(String(drive._id)),
    roundsPublished: drive.rounds.length,
    nextRound: (() => {
        const next = drive.rounds.find((round) => !roundOver(round));
        return next ? { name: next.name, startAt: next.startAt } : null;
    })(),
    reviewRequired: drive.reviewRequired,
    updatedAt: drive.updatedAt
});

// ---------------------------------------------------------------- Drafts

const createDrive = async (actor, payload) => {
    const departmentCode = await access.assertCoordinator(actor, payload.departmentCode);
    const fields = await readForm(payload, { actor, departmentCode });
    const drive = await PlacementDrive.create({ ...fields, departmentCode, academicYear: academicYearOf(), createdBy: actor._id });
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_CREATED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, toState: D.DRAFT, metadata: { departmentCode, company: drive.company.name } });
    return staffView(actor, drive);
};

const assertDraft = (drive) => {
    if (drive.status !== D.DRAFT) throw conflict("This drive is already published. Only its deadline, referrals and joining details can still change.");
};

const updateDrive = async (actor, id, payload) => {
    const drive = await loadManaged(actor, id);
    assertDraft(drive);
    if (payload.revision !== undefined && Number(payload.revision) !== drive.revision) throw changedMeanwhile();
    const fields = await readForm(payload, { actor, departmentCode: drive.departmentCode, existing: drive.toObject() });
    const saved = await PlacementDrive.findOneAndUpdate(
        { _id: drive._id, status: D.DRAFT, revision: drive.revision },
        { $set: fields, $inc: { revision: 1 } },
        { returnDocument: "after", runValidators: true }
    );
    if (!saved) throw changedMeanwhile();
    if (drive.jd?.key && drive.jd.key !== saved.jd?.key) await releaseFile(drive.jd);
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_UPDATED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id });
    return staffView(actor, saved);
};

const deleteDraft = async (actor, id) => {
    const drive = await loadManaged(actor, id);
    if (drive.status !== D.DRAFT) throw conflict("Only drafts can be deleted");
    const removed = await PlacementDrive.findOneAndDelete({ _id: drive._id, status: D.DRAFT });
    if (!removed) throw conflict("Only drafts can be deleted");
    await releaseFile(removed.jd);
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_DELETED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, metadata: { departmentCode: drive.departmentCode, company: drive.company.name } });
};

// ---------------------------------------------------------------- Reusing an earlier drive

/** Past drives a new one can start from: the department's own, and other departments' for the same company. */
const listTemplates = async (actor, { department, company }) => {
    const departmentCode = await access.assertCoordinator(actor, await access.resolveDepartment(actor, department));
    const key = companyKey(company);
    const published = { $ne: D.DRAFT };
    const [own, others] = await Promise.all([
        PlacementDrive.find({ departmentCode, status: published, ...(company ? { "company.name": searchRegex(company) } : {}) }).sort({ publishedAt: -1 }).limit(30).lean(),
        key ? PlacementDrive.find({ departmentCode: { $ne: departmentCode }, status: published, "company.key": key }).sort({ publishedAt: -1 }).limit(30).lean() : []
    ]);
    const view = (drive) => ({
        _id: drive._id,
        type: drive.type,
        company: { name: drive.company.name, logo: drive.company.logo, sector: drive.company.sector },
        departmentCode: drive.departmentCode,
        academicYear: drive.academicYear,
        batch: drive.criteria.batch,
        roles: drive.offer.roles,
        payLabel: formatPay(drive.offer.pay, drive.type)
    });
    return { own: own.map(view), others: others.map(view) };
};

const yearLater = (value) => {
    if (!value) return null;
    const next = new Date(value);
    next.setUTCFullYear(next.getUTCFullYear() + 1);
    return next > new Date() ? next : null;
};

const copyDrive = async (actor, sourceId, { departmentCode: requested, company }) => {
    const departmentCode = await access.assertCoordinator(actor, requested);
    const source = mongoose.isValidObjectId(sourceId) ? await PlacementDrive.findById(sourceId).lean() : null;
    const allowed = source && source.status !== D.DRAFT && (source.departmentCode === departmentCode || source.company.key === companyKey(company));
    if (!allowed) throw new AppError("Choose a past drive of your department, or another department's drive for the same company", 404, ERROR_CODES.NOT_FOUND);

    const nextBatch = source.criteria.batch ? String((Number(source.criteria.batch) + 1) % 100).padStart(2, "0") : null;
    const batch = nextBatch && (await AcademicBatch.exists({ code: nextBatch, isActive: true })) ? nextBatch : null;
    const applyDeadline = yearLater(source.applyDeadline);
    const joiningDate = yearLater(source.offer.joiningDate);
    const drive = await PlacementDrive.create({
        type: source.type,
        departmentCode,
        academicYear: academicYearOf(),
        company: source.company,
        description: source.description,
        jd: source.jd,
        offer: { ...source.offer, joiningDate },
        criteria: { ...source.criteria, batch },
        referralsAllowed: source.referralsAllowed,
        applyDeadline,
        plannedRounds: source.plannedRounds.length ? source.plannedRounds : source.rounds.map((round) => round.name),
        questions: source.questions.map((question) => ({ ...question, _id: new mongoose.Types.ObjectId() })),
        reviewRequired: [...REVIEW_SECTIONS],
        sourceDrive: source._id,
        createdBy: actor._id
    });
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_CREATED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, toState: D.DRAFT, metadata: { departmentCode, company: drive.company.name, copiedFrom: source._id } });
    return staffView(actor, drive);
};

/** "I've checked this": one section of a copied drive. */
const confirmSection = async (actor, id, section) => {
    const drive = await loadManaged(actor, id);
    assertDraft(drive);
    if (!REVIEW_SECTIONS.includes(section)) throw invalid("Choose what you've reviewed");
    const problem = SECTION_PROBLEMS[section](drive, new Date()).find(Boolean);
    if (problem) throw invalid(problem);
    const saved = await PlacementDrive.findOneAndUpdate({ _id: drive._id, status: D.DRAFT, revision: drive.revision }, { $pull: { reviewRequired: section } }, { returnDocument: "after" });
    if (!saved) throw changedMeanwhile();
    return staffView(actor, saved);
};

// ---------------------------------------------------------------- Publishing

/** Reminders whose moment has already passed at `now` are marked as sent, so nobody gets a late "24 hours left". */
const remindersPassed = (moment, now, points) =>
    Object.entries(points)
        .filter(([, before]) => moment.getTime() - now.getTime() <= before)
        .map(([kind]) => kind);
const DEADLINE_REMINDERS = { "24h": 24 * HOUR, "2h": 2 * HOUR };
const ROUND_REMINDERS = { "24h": 24 * HOUR, "1h": HOUR };

const publishDrive = async (actor, id) => {
    const drive = await loadManaged(actor, id);
    assertDraft(drive);
    const now = new Date();
    const problems = publishProblems(drive, now);
    if (problems.length) throw new AppError(problems[0], 400, ERROR_CODES.VALIDATION_ERROR, { problems });
    if (!(await AcademicBatch.exists({ code: drive.criteria.batch, isActive: true }))) throw invalid("Choose the batch this drive is for");

    const published = await PlacementDrive.findOneAndUpdate(
        { _id: drive._id, status: D.DRAFT, revision: drive.revision, reviewRequired: { $size: 0 } },
        { $set: { status: D.PUBLISHED, publishedAt: now, academicYear: academicYearOf(now), remindersSent: remindersPassed(drive.applyDeadline, now, DEADLINE_REMINDERS) }, $inc: { revision: 1 } },
        { returnDocument: "after" }
    );
    if (!published) throw changedMeanwhile();
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_PUBLISHED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, fromState: D.DRAFT, toState: D.PUBLISHED });

    const students = await mailer.audienceOf(published);
    await mailer.driveLaunched(published, students, await evaluateStudents(published, students));
    return { ...(await staffView(actor, published)), notified: students.length };
};

/** Changes allowed while applications are open: the deadline, referrals, the description and joining details. */
const updateLive = async (actor, id, payload) => {
    const drive = await loadManaged(actor, id);
    if (drive.status !== D.PUBLISHED) throw conflict(drive.status === D.DRAFT ? "Publish the drive first" : "Applications have closed, so these details can't change any more");
    const now = new Date();
    const set = {};
    if (payload.applyDeadline !== undefined) {
        const deadline = date(payload.applyDeadline, "The apply deadline");
        if (!deadline || deadline <= now) throw invalid("The new deadline must be in the future");
        if (deadline.getTime() !== drive.applyDeadline.getTime()) Object.assign(set, { applyDeadline: deadline, remindersSent: remindersPassed(deadline, now, DEADLINE_REMINDERS) });
    }
    if (payload.referralsAllowed !== undefined) set.referralsAllowed = Boolean(payload.referralsAllowed);
    if (payload.description !== undefined) {
        set.description = text(payload.description, 6000, "The description");
        if (!set.description && !drive.jd?.key) throw invalid("Add the job description");
    }
    if (payload.location !== undefined) set["offer.location"] = text(payload.location, 200, "The location");
    if (payload.bond !== undefined) set["offer.bond"] = text(payload.bond, 300, "The bond");
    if (payload.joiningDate !== undefined) set["offer.joiningDate"] = date(payload.joiningDate, "The joining date");
    if (!Object.keys(set).length) return staffView(actor, drive);
    const joining = set["offer.joiningDate"] === undefined ? drive.offer.joiningDate : set["offer.joiningDate"];
    if (joining && joining <= (set.applyDeadline || drive.applyDeadline)) throw invalid("The joining date must be after the apply deadline");

    const saved = await PlacementDrive.findOneAndUpdate(
        { _id: drive._id, status: D.PUBLISHED, revision: drive.revision, applyDeadline: { $gt: now } },
        { $set: set, $inc: { revision: 1 } },
        { returnDocument: "after", runValidators: true }
    );
    if (!saved) throw changedMeanwhile();
    await recordAudit({
        action: AUDIT_ACTIONS.PLACEMENT_DRIVE_UPDATED,
        actor: actor._id,
        targetType: "PlacementDrive",
        targetId: drive._id,
        metadata: { changed: Object.keys(set).filter((key) => key !== "remindersSent"), ...(set.applyDeadline ? { deadlineFrom: drive.applyDeadline, deadlineTo: set.applyDeadline } : {}) }
    });

    if (set.applyDeadline) await mailer.deadlineChanged(saved);
    if (drive.referralsAllowed && !saved.referralsAllowed) {
        const pending = { drive: drive._id, status: REFERRAL_STATUS.PENDING };
        const students = await PlacementReferral.find(pending).distinct("student");
        await PlacementReferral.updateMany(pending, { $set: { status: REFERRAL_STATUS.CLOSED, decidedAt: now } });
        await mailer.referralsClosed(saved, students);
    }
    return staffView(actor, saved);
};

// ---------------------------------------------------------------- Lists

/** Closes any drive in `filter` whose deadline has passed, so lists never show it as open. */
const closeDue = async (filter, now = new Date()) => {
    const due = await PlacementDrive.find({ ...filter, status: D.PUBLISHED, applyDeadline: { $lte: now } });
    for (const drive of due) await closeIfDue(drive, now);
};

/** A department's drives for its coordinators; every department's published drives for the admin. */
const listDrives = async (actor, query = {}) => {
    const departmentCode = await access.resolveDepartment(actor, query.department);
    const pagination = parsePagination(query, { defaultLimit: 20 });
    const scope = departmentCode ? { departmentCode } : {};
    await closeDue(scope);
    const visible = isAdmin(actor) ? { ...scope, status: { $ne: D.DRAFT } } : scope;
    const filter = { ...visible };
    if (Object.values(PLACEMENT_TYPES).includes(query.type)) filter.type = query.type;
    if (query.search) filter["company.name"] = searchRegex(query.search);
    if (query.year) filter.academicYear = String(query.year);
    const groups = { DRAFT: [D.DRAFT], OPEN: [D.PUBLISHED], RUNNING: [D.APPLICATIONS_CLOSED, D.IN_ROUNDS], COMPLETED: [D.COMPLETED] };
    const withStatus = groups[query.status] ? { ...filter, status: { $in: groups[query.status].filter((status) => !isAdmin(actor) || status !== D.DRAFT) } } : filter;

    const [items, total, byStatus] = await Promise.all([
        PlacementDrive.find(withStatus).sort({ updatedAt: -1 }).skip(pagination.skip).limit(pagination.limit).lean(),
        PlacementDrive.countDocuments(withStatus),
        PlacementDrive.aggregate([{ $match: filter }, { $group: { _id: "$status", count: { $sum: 1 } } }])
    ]);
    const counts = await countsFor(items.map((drive) => drive._id));
    const countOf = (statuses) => byStatus.filter((row) => statuses.includes(row._id)).reduce((sum, row) => sum + row.count, 0);
    return {
        departmentCode,
        tabs: Object.fromEntries(Object.entries(groups).map(([key, statuses]) => [key, countOf(statuses)])),
        items: items.map((drive) => summaryView(drive, counts)),
        ...paginationMeta(pagination, total)
    };
};

module.exports = {
    companyKey,
    loadDrive,
    loadManaged,
    loadViewable,
    baseView,
    roundView,
    roundOver,
    venuesOf,
    staffView,
    countsFor,
    closeDue,
    createDrive,
    updateDrive,
    deleteDraft,
    listTemplates,
    copyDrive,
    confirmSection,
    publishDrive,
    updateLive,
    listDrives,
    publishProblems,
    remindersPassed,
    DEADLINE_REMINDERS,
    ROUND_REMINDERS
};
