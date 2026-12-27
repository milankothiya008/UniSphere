const request = require("supertest");
const { app, api, makeStudent } = require("./factory");
const AcademicProfile = require("../../models/AcademicProfile");
const PlacementDrive = require("../../models/PlacementDrive");
const { semesterOf } = require("../../utils/AcademicYear");
const { rollNumberOf } = require("../../utils/UniversityRules");

const BASE = "/api/placement";
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(64, 1)]);
const HOUR = 3600000;
const inHours = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
const inDays = (days) => inHours(days * 24);
const roll = (student) => rollNumberOf(student.email);

const attachTo = (user, url, buffer, filename, fields = {}) => {
    const req = request(app).post(url).set("Authorization", `Bearer ${user.token}`);
    Object.entries(fields).forEach(([key, value]) => req.field(key, value));
    return req.attach("file", buffer, filename);
};

/** Ticket, upload, and the description to attach: what the browser does. */
const uploadPdf = async (user, purpose, extra = {}, { buffer = PDF, name = "file.pdf" } = {}) => {
    const ticket = await api(user).post(`${BASE}/uploads`, { purpose, ...extra });
    if (ticket.status !== 201) throw new Error(`No ticket: ${ticket.body.message}`);
    const uploaded = await attachTo(user, `/api${ticket.body.data.uploadUrl}`, buffer, name);
    if (uploaded.status !== 201) throw new Error(`Upload failed: ${uploaded.body.message}`);
    return { ...uploaded.body.data, name };
};

const uploadSheet = (user, url, text, fields = {}, filename = "sheet.csv") => attachTo(user, url, Buffer.isBuffer(text) ? text : Buffer.from(text), filename, fields);

/** A student whose marks are already verified for this semester. */
const makeVerified = async (options = {}, marks = {}) => {
    const student = await makeStudent(options);
    await AcademicProfile.create({
        user: student._id,
        departmentCode: student.departmentCode,
        batchCode: student.batchCode,
        cgpa: 8,
        activeBacklogs: 0,
        tenth: 85,
        twelfth: 80,
        ...marks,
        status: "VERIFIED",
        verifiedSemester: semesterOf()
    });
    return student;
};

const addResume = async (student, label = "SDE") => {
    const res = await api(student).post(`${BASE}/resumes`, { label, media: await uploadPdf(student, "RESUME", {}, { name: `${label}.pdf` }) });
    if (res.status !== 201) throw new Error(res.body.message);
    return res.body.data.find((resume) => resume.label === label);
};

const drivePayload = (overrides = {}) => ({
    type: "PLACEMENT",
    departmentCode: "CE",
    company: { name: "Acme Corp", sector: "IT services" },
    description: "Build great products with us.",
    offer: { roles: ["Software Engineer"], pay: 1200000, location: "Ahmedabad" },
    criteria: { batch: "24", minCgpa: 7, maxBacklogs: 0 },
    referralsAllowed: true,
    applyDeadline: inDays(5),
    plannedRounds: ["Aptitude", "Interview"],
    questions: [],
    ...overrides
});

const publishedDrive = async (coordinator, overrides = {}) => {
    const draft = await api(coordinator).post(`${BASE}/drives`, drivePayload(overrides));
    if (draft.status !== 201) throw new Error(draft.body.message);
    const res = await api(coordinator).post(`${BASE}/drives/${draft.body.data._id}/publish`);
    if (res.status !== 200) throw new Error(res.body.message);
    return res.body.data;
};

/** Moves a drive's deadline into the past, as if the time had come. */
const passDeadline = (driveId) => PlacementDrive.updateOne({ _id: driveId }, { $set: { applyDeadline: new Date(Date.now() - 1000) } });
/** Moves a round into the past. */
const passRound = (driveId, roundId) =>
    PlacementDrive.updateOne({ _id: driveId, "rounds._id": roundId }, { $set: { "rounds.$.startAt": new Date(Date.now() - 2 * HOUR), "rounds.$.endAt": new Date(Date.now() - HOUR) } });

module.exports = { BASE, PDF, HOUR, inHours, inDays, roll, uploadPdf, uploadSheet, attachTo, makeVerified, addResume, drivePayload, publishedDrive, passDeadline, passRound };
