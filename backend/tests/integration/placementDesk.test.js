const fs = require("fs");
const path = require("path");
const db = require("../helpers/testDb");
const { seedReferenceData, makeStudent, makeFaculty, makeAdmin, api, flushEmails, mailsTo } = require("../helpers/factory");
const { BASE, uploadPdf, uploadSheet, makeVerified, addResume, drivePayload, publishedDrive, passDeadline, inDays, roll } = require("../helpers/placement");
const AcademicBatch = require("../../models/AcademicBatch");
const AcademicProfile = require("../../models/AcademicProfile");
const AuditLog = require("../../models/AuditLog");
const Notification = require("../../models/Notification");
const PlacementDrive = require("../../models/PlacementDrive");
const PlacementPolicy = require("../../models/PlacementPolicy");
const PlacementResume = require("../../models/PlacementResume");
const { academicYearOf, nextAcademicYear, semesterOf } = require("../../utils/AcademicYear");
const { env } = require("../../config/env");

beforeAll(db.connect);
afterAll(db.disconnect);

const semester = semesterOf();
const year = academicYearOf();

describe("the placement coordinator's desk", () => {
    let admin, coordinator, second, itCoordinator, faculty, asha, bina, chirag, itStudent, oldBatch;

    beforeAll(async () => {
        await db.clear();
        await seedReferenceData();
        await AcademicBatch.create({ code: "25", label: "Batch 2025" });
        [admin, coordinator, second, itCoordinator, faculty, asha, bina, chirag, itStudent, oldBatch] = await Promise.all([
            makeAdmin(),
            makeFaculty({ name: "Dr Coordinator" }),
            makeFaculty({ name: "Dr Second" }),
            makeFaculty({ name: "Dr IT", department: "IT" }),
            makeFaculty({ name: "Dr Nobody" }),
            makeStudent({ name: "Asha Patel" }),
            makeStudent({ name: "Bina Shah" }),
            makeStudent({ name: "Chirag Rao" }),
            makeStudent({ name: "Ila Trivedi", department: "IT" }),
            makeStudent({ name: "Om Old", batch: "23" })
        ]);
    });

    describe("coordinators (R16.1)", () => {
        const assign = (user, departmentCode, users) => api(user).post(`${BASE}/coordinators`, { departmentCode, users: users.map((item) => String(item._id)) });

        test("only the admin appoints them, and only faculty", async () => {
            expect((await assign(coordinator, "CE", [coordinator])).status).toBe(403);
            expect((await api(asha).get(`${BASE}/coordinators`)).status).toBe(403);
            expect((await assign(admin, "CE", [asha])).body.message).toMatch(/must be faculty/);
            expect((await assign(admin, "XX", [coordinator])).status).toBe(400);
            expect((await assign(admin, "CE", [])).status).toBe(400);
            expect((await api(null).get(`${BASE}/me`)).status).toBe(401);
        });

        test("a department can have several, and each is told", async () => {
            const res = await assign(admin, "CE", [coordinator, second]);
            expect(res.status).toBe(201);
            expect(res.body.data.find((row) => row.code === "CE").coordinators.map((row) => row.user.name)).toEqual(["Dr Coordinator", "Dr Second"]);
            await assign(admin, "CE", [coordinator]);
            await assign(admin, "IT", [itCoordinator]);
            expect(await Notification.countDocuments({ user: coordinator._id, type: "PLACEMENT_COORDINATOR" })).toBe(1);
            await flushEmails();
            expect(mailsTo(coordinator.email)).toHaveLength(1);
            expect((await api(coordinator).get(`${BASE}/me`)).body.data).toMatchObject({ isCoordinator: true, departments: [{ code: "CE", name: "Computer Engineering" }], academicYear: year });
            expect((await api(faculty).get(`${BASE}/me`)).body.data).toMatchObject({ isCoordinator: false, departments: [] });
            expect((await api(asha).get(`${BASE}/me`)).body.data.isCoordinator).toBe(false);
        });

        test("a removed coordinator loses access at once", async () => {
            await assign(admin, "ME", [faculty]);
            const row = (await api(admin).get(`${BASE}/coordinators`)).body.data.find((item) => item.code === "ME").coordinators[0];
            expect((await api(faculty).get(`${BASE}/drives`)).status).toBe(200);
            expect((await api(coordinator).delete(`${BASE}/coordinators/${row._id}`)).status).toBe(403);
            expect((await api(admin).delete(`${BASE}/coordinators/${row._id}`)).status).toBe(200);
            expect((await api(admin).delete(`${BASE}/coordinators/${row._id}`)).status).toBe(404);
            expect((await api(faculty).get(`${BASE}/drives`)).status).toBe(403);
        });
    });

    describe("CTC policy (R16.2)", () => {
        const save = (user, body) => api(user).post(`${BASE}/policy`, { departmentCode: "CE", academicYear: year, thresholdType: "FIXED", thresholdValue: 400000, ...body });

        test("the department's coordinators set it; every change is a new version", async () => {
            expect((await save(itCoordinator)).status).toBe(403);
            expect((await save(admin)).status).toBe(403);
            expect((await save(coordinator, { thresholdValue: -1 })).status).toBe(400);
            expect((await save(coordinator, { thresholdValue: "" })).status).toBe(400);
            expect((await save(coordinator, { academicYear: "2001-02" })).body.message).toMatch(/this academic year or the next/);
            expect((await save(coordinator, { thresholdType: "PERCENT", thresholdValue: 501 })).status).toBe(400);

            expect((await save(coordinator)).body.data.effective).toMatchObject({ version: 1, thresholdType: "FIXED", thresholdValue: 400000, setBy: "Dr Coordinator" });
            // The same rule again isn't a new version.
            await save(second);
            const res = await save(second, { thresholdType: "PERCENT", thresholdValue: 50 });
            expect(res.body.data.effective).toMatchObject({ version: 2, thresholdType: "PERCENT", thresholdValue: 50, setBy: "Dr Second" });
            expect(res.body.data.history.map((row) => row.version)).toEqual([2, 1]);
        });

        test("two coordinators saving at once make two versions; next year's rule waits for next year", async () => {
            await Promise.all([save(coordinator, { thresholdValue: 100000 }), save(second, { thresholdValue: 200000 })]);
            expect(await PlacementPolicy.countDocuments({ departmentCode: "CE", academicYear: year })).toBe(4);
            const res = await save(coordinator, { academicYear: nextAcademicYear(year), thresholdValue: 900000 });
            expect(res.body.data.effective.academicYear).toBe(year);
            await save(coordinator, { thresholdValue: 400000 });
            expect((await api(coordinator).get(`${BASE}/policy`)).body.data.effective.thresholdValue).toBe(400000);
            expect((await api(admin).get(`${BASE}/policy?department=CE`)).body.data.effective.thresholdValue).toBe(400000);
            expect((await api(asha).get(`${BASE}/policy?department=CE`)).status).toBe(403);
        });
    });

    describe("academic profiles (R16.3, R16.4)", () => {
        const marks = { cgpa: "8.456", activeBacklogs: 0, tenth: "91%", twelfth: 84 };
        const list = async (view = "TO_VERIFY", user = coordinator) => (await api(user).get(`${BASE}/profiles?view=${view}`)).body.data;

        test("a student saves their marks, checked field by field", async () => {
            expect((await api(asha).get(`${BASE}/profile`)).body.data.profile).toBeNull();
            const save = (body) => api(asha).put(`${BASE}/profile`, { ...marks, ...body });
            expect((await save({ cgpa: 11 })).body.message).toBe("CGPA must be a number from 0 to 10");
            expect((await save({ activeBacklogs: 1.5 })).status).toBe(400);
            expect((await save({ activeBacklogs: "" })).body.message).toMatch(/0 if none/);
            expect((await save({ twelfth: null })).body.message).toMatch(/12th or diploma/);
            expect((await save({ cgpa: { $gt: 0 } })).status).toBe(400);
            expect((await api(coordinator).put(`${BASE}/profile`, marks)).status).toBe(403);
            const res = await save({});
            expect(res.body.data.profile).toMatchObject({ cgpa: 8.46, tenth: 91, twelfth: 84, diploma: null, status: "PENDING" });
        });

        test("bulk approval counts for a semester, and only for the marks that were seen", async () => {
            await api(bina).put(`${BASE}/profile`, { cgpa: 6.1, activeBacklogs: 2, tenth: 70, diploma: 66 });
            const { items, counts } = await list();
            expect(counts).toEqual({ TO_VERIFY: 2, VERIFIED: 0, MISSING: 2 });
            expect(items.map((item) => item.student.rollNumber)).toEqual([roll(asha), roll(bina)].sort());

            // Bina changes her marks after the coordinator opened the list.
            await api(bina).put(`${BASE}/profile`, { cgpa: 9.9, activeBacklogs: 0, tenth: 70, diploma: 66 });
            const verify = (user, body = {}) => api(user).post(`${BASE}/profiles/verify`, { departmentCode: "CE", semester, items: items.map((item) => ({ id: item.profile._id, revision: item.profile.revision })), ...body });
            expect((await verify(itCoordinator)).status).toBe(403);
            expect((await verify(itCoordinator, { departmentCode: "IT" })).body.data).toEqual({ verified: 0, changed: 2 });
            expect((await verify(coordinator, { semester: "2020-1" })).status).toBe(400);
            const res = await verify(coordinator);
            expect(res.body.data).toEqual({ verified: 1, changed: 1 });
            expect(res.body.message).toMatch(/check them again/);
            expect((await list("VERIFIED")).items.map((item) => item.student.name)).toEqual(["Asha Patel"]);
            expect(await Notification.countDocuments({ user: asha._id, type: "PLACEMENT_PROFILE" })).toBe(1);
        });

        test("an edit after verification goes back to pending; saving the same marks doesn't", async () => {
            expect((await api(asha).put(`${BASE}/profile`, marks)).body.data.profile.status).toBe("VERIFIED");
            expect((await api(asha).put(`${BASE}/profile`, { ...marks, cgpa: 8.9 })).body.data.profile.status).toBe("PENDING");
        });

        test("last semester's verification has run out", async () => {
            await AcademicProfile.updateOne({ user: asha._id }, { $set: { status: "VERIFIED", verifiedSemester: "2020-1" } });
            expect((await api(asha).get(`${BASE}/profile`)).body.data.profile.status).toBe("EXPIRED");
            expect((await list()).items.map((item) => item.student.name)).toContain("Asha Patel");
        });

        test("the exam cell's sheet is previewed, then applied; unmatched rows are reported", async () => {
            const sheet = [
                "Exam cell export,,",
                "Enrolment No,Email ID,CPI,Active Backlogs,SSC %,HSC %",
                `${roll(asha).toLowerCase()},,8.7,0,91,84`,
                `,${chirag.email},7.25,1,80,75`,
                `${roll(asha)},,9,0,,`,
                `24CEUOG999,,7,0,70,70`,
                `${roll(itStudent)},,7,0,70,70`,
                `${roll(bina)},${asha.email},7,0,70,70`,
                `${roll(bina)},,12,0,70,70`,
                `${roll(oldBatch)},,7,0,,`,
                ",,8,0,1,1"
            ].join("\n");
            const send = (user, fields = {}) => uploadSheet(user, `${BASE}/profiles/import`, sheet, { departmentCode: "CE", semester, ...fields });
            expect((await send(itCoordinator)).status).toBe(403);
            const preview = await send(coordinator);
            expect(preview.status).toBe(200);
            expect(preview.body.data).toMatchObject({ applied: false, saved: 0, total: 9, counts: { matched: 2, unmatched: 4, duplicates: 1, invalid: 2 } });
            const reasons = Object.fromEntries(preview.body.data.rows.map((row) => [row.line, row.reason]));
            expect(reasons[5]).toBe("Same student as row 3");
            expect(reasons[6]).toMatch(/No CE student/);
            expect(reasons[8]).toMatch(/different students/);
            expect(reasons[9]).toMatch(/CGPA must be/);
            expect(reasons[10]).toMatch(/10th percentage/);
            expect(reasons[11]).toMatch(/missing/);
            expect((await api(asha).get(`${BASE}/profile`)).body.data.profile.status).toBe("EXPIRED");

            const applied = await send(coordinator, { apply: "true" });
            expect(applied.body.data.saved).toBe(2);
            expect((await api(asha).get(`${BASE}/profile`)).body.data.profile).toMatchObject({ cgpa: 8.7, status: "VERIFIED" });
            expect(await AcademicProfile.findOne({ user: chirag._id }).lean()).toMatchObject({ cgpa: 7.25, activeBacklogs: 1, status: "VERIFIED", batchCode: "24", revision: 1 });
        });

        test("a file that isn't a sheet is refused", async () => {
            const send = (buffer) => uploadSheet(coordinator, `${BASE}/profiles/import`, buffer, { departmentCode: "CE", semester });
            expect((await send(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]))).status).toBe(400);
            expect((await send("Name\nAsha")).body.message).toMatch(/heading row/);
            expect((await send("Roll no,Name\n1,2")).body.message).toMatch(/marks column/);
            expect((await api(coordinator).post(`${BASE}/profiles/import`, { departmentCode: "CE", semester })).status).toBe(400);
        });
    });

    describe("resume library (R16.5)", () => {
        const onDisk = (key) => fs.existsSync(path.join(env.uploadDir, key));

        test("PDFs with their own labels", async () => {
            const sde = await addResume(asha, "SDE");
            expect(sde.file).toMatchObject({ name: "SDE.pdf", format: "pdf" });
            const again = await uploadPdf(asha, "RESUME");
            const same = await api(asha).post(`${BASE}/resumes`, { label: "sde", media: again });
            expect(same.status).toBe(409);
            // The refused upload isn't left behind, and can't be attached later.
            const details = JSON.parse(Buffer.from(again.token.split(".")[0], "base64url").toString());
            expect(onDisk(details.k)).toBe(false);

            await expect(uploadPdf(asha, "RESUME", {}, { buffer: Buffer.from("just text, no pdf") })).rejects.toThrow(/PDF/);
            await expect(uploadPdf(coordinator, "RESUME")).rejects.toThrow(/can't upload/);
        });

        test("an upload belongs to the person and purpose it was made for", async () => {
            const media = await uploadPdf(asha, "RESUME");
            expect((await api(bina).post(`${BASE}/resumes`, { label: "Stolen", media })).status).toBe(400);
            const jd = await uploadPdf(coordinator, "JD", { department: "CE" });
            expect((await api(asha).post(`${BASE}/resumes`, { label: "JD", media: jd })).status).toBe(400);
            await expect(uploadPdf(itCoordinator, "JD", { department: "CE" })).rejects.toThrow(/can't upload/);
        });

        test("rename and remove", async () => {
            const data = await addResume(asha, "Data");
            expect((await api(asha).patch(`${BASE}/resumes/${data._id}`, { label: "SDE" })).status).toBe(409);
            expect((await api(asha).patch(`${BASE}/resumes/${data._id}`, { label: "Data science" })).status).toBe(200);
            expect((await api(bina).delete(`${BASE}/resumes/${data._id}`)).status).toBe(404);
            const { key } = (await PlacementResume.findById(data._id)).file;
            expect(onDisk(key)).toBe(true);
            expect((await api(asha).delete(`${BASE}/resumes/${data._id}`)).status).toBe(200);
            expect(onDisk(key)).toBe(false);
            expect((await api(asha).get(`${BASE}/resumes`)).body.data.items.map((item) => item.label)).toEqual(["SDE"]);
        });
    });

    describe("drives (R16.6, R16.8)", () => {
        let draft;

        test("a draft belongs to the coordinator's department and may be incomplete", async () => {
            const create = (user, body) => api(user).post(`${BASE}/drives`, body);
            expect((await create(itCoordinator, drivePayload())).status).toBe(403);
            expect((await create(admin, drivePayload())).status).toBe(403);
            expect((await create(asha, drivePayload())).status).toBe(403);
            expect((await create(coordinator, drivePayload({ company: { name: "" } }))).status).toBe(400);
            expect((await create(coordinator, drivePayload({ criteria: { batch: "19" } }))).body.message).toMatch(/batch/);
            expect((await create(coordinator, drivePayload({ criteria: { batch: "24", minCgpa: 11 } }))).body.message).toMatch(/minimum CGPA/);
            expect((await create(coordinator, drivePayload({ offer: { roles: ["SDE"], pay: 1200000, joiningDate: inDays(1) } }))).body.message).toMatch(/joining date/);
            expect((await create(coordinator, drivePayload({ company: { name: "X Corp", logo: "javascript:alert(1)" } }))).status).toBe(400);

            const res = await create(coordinator, { type: "PLACEMENT", departmentCode: "ce", company: { name: "Acme Corp" } });
            expect(res.status).toBe(201);
            draft = res.body.data;
            expect(draft).toMatchObject({ status: "DRAFT", departmentCode: "CE", canManage: true, viewer: "COORDINATOR" });
            expect(draft.publishProblems).toEqual(["Set the apply deadline", "Add at least one role", "Enter the CTC", "Choose the batch this drive is for", "Add the job description (a PDF or text)"]);
            expect((await api(coordinator).post(`${BASE}/drives/${draft._id}/publish`)).body.message).toBe("Set the apply deadline");
        });

        test("drafts are private to the department's coordinators", async () => {
            for (const user of [asha, admin]) expect((await api(user).get(`${BASE}/drives/${draft._id}`)).status).toBe(404);
            expect((await api(itCoordinator).get(`${BASE}/drives/${draft._id}`)).status).toBe(403);
            expect((await api(second).get(`${BASE}/drives/${draft._id}`)).status).toBe(200);
            expect((await api(admin).get(`${BASE}/drives`)).body.data.total ?? (await api(admin).get(`${BASE}/drives`)).body.data.items.length).toBe(0);
        });

        test("two coordinators can't overwrite each other", async () => {
            const { applyDeadline, offer, criteria, description, questions, plannedRounds } = drivePayload({ questions: [{ type: "SHORT", label: "Why us?", required: true }] });
            const body = { applyDeadline, offer, criteria, description, questions, plannedRounds, referralsAllowed: true };
            const saved = await api(coordinator).put(`${BASE}/drives/${draft._id}`, { ...body, revision: draft.revision });
            expect(saved.status).toBe(200);
            expect(saved.body.data.publishProblems).toEqual([]);
            const stale = await api(second).put(`${BASE}/drives/${draft._id}`, { ...body, revision: draft.revision });
            expect(stale.status).toBe(409);
            expect(stale.body.message).toMatch(/Someone else just changed/);
            // Leaving fields out keeps them, and a question keeps its id.
            const again = await api(second).put(`${BASE}/drives/${draft._id}`, { company: { sector: "IT" }, questions: saved.body.data.questions, revision: saved.body.data.revision });
            expect(again.body.data).toMatchObject({ company: { name: "Acme Corp", sector: "IT" }, offer: { pay: 1200000, payLabel: "₹12 LPA" } });
            expect(again.body.data.questions[0]._id).toBe(saved.body.data.questions[0]._id);
        });

        test("a job description PDF can be added and replaced", async () => {
            const send = async () => api(coordinator).put(`${BASE}/drives/${draft._id}`, { jd: await uploadPdf(coordinator, "JD", { department: "CE" }, { name: "Acme JD.pdf" }) });
            const first = await send();
            expect(first.body.data.jd).toMatchObject({ name: "Acme JD.pdf" });
            const { key } = (await PlacementDrive.findById(draft._id)).jd;
            await send();
            expect(fs.existsSync(path.join(env.uploadDir, key))).toBe(false);
        });

        test("publishing tells every student of the department and batch, each with their own status", async () => {
            const [a, b] = await Promise.all([coordinator, second].map((user) => api(user).post(`${BASE}/drives/${draft._id}/publish`)));
            expect([a.status, b.status].sort()).toEqual([200, 409]);
            const res = [a, b].find((item) => item.status === 200);
            expect(res.body.data).toMatchObject({ status: "PUBLISHED", notified: 3 });
            expect(res.body.message).toBe("Drive published — 3 students notified");
            for (const user of [asha, bina, chirag]) expect(await Notification.countDocuments({ user: user._id, type: "PLACEMENT_DRIVE" })).toBe(1);
            for (const user of [itStudent, oldBatch, coordinator]) expect(await Notification.countDocuments({ user: user._id, type: "PLACEMENT_DRIVE" })).toBe(0);
            await flushEmails();
            expect(mailsTo(asha.email).at(-1).text).toMatch(/Eligible/);
            expect(mailsTo(bina.email).at(-1).text).toMatch(/Not eligible — .*waiting for verification/);
            expect(mailsTo(chirag.email).at(-1).text).toMatch(/1 active backlog \(none allowed\)/);
            expect(mailsTo(itStudent.email)).toHaveLength(0);
            expect(await AuditLog.countDocuments({ action: "PLACEMENT_DRIVE_PUBLISHED" })).toBe(1);
        });

        test("students of the department see it with their status; others don't", async () => {
            const view = async (user) => (await api(user).get(`${BASE}/drives/${draft._id}`)).body.data;
            expect(await view(asha)).toMatchObject({ viewer: "STUDENT", canApply: true, canRequestReferral: false, eligibility: { status: "ELIGIBLE" } });
            expect(await view(chirag)).toMatchObject({ canApply: false, canRequestReferral: true, eligibility: { status: "NOT_ELIGIBLE" } });
            expect(await view(bina)).toMatchObject({ canApply: false, canRequestReferral: false, eligibility: { needsProfile: true } });
            expect(await view(oldBatch)).toMatchObject({ canApply: false });
            expect((await api(itStudent).get(`${BASE}/drives/${draft._id}`)).status).toBe(404);
            expect((await api(faculty).get(`${BASE}/drives/${draft._id}`)).status).toBe(403);
            expect(await view(admin)).toMatchObject({ viewer: "ADMIN", canManage: false });
            expect((await view(asha)).counts).toBeUndefined();
        });

        test("a published drive is fixed apart from the deadline, referrals and joining details", async () => {
            expect((await api(coordinator).put(`${BASE}/drives/${draft._id}`, { offer: { pay: 1 } })).status).toBe(409);
            expect((await api(coordinator).delete(`${BASE}/drives/${draft._id}`)).status).toBe(409);
            const live = (body, user = coordinator) => api(user).patch(`${BASE}/drives/${draft._id}/live`, body);
            expect((await live({ applyDeadline: inDays(-1) })).status).toBe(400);
            expect((await live({ joiningDate: inDays(1) })).body.message).toMatch(/joining date/);
            expect((await live({ applyDeadline: inDays(6) }, itCoordinator)).status).toBe(403);
            const deadline = inDays(6);
            const res = await live({ applyDeadline: deadline, joiningDate: inDays(100), bond: "None" });
            expect(res.body.data).toMatchObject({ applyDeadline: deadline, offer: { bond: "None", pay: 1200000 } });
            expect(await Notification.countDocuments({ user: asha._id, title: /New deadline/ })).toBe(1);
            await live({ bond: "1 year" });
            expect(await Notification.countDocuments({ user: asha._id, title: /New deadline/ })).toBe(1);
        });

        test("a draft can be deleted with its file", async () => {
            const spare = (await api(coordinator).post(`${BASE}/drives`, drivePayload({ company: { name: "Oops" }, jd: await uploadPdf(coordinator, "JD", { department: "CE" }) }))).body.data;
            const { key } = (await PlacementDrive.findById(spare._id)).jd;
            expect((await api(coordinator).delete(`${BASE}/drives/${spare._id}`)).status).toBe(200);
            expect(await PlacementDrive.exists({ _id: spare._id })).toBeNull();
            expect(fs.existsSync(path.join(env.uploadDir, key))).toBe(false);
        });

        test("the list has tabs, filters and search", async () => {
            await api(coordinator).post(`${BASE}/drives`, drivePayload({ type: "INTERNSHIP", company: { name: "Beta Labs" }, offer: { roles: ["Intern"], pay: 25000 } }));
            const get = async (query = "") => (await api(coordinator).get(`${BASE}/drives${query}`)).body.data;
            expect((await get()).tabs).toEqual({ DRAFT: 1, OPEN: 1, RUNNING: 0, COMPLETED: 0 });
            expect((await get("?status=DRAFT")).items.map((drive) => drive.company.name)).toEqual(["Beta Labs"]);
            expect((await get("?type=INTERNSHIP")).items[0].offer.payLabel).toBe("₹25,000/month");
            expect((await get("?search=acme")).items).toHaveLength(1);
            const adminView = (await api(admin).get(`${BASE}/drives`)).body.data;
            expect(adminView).toMatchObject({ departmentCode: null, tabs: { DRAFT: 0, OPEN: 1 } });
            expect((await api(coordinator).get(`${BASE}/drives?department=IT`)).status).toBe(403);
            expect((await api(asha).get(`${BASE}/drives`)).status).toBe(403);
        });
    });

    describe("reusing an earlier drive (R16.7)", () => {
        let source, copy;

        beforeAll(async () => {
            source = await publishedDrive(coordinator, { company: { name: "Globex Ltd.", sector: "Finance" }, jd: await uploadPdf(coordinator, "JD", { department: "CE" }, { name: "Globex.pdf" }), questions: [{ type: "SHORT", label: "GitHub?" }] });
            await passDeadline(source._id);
        });

        test("templates: the department's own, or the same company elsewhere", async () => {
            const own = (await api(coordinator).get(`${BASE}/drives/templates`)).body.data;
            expect(own.own.map((drive) => drive.company.name)).toContain("Globex Ltd.");
            expect(own.others).toEqual([]);
            const it = (await api(itCoordinator).get(`${BASE}/drives/templates?company=globex%20ltd`)).body.data;
            expect(it.own).toEqual([]);
            expect(it.others.map((drive) => [drive.departmentCode, drive.company.name])).toEqual([["CE", "Globex Ltd."]]);
            expect((await api(itCoordinator).post(`${BASE}/drives/${source._id}/copy`, { departmentCode: "IT" })).status).toBe(404);
            expect((await api(itCoordinator).post(`${BASE}/drives/${source._id}/copy`, { departmentCode: "IT", company: "Globex Ltd" })).status).toBe(201);
        });

        test("the copy moves the batch forward and marks what must be reviewed", async () => {
            const res = await api(coordinator).post(`${BASE}/drives/${source._id}/copy`, { departmentCode: "CE" });
            expect(res.status).toBe(201);
            copy = res.body.data;
            expect(copy).toMatchObject({ status: "DRAFT", company: { name: "Globex Ltd." }, criteria: { batch: "25", minCgpa: 7 }, jd: { name: "Globex.pdf" }, source: { company: "Globex Ltd.", departmentCode: "CE" } });
            expect(copy.reviewRequired.sort()).toEqual(["CRITERIA", "CTC", "DATES", "JD", "ROUNDS"]);
            expect(copy.questions[0].label).toBe("GitHub?");
            expect(copy.questions[0]._id).not.toBe(source.questions[0]._id);
        });

        test("it can't be published until each section is confirmed", async () => {
            const publish = () => api(coordinator).post(`${BASE}/drives/${copy._id}/publish`);
            expect((await publish()).body.message).toMatch(/Review and confirm/);
            const confirm = (section) => api(coordinator).post(`${BASE}/drives/${copy._id}/confirm`, { section });
            expect((await confirm("LOGO")).status).toBe(400);
            for (const section of ["CTC", "CRITERIA", "ROUNDS", "JD"]) expect((await confirm(section)).status).toBe(200);
            expect((await publish()).body.message).toBe("Review and confirm the dates");
            expect((await confirm("DATES")).body.data.publishProblems).toEqual([]);
            expect((await publish()).status).toBe(200);
        });

        test("replacing the copy's job description leaves the original's file alone", async () => {
            const other = (await api(coordinator).post(`${BASE}/drives/${source._id}/copy`, { departmentCode: "CE" })).body.data;
            await api(coordinator).put(`${BASE}/drives/${other._id}`, { jd: await uploadPdf(coordinator, "JD", { department: "CE" }) });
            const { key } = (await PlacementDrive.findById(source._id)).jd;
            expect(fs.existsSync(path.join(env.uploadDir, key))).toBe(true);
        });
    });

    describe("what needs attention, and signing up later", () => {
        test("counts for the coordinator's desk", async () => {
            const res = await api(coordinator).get(`${BASE}/attention`);
            expect(res.body.data[0]).toMatchObject({ departmentCode: "CE", profilesToVerify: 1, pendingReferrals: 0 });
            expect(res.body.data[0].waiting.map((drive) => [drive.company, drive.step])).toEqual([["Globex Ltd.", "SHORTLIST"]]);
            expect((await api(faculty).get(`${BASE}/attention`)).body.data).toEqual([]);
            expect((await api(asha).get(`${BASE}/attention`)).body.data).toEqual([]);
        });

        test("a student verified later becomes eligible for the open drive", async () => {
            const late = await makeVerified({ name: "Late Joiner" });
            const board = (await api(late).get(`${BASE}/board`)).body.data;
            expect(board.open.map((drive) => [drive.company.name, drive.eligibility.status])).toEqual([["Acme Corp", "ELIGIBLE"]]);
        });
    });
});
