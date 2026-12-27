const PlacementApplication = require("../models/PlacementApplication");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const logger = require("../utils/Logger");
const { AUDIT_ACTIONS, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D } = require("../constants/Statuses");
const { formatDate, formatTime } = require("../utils/CampusTime");
const { answerText } = require("../utils/Forms");
const { toCsv, toXlsx, XLSX_MIME } = require("../utils/Spreadsheet");
const { zipStream } = require("../utils/Zip");
const { recordAudit } = require("./AuditService");
const { loadViewable } = require("./PlacementDriveService");
const { media } = require("./PlacementMediaService");

// What the company gets once applications are locked: a sheet of applicants and a ZIP of their resumes. Both read
// the snapshot taken at the deadline, so they always match what was submitted.

const STATUS_LABELS = { APPLIED: "Applied", SHORTLISTED: "Shortlisted", NOT_SHORTLISTED: "Not shortlisted", OFFERED: "Offered", ACCEPTED: "Accepted", DECLINED: "Declined" };

const safeName = (value, fallback) =>
    String(value || "")
        .normalize("NFKD")
        .replace(/[^\w\- ]+/g, "")
        .trim()
        .replace(/\s+/g, "-")
        .slice(0, 60) || fallback;

const loadLocked = async (actor, driveId, { status } = {}) => {
    const drive = await loadViewable(actor, driveId);
    if ([D.DRAFT, D.PUBLISHED].includes(drive.status)) throw new AppError("Applications can be exported after the apply deadline", 409, ERROR_CODES.INVALID_STATE);
    const filter = { drive: drive._id, status: Object.keys(STATUS_LABELS).includes(status) ? status : { $ne: A.WITHDRAWN } };
    const applications = await PlacementApplication.find(filter).sort({ "snapshot.rollNumber": 1 }).lean();
    if (!applications.length) throw new AppError("There are no applications to export", 404, ERROR_CODES.NOT_FOUND);
    return { drive, applications };
};

const audit = (actor, drive, format, count) =>
    recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_EXPORTED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, metadata: { format, applications: count } });

const fileBase = (drive) => `${safeName(drive.company.name, "Company")}-${drive.departmentCode}-20${drive.criteria.batch}`;
const resumeName = (application) =>
    `${application.snapshot.rollNumber}_${safeName(application.snapshot.name, "Student")}_${safeName(application.resume.label, "Resume")}${application.referral ? "_REFERRAL" : ""}.pdf`;

/** The applicants as rows: CSV or Excel. */
const exportSheet = async (actor, driveId, { format = "csv", status } = {}) => {
    const { drive, applications } = await loadLocked(actor, driveId, { status });
    const heading = ["Roll number", "Name", "Email", "Phone", "Department", "Batch", "CGPA", "Active backlogs", "10th %", "12th %", "Diploma %", "Source", "Resume", "Resume file", "Applied on", "Status", ...drive.questions.map((question) => question.label)];
    const rows = applications.map((application) => {
        const { snapshot } = application;
        return [
            snapshot.rollNumber,
            snapshot.name,
            snapshot.email,
            snapshot.phone || "",
            snapshot.departmentCode,
            snapshot.batchCode ? `20${snapshot.batchCode}` : "",
            snapshot.cgpa,
            snapshot.activeBacklogs,
            snapshot.tenth,
            snapshot.twelfth,
            snapshot.diploma,
            application.referral ? "REFERRAL" : "ELIGIBLE",
            application.resume.label,
            resumeName(application),
            `${formatDate(application.submittedAt)} ${formatTime(application.submittedAt)}`,
            STATUS_LABELS[application.status],
            ...drive.questions.map((question) => answerText(question, application.answers.find((answer) => String(answer.question) === String(question._id))))
        ];
    });
    const excel = format === "xlsx";
    const body = excel ? await toXlsx([{ name: "Applicants", rows: [heading, ...rows] }]) : toCsv([heading, ...rows]);
    await audit(actor, drive, excel ? "xlsx" : "csv", applications.length);
    return { body, type: excel ? XLSX_MIME : "text/csv; charset=utf-8", filename: `${fileBase(drive)}-applicants.${excel ? "xlsx" : "csv"}` };
};

/** Every chosen resume in one ZIP, read from storage one at a time. Files that can't be read are listed inside it. */
const exportResumes = async (actor, driveId, { status } = {}) => {
    const { drive, applications } = await loadLocked(actor, driveId, { status });
    await audit(actor, drive, "zip", applications.length);
    async function* entries() {
        const missing = [];
        for (const application of applications) {
            const name = resumeName(application);
            try {
                yield { name, data: await media.readDocument(application.resume.file), compress: false };
            } catch (error) {
                logger.warn("Resume missing from an export", { application: String(application._id), message: error.message });
                missing.push(name);
            }
        }
        if (missing.length) yield { name: "MISSING RESUMES.txt", data: `These resumes couldn't be read. Download them from the applicants list.\r\n\r\n${missing.join("\r\n")}\r\n` };
    }
    return { stream: zipStream(entries()), filename: `${fileBase(drive)}-resumes.zip` };
};

module.exports = { exportSheet, exportResumes, safeName };
