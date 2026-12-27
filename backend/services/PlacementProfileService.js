const AcademicProfile = require("../models/AcademicProfile");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { ACCOUNT_TYPES } = require("../constants/Roles");
const { ACADEMIC_PROFILE_STATUS, AUDIT_ACTIONS } = require("../constants/Statuses");
const { semesterLabel, semesterChoices } = require("../utils/AcademicYear");
const { parsePagination, paginationMeta } = require("../utils/Query");
const { readTable } = require("../utils/Spreadsheet");
const { rollNumberOf } = require("../utils/UniversityRules");
const { assertStudent } = require("./AuthorizationService");
const { recordAudit } = require("./AuditService");
const { assertCoordinator, resolveDepartment } = require("./PlacementAccessService");
const { isVerified } = require("./PlacementEligibilityService");
const mailer = require("./PlacementMailer");

// Students enter their marks; a coordinator verifies them for a semester, in bulk or from the exam cell's sheet.

const { PENDING, VERIFIED } = ACADEMIC_PROFILE_STATUS;
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const MARKS = ["cgpa", "activeBacklogs", "tenth", "twelfth", "diploma"];
const FIELDS = {
    cgpa: { label: "CGPA", max: 10 },
    activeBacklogs: { label: "Active backlogs", max: 60, whole: true },
    tenth: { label: "10th %", max: 100 },
    twelfth: { label: "12th %", max: 100 },
    diploma: { label: "Diploma %", max: 100 }
};

/** One mark: null when empty, otherwise a number within range (two decimals). */
const readMark = (field, value) => {
    const { label, max, whole } = FIELDS[field];
    const text = String(value ?? "").trim().replace(/%$/, "").trim();
    if (!text) return null;
    const number = Number(text);
    if (!/^\d+(\.\d+)?$/.test(text) || number > max || (whole && !Number.isInteger(number))) {
        throw invalid(whole ? `${label} must be a whole number` : `${label} must be a number from 0 to ${max}`);
    }
    return whole ? number : Math.round(number * 100) / 100;
};

/** Checks a complete set of marks: CGPA, backlogs, 10th, and 12th or diploma. */
const assertComplete = (marks) => {
    if (marks.cgpa === null) throw invalid("Enter the CGPA");
    if (marks.activeBacklogs === null) throw invalid("Enter the number of active backlogs (0 if none)");
    if (marks.tenth === null) throw invalid("Enter the 10th percentage");
    if (marks.twelfth === null && marks.diploma === null) throw invalid("Enter the 12th or diploma percentage");
    return marks;
};

const marksOf = (profile) => Object.fromEntries(MARKS.map((field) => [field, profile?.[field] ?? null]));
const sameMarks = (a, b) => MARKS.every((field) => (a[field] ?? null) === (b[field] ?? null));

const profileView = (profile) =>
    profile && {
        _id: profile._id,
        ...marksOf(profile),
        status: isVerified(profile) ? VERIFIED : profile.status === VERIFIED ? "EXPIRED" : PENDING,
        revision: profile.revision,
        verifiedFor: profile.verifiedSemester ? semesterLabel(profile.verifiedSemester) : null,
        verifiedAt: profile.verifiedAt,
        submittedAt: profile.submittedAt
    };

// ---------------------------------------------------------------- Student

const getMine = async (actor) => {
    assertStudent(actor, "Only students have an academic profile");
    return profileView(await AcademicProfile.findOne({ user: actor._id }).lean());
};

const saveMine = async (actor, payload) => {
    assertStudent(actor, "Only students have an academic profile");
    const marks = assertComplete(Object.fromEntries(MARKS.map((field) => [field, readMark(field, payload[field])])));

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const existing = await AcademicProfile.findOne({ user: actor._id }).lean();
        // Saving the same marks isn't an edit, so it doesn't cost the student their verification.
        if (existing && sameMarks(existing, marks) && (existing.status === PENDING || isVerified(existing))) return profileView(existing);

        const now = new Date();
        const fields = { ...marks, status: PENDING, verifiedSemester: null, verifiedBy: null, verifiedAt: null, submittedAt: now };
        let saved = null;
        if (existing) {
            saved = await AcademicProfile.findOneAndUpdate({ _id: existing._id, revision: existing.revision }, { $set: fields, $inc: { revision: 1 } }, { returnDocument: "after", runValidators: true }).lean();
        } else {
            try {
                saved = (await AcademicProfile.create({ user: actor._id, departmentCode: actor.departmentCode, batchCode: actor.batchCode, ...fields })).toObject();
            } catch (error) {
                if (error.code !== 11000) throw error;
            }
        }
        // null: the profile changed in between (e.g. the exam-cell sheet was imported) — read it again.
        if (saved) {
            await recordAudit({ action: AUDIT_ACTIONS.ACADEMIC_PROFILE_SAVED, actor: actor._id, targetType: "AcademicProfile", targetId: saved._id, fromState: existing?.status || null, toState: PENDING });
            return profileView(saved);
        }
    }
    throw new AppError("Your profile was just changed. Please try again.", 409, ERROR_CODES.CONFLICT);
};

// ---------------------------------------------------------------- Coordinator

const STUDENT = { accountType: ACCOUNT_TYPES.STUDENT, isActive: true, isEmailVerified: true };

const readSemester = (value) => {
    const { options } = semesterChoices();
    if (!options.some((option) => option.value === value)) throw invalid("Choose the semester you're verifying for");
    return value;
};

/** view: TO_VERIFY (new, changed, or verified for an earlier semester), VERIFIED or MISSING (nothing submitted). */
const listProfiles = async (actor, query = {}) => {
    const departmentCode = await assertCoordinator(actor, await resolveDepartment(actor, query.department));
    const pagination = parsePagination(query, { defaultLimit: 50, maxLimit: 200 });
    const view = ["TO_VERIFY", "VERIFIED", "MISSING"].includes(query.view) ? query.view : "TO_VERIFY";
    const batch = query.batch ? { batchCode: String(query.batch) } : {};

    const students = await User.find({ ...STUDENT, departmentCode, ...batch })
        .select("name email avatar batchCode")
        .lean();
    const studentIds = students.map((student) => student._id);
    const studentOf = new Map(students.map((student) => [String(student._id), student]));
    const profiles = await AcademicProfile.find({ user: { $in: studentIds } }).lean();
    const withProfile = new Set(profiles.map((profile) => String(profile.user)));

    const verifiedNow = profiles.filter((profile) => isVerified(profile)).length;
    const counts = { TO_VERIFY: profiles.length - verifiedNow, VERIFIED: verifiedNow, MISSING: students.length - withProfile.size };

    const text = String(query.search || "").trim().toLowerCase();
    const matches = (student) => !text || student.name.toLowerCase().includes(text) || student.email.toLowerCase().includes(text);
    const rows =
        view === "MISSING"
            ? students.filter((student) => !withProfile.has(String(student._id))).map((student) => ({ student, profile: null }))
            : profiles.filter((profile) => isVerified(profile) === (view === "VERIFIED")).map((profile) => ({ student: studentOf.get(String(profile.user)), profile }));
    const found = rows.filter((row) => matches(row.student)).sort((a, b) => a.student.email.localeCompare(b.student.email));

    return {
        departmentCode,
        view,
        counts,
        semesters: semesterChoices(),
        items: found.slice(pagination.skip, pagination.skip + pagination.limit).map(({ student, profile }) => ({
            student: { _id: student._id, name: student.name, avatar: student.avatar, batchCode: student.batchCode, rollNumber: rollNumberOf(student.email) },
            profile: profileView(profile)
        })),
        ...paginationMeta(pagination, found.length)
    };
};

/** Approves the marks the coordinator saw; a profile changed since then is left for another look. */
const verifyProfiles = async (actor, { departmentCode: requested, semester: wanted, items }) => {
    const departmentCode = await assertCoordinator(actor, requested);
    const semester = readSemester(wanted);
    const now = new Date();
    const verified = [];
    const changed = [];
    for (const { id, revision } of items) {
        const profile = await AcademicProfile.findOneAndUpdate(
            { _id: id, departmentCode, revision: Number(revision) },
            { $set: { status: VERIFIED, verifiedSemester: semester, verifiedBy: actor._id, verifiedAt: now } },
            { returnDocument: "after" }
        )
            .select("user")
            .lean();
        if (profile) verified.push(profile.user);
        else changed.push(id);
    }
    if (verified.length) {
        await recordAudit({ action: AUDIT_ACTIONS.ACADEMIC_PROFILES_VERIFIED, actor: actor._id, targetType: "User", targetId: actor._id, metadata: { departmentCode, semester, count: verified.length } });
        await mailer.profilesVerified(verified, semesterLabel(semester));
    }
    return { verified: verified.length, changed: changed.length };
};

// ---------------------------------------------------------------- Exam-cell sheet

const ROLL = /^(student)?(roll|rollno|rollnum|rollnumber|enrol+ment|enrol+mentno|enrol+mentnumber|studentid|collegeid|regno|registrationno|registrationnumber|id|idno)$/;
const EMAIL = /^(student|university|college|official|institute)?(email|mail|emailid|emailaddress|mailid)$/;
const COLUMNS = {
    roll: ROLL,
    email: EMAIL,
    cgpa: /^(current|latest|overall)?(cgpa|cpi|gpa)$/,
    activeBacklogs: /^(no|noof|numberof)?(active|current|live|pending)?(backlogs?|atkts?|kts?)(count)?$/,
    tenth: /^(10|10th|tenth|x|ssc)(std|standard|class|marks|percent|percentage|per)*$/,
    twelfth: /^(12|12th|twelfth|xii|hsc)(std|standard|class|marks|percent|percentage|per)*$/,
    diploma: /^(diploma|d2d)(marks|cgpa|percent|percentage|per)*$/
};

/**
 * Reads the exam cell's sheet and says what each row will do. With `apply` the matched students' marks are saved
 * and verified; blank cells keep what the student entered. Rows that match nobody are always reported.
 */
const importProfiles = async (actor, { departmentCode: requested, semester: wanted, apply = false }, file) => {
    const departmentCode = await assertCoordinator(actor, requested);
    const semester = readSemester(wanted);
    const { found, rows } = readTable(file, COLUMNS, { anyOf: ["roll", "email"], maxRows: 3000 });
    if (!MARKS.some((field) => found.includes(field))) throw invalid("The sheet needs at least one marks column, such as CGPA or Active backlogs");

    const students = await User.find({ ...STUDENT, departmentCode }).select("name email batchCode departmentCode").lean();
    const byEmail = new Map(students.map((student) => [student.email, student]));
    const byRoll = new Map(students.map((student) => [rollNumberOf(student.email), student]));
    const profiles = new Map((await AcademicProfile.find({ user: { $in: students.map((student) => student._id) } }).lean()).map((profile) => [String(profile.user), profile]));

    const seen = new Map();
    const results = rows.map((row) => {
        const value = row.roll || row.email || "";
        const out = { line: row.line, value, status: "UNMATCHED", reason: null, name: null };
        const fail = (reason, status = "UNMATCHED") => ({ ...out, status, reason });
        if (!value) return fail("Roll number or email is missing");
        const rollMatch = row.roll ? (row.roll.includes("@") ? byEmail.get(row.roll.toLowerCase()) : byRoll.get(row.roll.toUpperCase().replace(/\s/g, ""))) : null;
        const emailMatch = row.email ? byEmail.get(row.email.toLowerCase()) : null;
        if (rollMatch && emailMatch && rollMatch !== emailMatch) return fail("Roll number and email belong to different students");
        const student = rollMatch || emailMatch;
        if (!student) return fail(`No ${departmentCode} student with this ${row.roll ? "roll number" : "email"} has an account`);
        out.name = student.name;
        const id = String(student._id);
        if (seen.has(id)) return fail(`Same student as row ${seen.get(id)}`, "DUPLICATE");
        seen.set(id, row.line);
        const profile = profiles.get(id) || null;
        try {
            const marks = assertComplete(Object.fromEntries(MARKS.map((field) => [field, readMark(field, row[field]) ?? profile?.[field] ?? null])));
            const changes = MARKS.filter((field) => profile && (profile[field] ?? null) !== marks[field]).map((field) => ({ field: FIELDS[field].label, from: profile[field] ?? null, to: marks[field] }));
            return { ...out, status: "MATCHED", isNew: !profile, changes, marks, student, profile };
        } catch (error) {
            return fail(error.message, "INVALID");
        }
    });

    const matched = results.filter((row) => row.status === "MATCHED");
    let saved = 0;
    if (apply && matched.length) {
        const now = new Date();
        const verified = [];
        for (const row of matched) {
            const fields = { ...row.marks, departmentCode, batchCode: row.student.batchCode, status: VERIFIED, verifiedSemester: semester, verifiedBy: actor._id, verifiedAt: now };
            try {
                // The exam cell's marks are the official ones, so they win over an edit made meanwhile.
                await AcademicProfile.updateOne({ user: row.student._id }, { $set: fields, $inc: { revision: 1 }, $setOnInsert: { submittedAt: now } }, { upsert: true, runValidators: true });
                verified.push(row.student._id);
            } catch (error) {
                Object.assign(row, { status: "INVALID", reason: "Couldn't be saved. Import this row again." });
                if (error.code !== 11000) throw error;
            }
        }
        saved = verified.length;
        await recordAudit({ action: AUDIT_ACTIONS.ACADEMIC_PROFILES_IMPORTED, actor: actor._id, targetType: "User", targetId: actor._id, metadata: { departmentCode, semester, count: saved } });
        await mailer.profilesVerified(verified, semesterLabel(semester));
    }

    const count = (status) => results.filter((row) => row.status === status).length;
    return {
        applied: Boolean(apply),
        saved,
        total: results.length,
        counts: { matched: count("MATCHED"), unmatched: count("UNMATCHED"), duplicates: count("DUPLICATE"), invalid: count("INVALID") },
        rows: results.map(({ marks, student: _student, profile: _profile, ...row }) => ({ ...row, marks: marks || null }))
    };
};

module.exports = { getMine, saveMine, listProfiles, verifyProfiles, importProfiles, profileView, ROLL, EMAIL, STUDENT };
