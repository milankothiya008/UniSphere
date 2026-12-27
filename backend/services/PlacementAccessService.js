const Department = require("../models/Department");
const PlacementCoordinator = require("../models/PlacementCoordinator");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { GLOBAL_ROLES } = require("../constants/Roles");
const { AUDIT_ACTIONS } = require("../constants/Statuses");
const { academicYearOf, nextAcademicYear, semesterChoices } = require("../utils/AcademicYear");
const { isAdmin, isFaculty, assertAdmin } = require("./AuthorizationService");
const { recordAudit } = require("./AuditService");
const mailer = require("./PlacementMailer");

// Who runs placements. Each department has its own Placement Coordinators — faculty members appointed by the
// admin — and there is no central office. Coordinators manage their department; the admin can see every
// department's drives and numbers but doesn't run them.

const forbidden = (message) => new AppError(message, 403, ERROR_CODES.FORBIDDEN);
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const codeOf = (value) => String(value || "").trim().toUpperCase();

const coordinatorDepartments = async (user) => (user && isFaculty(user) ? (await PlacementCoordinator.find({ user: user._id }).distinct("departmentCode")).sort() : []);

const isCoordinatorOf = async (user, departmentCode) => Boolean(user && isFaculty(user) && (await PlacementCoordinator.exists({ user: user._id, departmentCode: codeOf(departmentCode) })));

const assertCoordinator = async (user, departmentCode) => {
    if (!(await isCoordinatorOf(user, departmentCode))) {
        throw forbidden("Only this department's placement coordinators can do this");
    }
    return codeOf(departmentCode);
};

/** Reading a department's placement data: its coordinators and the admin. */
const assertCanView = async (user, departmentCode) => {
    if (!isAdmin(user)) await assertCoordinator(user, departmentCode);
    return codeOf(departmentCode);
};

/** The users to tell about something in a department. */
const coordinatorIds = async (departmentCode) => PlacementCoordinator.find({ departmentCode: codeOf(departmentCode) }).distinct("user");

/**
 * The department a coordinator is working in: the one asked for, or their only / first one. The admin may
 * leave it out to mean every department (null).
 */
const resolveDepartment = async (user, requested) => {
    if (isAdmin(user)) return requested ? codeOf(requested) : null;
    const mine = await coordinatorDepartments(user);
    if (!mine.length) throw forbidden("This is for placement coordinators");
    if (requested && !mine.includes(codeOf(requested))) throw forbidden("You coordinate placements for another department");
    return requested ? codeOf(requested) : mine[0];
};

const departmentNames = async (codes) => {
    const rows = await Department.find({ code: { $in: codes } }).select("code name").lean();
    return codes.map((code) => ({ code, name: rows.find((row) => row.code === code)?.name || code }));
};

/** What the signed-in person can do here (drives the navigation and the coordinator's department switch). */
const me = async (actor) => {
    const codes = await coordinatorDepartments(actor);
    const current = academicYearOf();
    return {
        isCoordinator: codes.length > 0,
        departments: await departmentNames(codes),
        academicYear: current,
        academicYears: [current, nextAcademicYear(current)],
        semesters: semesterChoices()
    };
};

// ---------------------------------------------------------------- Appointments (admin)

/** Every department with its coordinators. */
const listCoordinators = async (actor) => {
    assertAdmin(actor);
    const [departments, rows] = await Promise.all([
        Department.find().select("code name isActive").sort({ code: 1 }).lean(),
        PlacementCoordinator.find().populate("user", "name email avatar departmentCode isActive").lean()
    ]);
    return departments
        .map((department) => ({
            code: department.code,
            name: department.name,
            isActive: department.isActive,
            coordinators: rows
                .filter((row) => row.departmentCode === department.code && row.user)
                .sort((a, b) => a.user.name.localeCompare(b.user.name))
                .map((row) => ({ _id: row._id, user: row.user, assignedAt: row.createdAt }))
        }))
        .filter((department) => department.isActive || department.coordinators.length);
};

const assignCoordinators = async (actor, { departmentCode, users }) => {
    assertAdmin(actor);
    const department = await Department.findOne({ code: codeOf(departmentCode), isActive: true }).select("code name").lean();
    if (!department) throw invalid("Choose a department");
    const ids = [...new Set((Array.isArray(users) ? users : [users]).filter(Boolean).map(String))];
    if (!ids.length) throw invalid("Choose at least one faculty member");
    const faculty = await User.find({ _id: { $in: ids }, globalRole: GLOBAL_ROLES.FACULTY, isActive: true, isEmailVerified: true }).select("name email");
    if (faculty.length !== ids.length) throw invalid("Placement coordinators must be faculty members with an active account");

    for (const member of faculty) {
        const added = await PlacementCoordinator.updateOne(
            { departmentCode: department.code, user: member._id },
            { $setOnInsert: { assignedBy: actor._id } },
            { upsert: true }
        );
        if (!added.upsertedCount) continue;
        await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_COORDINATOR_ASSIGNED, actor: actor._id, targetType: "User", targetId: member._id, metadata: { departmentCode: department.code } });
        await mailer.coordinatorAssigned(member, department);
    }
    return listCoordinators(actor);
};

const removeCoordinator = async (actor, id) => {
    assertAdmin(actor);
    const row = await PlacementCoordinator.findOneAndDelete({ _id: id });
    if (!row) throw new AppError("Placement coordinator not found", 404, ERROR_CODES.NOT_FOUND);
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_COORDINATOR_REMOVED, actor: actor._id, targetType: "User", targetId: row.user, metadata: { departmentCode: row.departmentCode } });
    await mailer.coordinatorRemoved(row.user, row.departmentCode);
    return listCoordinators(actor);
};

module.exports = {
    codeOf,
    coordinatorDepartments,
    isCoordinatorOf,
    assertCoordinator,
    assertCanView,
    coordinatorIds,
    resolveDepartment,
    departmentNames,
    me,
    listCoordinators,
    assignCoordinators,
    removeCoordinator
};
