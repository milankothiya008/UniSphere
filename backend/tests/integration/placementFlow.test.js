const fs = require("fs");
const path = require("path");
const request = require("supertest");
const db = require("../helpers/testDb");
const { app, seedReferenceData, makeStudent, makeFaculty, makeAdmin, makeActiveClub, eventPayload, api, flushEmails, mailsTo } = require("../helpers/factory");
const { BASE, HOUR, uploadPdf, uploadSheet, makeVerified, addResume, publishedDrive, passDeadline, passRound, inDays, inHours, roll } = require("../helpers/placement");
const AcademicProfile = require("../../models/AcademicProfile");
const Notification = require("../../models/Notification");
const PlacementApplication = require("../../models/PlacementApplication");
const PlacementCoordinator = require("../../models/PlacementCoordinator");
const PlacementDrive = require("../../models/PlacementDrive");
const PlacementRecord = require("../../models/PlacementRecord");
const PlacementReferral = require("../../models/PlacementReferral");
const PlacementResume = require("../../models/PlacementResume");
const { sweepPlacements } = require("../../services/PlacementReminderService");
const { openZip } = require("../../utils/Zip");
const { readCsv, readXlsx } = require("../../utils/Spreadsheet");
const { env } = require("../../config/env");

beforeAll(db.connect);
afterAll(db.disconnect);

const onDisk = (key) => fs.existsSync(path.join(env.uploadDir, key));
const binary = (req) => req.buffer(true).parse((res, done) => { const parts = []; res.on("data", (part) => parts.push(part)); res.on("end", () => done(null, Buffer.concat(parts))); });
const told = (user, title) => Notification.countDocuments({ user: user._id, title });

describe("placement drives from application to offer", () => {
    let venues, admin, coordinator, itCoordinator, asha, bina, chirag, dev, esha, farhan, itStudent, resumes;

    const applyTo = (student, driveId, body = {}) => api(student).post(`${BASE}/drives/${driveId}/application`, { resumeId: resumes.get(student)._id, answers: [], ...body });
    const viewAs = async (user, driveId) => (await api(user).get(`${BASE}/drives/${driveId}`)).body.data;
    const appOf = (student, driveId) => PlacementApplication.findOne({ drive: driveId, applicant: student._id });
    const roundBody = (extra = {}) => ({ name: "Aptitude test", mode: "ONLINE", startAt: inDays(2), endAt: inHours(50), meetingLink: "https://meet.example.com/abc", instructions: "Keep your ID ready.", ...extra });

    beforeAll(async () => {
        await db.clear();
        venues = await seedReferenceData();
        [admin, coordinator, itCoordinator] = await Promise.all([makeAdmin(), makeFaculty({ name: "Dr Coordinator" }), makeFaculty({ name: "Dr IT", department: "IT" })]);
        await PlacementCoordinator.create([
            { departmentCode: "CE", user: coordinator._id, assignedBy: admin._id },
            { departmentCode: "IT", user: itCoordinator._id, assignedBy: admin._id }
        ]);
        asha = await makeVerified({ name: "Asha Patel" });
        bina = await makeVerified({ name: "Bina Shah" }, { cgpa: 9.1 });
        chirag = await makeVerified({ name: "Chirag Rao" }, { cgpa: 6 });
        dev = await makeVerified({ name: "Dev Nair" }, { activeBacklogs: 2 });
        esha = await makeVerified({ name: "Esha Joshi" });
        farhan = await makeStudent({ name: "Farhan Ali" });
        itStudent = await makeVerified({ name: "Ila Trivedi", department: "IT" });
        resumes = new Map();
        for (const student of [asha, bina, chirag, dev, esha, farhan]) resumes.set(student, await addResume(student));
        await api(coordinator).post(`${BASE}/policy`, { departmentCode: "CE", academicYear: (await api(coordinator).get(`${BASE}/me`)).body.data.academicYear, thresholdType: "FIXED", thresholdValue: 400000 });
    });

    describe("referrals and applications (R16.9 – R16.11)", () => {
        let drive, question;

        beforeAll(async () => {
            drive = await publishedDrive(coordinator, { questions: [{ type: "SHORT", label: "Why Acme?", required: true }, { type: "SINGLE_CHOICE", label: "Shift", options: ["Day", "Night"] }] });
            question = drive.questions[0]._id;
        });
        const answers = (text = "Great team") => [{ question, text }];

        test("only students who miss the criteria can ask, with a reason", async () => {
            const ask = (user, reason = "I led the robotics team and built two apps.") => api(user).post(`${BASE}/drives/${drive._id}/referrals`, { reason });
            expect((await ask(asha)).body.message).toMatch(/already apply/);
            expect((await ask(farhan)).body.message).toMatch(/verified first/);
            expect((await ask(itStudent)).status).toBe(404);
            expect((await ask(coordinator)).status).toBe(403);
            expect((await ask(chirag, "pls")).status).toBe(400);
            const both = await Promise.all([ask(chirag), ask(chirag)]);
            expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
            expect((await ask(dev)).status).toBe(201);
            expect(await told(coordinator, /Referral request/)).toBe(2);
            expect(await viewAs(chirag, drive._id)).toMatchObject({ canApply: false, canRequestReferral: false, referral: { status: "PENDING" } });
            expect((await applyTo(chirag, drive._id, { answers: answers() })).status).toBe(403);
        });

        test("a coordinator of the department decides, once", async () => {
            const list = (await api(coordinator).get(`${BASE}/drives/${drive._id}/referrals`)).body.data;
            const [forChirag, forDev] = ["Chirag Rao", "Dev Nair"].map((name) => list.find((row) => row.student.name === name));
            expect(forChirag.problems).toEqual(["CGPA 6 is below 7"]);
            const decide = (user, row, verb) => api(user).post(`${BASE}/referrals/${row._id}/${verb}`);
            expect((await decide(itCoordinator, forChirag, "approve")).status).toBe(403);
            expect((await decide(admin, forChirag, "approve")).status).toBe(403);
            const both = await Promise.all([decide(coordinator, forChirag, "approve"), decide(coordinator, forChirag, "decline")]);
            expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
            await PlacementReferral.updateOne({ _id: forChirag._id }, { $set: { status: "APPROVED" } });
            expect((await decide(coordinator, forDev, "decline")).status).toBe(200);
            expect((await decide(coordinator, forDev, "approve")).status).toBe(409);
            expect((await api(dev).post(`${BASE}/drives/${drive._id}/referrals`, { reason: "Please look at it again." })).body.message).toMatch(/final/);
            expect((await viewAs(chirag, drive._id)).eligibility.status).toBe("REFERRED");
        });

        test("a coordinator can refer a student directly", async () => {
            const refer = (student, user = coordinator) => api(user).post(`${BASE}/drives/${drive._id}/refer`, { student: String(student._id) });
            const found = (await api(coordinator).get(`${BASE}/drives/${drive._id}/students?search=dev`)).body.data;
            expect(found.map((student) => [student.name, student.problem])).toEqual([["Dev Nair", null]]);
            expect((await refer(asha)).body.message).toBe("Asha Patel is already able to apply");
            expect((await refer(itStudent)).status).toBe(400);
            expect((await refer(farhan)).body.message).toMatch(/verified academic profile/);
            expect((await refer(dev)).body.message).toMatch(/final/);
            const other = await makeVerified({ name: "Gita Low", batch: "23" });
            expect((await refer(other)).status).toBe(201);
            expect(await viewAs(other, drive._id)).toMatchObject({ canApply: true, referral: { status: "APPROVED", direct: true } });
            expect(await told(other, /You've been referred/)).toBe(1);
        });

        test("applying needs a resume of one's own and the required answers", async () => {
            expect((await applyTo(asha, drive._id)).body.message).toMatch(/Please answer/);
            expect((await applyTo(asha, drive._id, { answers: answers(), resumeId: resumes.get(bina)._id })).body.message).toMatch(/from your library/);
            const both = await Promise.all([applyTo(asha, drive._id, { answers: answers() }), applyTo(asha, drive._id, { answers: answers() })]);
            expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
            const mine = await viewAs(asha, drive._id);
            expect(mine).toMatchObject({ canApply: false, application: { status: "APPLIED", canEdit: true, referral: false, resume: { label: "SDE" } } });
            expect((await applyTo(chirag, drive._id, { answers: answers() })).body.data.application.referral).toBe(true);
            expect((await applyTo(bina, drive._id, { answers: answers() })).status).toBe(201);
            expect((await applyTo(esha, drive._id, { answers: answers() })).status).toBe(201);
            expect((await applyTo(dev, drive._id, { answers: answers() })).status).toBe(403);
            await flushEmails();
            expect(mailsTo(asha.email).filter((mail) => /Application received/.test(mail.subject))).toHaveLength(1);
        });

        test("the resume can be swapped, and a removed one stays with the application", async () => {
            const oldKey = (await PlacementResume.findById(resumes.get(asha)._id)).file.key;
            await api(asha).delete(`${BASE}/resumes/${resumes.get(asha)._id}`);
            expect(onDisk(oldKey)).toBe(true);
            const data = await addResume(asha, "Data");
            const res = await api(asha).put(`${BASE}/drives/${drive._id}/application`, { resumeId: data._id });
            expect(res.body.data.application.resume.label).toBe("Data");
            // Nobody uses the old file any more.
            expect(onDisk(oldKey)).toBe(false);
            resumes.set(asha, data);
            expect((await api(asha).put(`${BASE}/drives/${drive._id}/application`, {})).status).toBe(400);
        });

        test("withdrawing and applying again", async () => {
            const gone = await api(esha).delete(`${BASE}/drives/${drive._id}/application`);
            expect(gone.body.data).toMatchObject({ application: null, canApply: true });
            expect((await api(esha).delete(`${BASE}/drives/${drive._id}/application`)).status).toBe(404);
            expect((await applyTo(esha, drive._id, { answers: answers("Second thoughts") })).status).toBe(201);
            expect(await PlacementApplication.countDocuments({ drive: drive._id, applicant: esha._id })).toBe(1);
        });

        test("the coordinator reviews and flags; an update answers the flag", async () => {
            const list = async (query = "") => (await api(coordinator).get(`${BASE}/drives/${drive._id}/applications${query}`)).body.data;
            const all = await list();
            expect(all.items.map((item) => item.snapshot.name).sort()).toEqual(["Asha Patel", "Bina Shah", "Chirag Rao", "Esha Joshi"]);
            expect((await list("?source=REFERRAL")).items.map((item) => item.snapshot.name)).toEqual(["Chirag Rao"]);
            expect((await list("?search=bina")).items).toHaveLength(1);
            expect((await api(itCoordinator).get(`${BASE}/drives/${drive._id}/applications`)).status).toBe(403);
            expect((await api(asha).get(`${BASE}/drives/${drive._id}/applications`)).status).toBe(403);
            expect((await api(admin).get(`${BASE}/drives/${drive._id}/applications`)).status).toBe(200);

            const { _id } = all.items.find((item) => item.snapshot.name === "Asha Patel");
            const flag = (body, user = coordinator) => api(user).post(`${BASE}/applications/${_id}/flag`, { note: "Add your phone number to the resume", fixBy: inDays(1), ...body });
            expect((await flag({ fixBy: inDays(-1) })).status).toBe(400);
            expect((await flag({ fixBy: inDays(30) })).body.message).toMatch(/before the apply deadline/);
            expect((await flag({}, admin)).status).toBe(403);
            expect((await flag({})).body.data.flag).toMatchObject({ note: "Add your phone number to the resume", resolvedAt: null });
            expect(await told(asha, /Fix your application/)).toBe(1);
            expect((await viewAs(asha, drive._id)).application.flag.note).toMatch(/phone number/);
            expect((await list("?source=FLAGGED")).items).toHaveLength(1);

            await api(asha).put(`${BASE}/drives/${drive._id}/application`, { answers: answers("Fixed") });
            expect((await list("?source=FLAGGED")).items).toHaveLength(0);
            expect(await told(coordinator, /Application updated/)).toBe(1);
            await flag({});
            expect((await api(coordinator).delete(`${BASE}/applications/${_id}/flag`)).body.data.flag).toBeNull();
        });

        test("turning referrals off closes what is pending; turning them on lets the student ask again", async () => {
            const hema = await makeVerified({ name: "Hema Low" }, { cgpa: 5 });
            await api(hema).post(`${BASE}/drives/${drive._id}/referrals`, { reason: "I have strong projects." });
            await api(coordinator).patch(`${BASE}/drives/${drive._id}/live`, { referralsAllowed: false });
            expect(await viewAs(hema, drive._id)).toMatchObject({ referral: { status: "CLOSED" }, canRequestReferral: false });
            expect((await viewAs(chirag, drive._id)).application.status).toBe("APPLIED");
            expect((await api(hema).post(`${BASE}/drives/${drive._id}/referrals`, { reason: "I have strong projects." })).status).toBe(409);
            await api(coordinator).patch(`${BASE}/drives/${drive._id}/live`, { referralsAllowed: true });
            expect((await api(hema).post(`${BASE}/drives/${drive._id}/referrals`, { reason: "I have strong projects." })).status).toBe(201);
        });

        test("exports wait for the deadline", async () => {
            expect((await api(coordinator).get(`${BASE}/drives/${drive._id}/export`)).body.message).toMatch(/after the apply deadline/);
            expect((await uploadSheet(coordinator, `${BASE}/drives/${drive._id}/shortlist/preview`, `Roll no\n${roll(asha)}`)).status).toBe(409);
        });
    });

    describe("locking, exports, rounds and offers (R16.12 – R16.15)", () => {
        let drive, firstRound, secondRound;
        const url = (tail) => `${BASE}/drives/${drive._id}/${tail}`;
        const idOf = async (student) => String((await appOf(student, drive._id))._id);

        beforeAll(async () => {
            const board = (await api(asha).get(`${BASE}/board`)).body.data;
            drive = await viewAs(coordinator, board.open.find((item) => item.company.name === "Acme Corp")._id);
        });

        test("the deadline snapshots and locks every application", async () => {
            // Marks changed after applying and not verified again: the ones applied with stay.
            await AcademicProfile.updateOne({ user: bina._id }, { $set: { cgpa: 4, status: "PENDING" } });
            await AcademicProfile.updateOne({ user: esha._id }, { $set: { cgpa: 8.8 } });
            await passDeadline(drive._id);
            expect((await applyTo(dev, drive._id)).body.message).toMatch(/closed/);
            const res = await api(asha).put(url("application"), { answers: [] });
            expect(res.status).toBe(409);
            expect((await api(asha).delete(url("application"))).status).toBe(409);
            const locked = await PlacementApplication.find({ drive: drive._id });
            expect(locked.every((application) => application.lockedAt)).toBe(true);
            expect((await appOf(bina, drive._id)).snapshot.cgpa).toBe(9.1);
            expect((await appOf(esha, drive._id)).snapshot).toMatchObject({ cgpa: 8.8, name: "Esha Joshi", rollNumber: roll(esha), phone: esha.phone });
            expect((await viewAs(coordinator, drive._id)).status).toBe("APPLICATIONS_CLOSED");
            expect(await PlacementReferral.countDocuments({ drive: drive._id, status: "PENDING" })).toBe(0);
            expect(await told(coordinator, /Applications closed/)).toBe(1);
            await AcademicProfile.updateOne({ user: bina._id }, { $set: { cgpa: 9.1, status: "VERIFIED" } });
        });

        test("CSV, Excel and a ZIP of resumes, with referrals tagged", async () => {
            const csv = await binary(api(coordinator).get(url("export?format=csv")));
            expect(csv.headers["content-disposition"]).toBe('attachment; filename="Acme-Corp-CE-2024-applicants.csv"');
            const rows = readCsv(csv.body);
            expect(rows[0].slice(0, 3)).toEqual(["Roll number", "Name", "Email"]);
            expect(rows[0].slice(-2)).toEqual(["Why Acme?", "Shift"]);
            expect(rows.slice(1).map((row) => [row[1], row[rows[0].indexOf("Source")]])).toEqual([["Asha Patel", "ELIGIBLE"], ["Bina Shah", "ELIGIBLE"], ["Chirag Rao", "REFERRAL"], ["Esha Joshi", "ELIGIBLE"]]);
            expect(rows[1].at(-2)).toBe("Fixed");

            const excel = readXlsx((await binary(api(admin).get(url("export?format=xlsx")))).body);
            expect(excel).toHaveLength(5);
            expect(excel[2][6]).toBe("9.1");

            // One resume has gone missing from storage: the rest still download, and the gap is named.
            const { file } = (await appOf(esha, drive._id)).resume;
            const lost = path.join(env.uploadDir, file.key);
            fs.renameSync(lost, `${lost}.away`);
            const zip = await binary(api(coordinator).get(url("resumes.zip")));
            fs.renameSync(`${lost}.away`, lost);
            expect(zip.headers["content-type"]).toBe("application/zip");
            const files = openZip(zip.body);
            const names = [`${roll(asha)}_Asha-Patel_Data.pdf`, `${roll(chirag)}_Chirag-Rao_SDE_REFERRAL.pdf`];
            names.forEach((name) => expect(files.read(name).toString("ascii", 0, 5)).toBe("%PDF-"));
            expect(files.read("MISSING RESUMES.txt").toString()).toContain(roll(esha));
            expect((await api(itCoordinator).get(url("export"))).status).toBe(403);
            expect((await api(asha).get(url("resumes.zip"))).status).toBe(403);
        });

        test("the shortlist is previewed: matched, unmatched and duplicate rows", async () => {
            const res = await uploadSheet(coordinator, url("shortlist/preview"), `S.No,Roll Number,Email\n1,${roll(asha).toLowerCase()},\n2,,${bina.email.toUpperCase()}\n3,${roll(asha)},\n4,${roll(dev)},\n5,${roll(asha)},${bina.email}\n6,,\n7,${roll(chirag)},`);
            expect(res.status).toBe(200);
            expect(res.body.data).toMatchObject({ candidates: 4, counts: { total: 7, matched: 3, unmatched: 3, duplicates: 1 } });
            expect(res.body.data.rows.map((row) => [row.line, row.status, row.reason])).toEqual([
                [2, "MATCHED", null],
                [3, "MATCHED", null],
                [4, "DUPLICATE", "Same student as row 2"],
                [5, "UNMATCHED", "Nobody with this roll number or email applied"],
                [6, "UNMATCHED", "Roll number and email belong to different students"],
                [7, "UNMATCHED", "Roll number or email is missing"],
                [8, "MATCHED", null]
            ]);
            expect((await viewAs(coordinator, drive._id)).rounds).toEqual([]);
            expect((await api(asha).post(url("shortlist/preview"))).status).toBe(403);
        });

        test("publishing a round checks its details and tells everyone", async () => {
            const ids = await Promise.all([asha, bina, chirag].map(idOf));
            const publish = (extra = {}, user = coordinator) => api(user).post(url("rounds"), { ...roundBody(), applicationIds: ids, ...extra });
            expect((await publish({ startAt: inDays(-1) })).body.message).toMatch(/future/);
            expect((await publish({ endAt: inDays(1) })).body.message).toMatch(/end after/);
            expect((await publish({ endAt: inDays(9) })).body.message).toMatch(/3 days/);
            expect((await publish({ meetingLink: "javascript:alert(1)" })).body.message).toMatch(/meeting link/);
            expect((await publish({ mode: "OFFLINE" })).body.message).toMatch(/venue/);
            expect((await publish({ applicationIds: [] })).status).toBe(400);
            expect((await publish({ applicationIds: [...ids, "64b000000000000000000000"] })).status).toBe(409);
            expect((await publish({}, admin)).status).toBe(403);
            expect((await api(coordinator).post(url("selection"), { items: [{ applicationId: ids[0] }], respondBy: inDays(3) })).body.message).toMatch(/at least one round/);

            const both = await Promise.all([publish(), publish()]);
            expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
            const view = await viewAs(coordinator, drive._id);
            expect(view).toMatchObject({ status: "IN_ROUNDS", canPublishRound: false, canSelect: false, counts: { SHORTLISTED: 3, NOT_SHORTLISTED: 1 } });
            expect(view.rounds).toHaveLength(1);
            firstRound = view.rounds[0];
            for (const student of [asha, bina, chirag]) expect(await told(student, /Shortlisted for Aptitude test/)).toBe(1);
            expect(await told(esha, "Result: Acme Corp")).toBe(1);
            await flushEmails();
            expect(mailsTo(asha.email).at(-1).text).toContain("https://meet.example.com/abc");
        });

        test("only shortlisted students see where the round is", async () => {
            expect((await viewAs(asha, drive._id)).rounds[0]).toMatchObject({ result: "SHORTLISTED", meetingLink: "https://meet.example.com/abc" });
            const out = (await viewAs(esha, drive._id)).rounds[0];
            expect(out).toMatchObject({ result: "NOT_SHORTLISTED", name: "Aptitude test" });
            expect(JSON.stringify(out)).not.toContain("meet.example.com");
            expect((await viewAs(dev, drive._id)).rounds[0].result).toBeNull();
        });

        test("the round is on the shortlisted student's board, calendar feed and the planner", async () => {
            const board = (await api(asha).get(`${BASE}/board`)).body.data;
            expect(board.upcoming.map((round) => [round.name, round.drive.company.name])).toEqual([["Aptitude test", "Acme Corp"]]);
            expect((await api(esha).get(`${BASE}/board`)).body.data.upcoming).toEqual([]);
            expect((await api(esha).get(`${BASE}/board`)).body.data.results[0]).toMatchObject({ name: "Aptitude test", mine: "NOT_SHORTLISTED", count: 3 });
            expect((await api(dev).get(`${BASE}/board`)).body.data.results[0].mine).toBeNull();

            const feedOf = async (user) => {
                const link = (await api(user).get("/api/calendar/link")).body.data;
                return (await binary(request(app).get(new URL(link.url).pathname))).body.toString();
            };
            expect(await feedOf(asha)).toContain(`placement-round-${firstRound._id}@campusconnect`);
            expect(await feedOf(esha)).not.toContain("placement-round-");

            const schedule = (await api(coordinator).get(`/api/events/schedule?from=${inDays(0).slice(0, 10)}&to=${inDays(6).slice(0, 10)}`)).body.data;
            expect(schedule.items.find((item) => item.kind === "PLACEMENT")).toMatchObject({ title: "Acme Corp: Aptitude test", audience: ["CE"], batches: ["24"], registeredCount: 3 });
        });

        test("a round can move before it starts, and only a real change is announced", async () => {
            const change = (extra) => api(coordinator).put(url(`rounds/${firstRound._id}`), { ...roundBody({ startAt: firstRound.startAt, endAt: firstRound.endAt }), ...extra });
            expect((await change({})).status).toBe(200);
            expect(await told(asha, /has changed/)).toBe(0);
            const res = await change({ startAt: inDays(3), endAt: inHours(74), name: "Online aptitude test" });
            expect(res.body.data.rounds[0].name).toBe("Online aptitude test");
            expect(await told(asha, /Online aptitude test has changed/)).toBe(1);
            expect(await told(esha, /has changed/)).toBe(0);
            expect((await api(coordinator).post(url(`rounds/${firstRound._id}/finish`))).body.message).toMatch(/hasn't started/);
        });

        test("the next round waits for the last to finish, and campus rounds hold their venue", async () => {
            const ids = await Promise.all([asha, bina].map(idOf));
            const day = inDays(4).slice(0, 10);
            const body = { ...roundBody({ name: "Interview", mode: "OFFLINE", venue: String(venues.hall._id), startAt: `${day}T10:00:00+05:30`, endAt: `${day}T14:00:00+05:30` }), applicationIds: ids };
            expect((await api(coordinator).post(url("rounds"), body)).body.message).toMatch(/Finish Online aptitude test/);
            await passRound(drive._id, firstRound._id);
            expect((await api(coordinator).put(url(`rounds/${firstRound._id}`), roundBody())).body.message).toMatch(/before it starts/);
            expect(await viewAs(coordinator, drive._id)).toMatchObject({ canPublishRound: true, canSelect: true });
            const res = await api(coordinator).post(url("rounds"), body);
            expect(res.status).toBe(201);
            secondRound = res.body.data.rounds[1];
            expect(secondRound.venue.name).toBe("Seminar Hall A");
            expect((await viewAs(chirag, drive._id)).application).toMatchObject({ status: "NOT_SHORTLISTED" });
            expect(await told(esha, "Result: Acme Corp")).toBe(1);

            // An event can't take the hall at that time.
            const club = await makeActiveClub({ mentor: coordinator, president: farhan });
            const slot = await api(farhan).get(`/api/venues/available?eventDate=${day}&startTime=13:00&endTime=15:00`);
            expect(JSON.stringify(slot.body.data)).toContain("Acme Corp — Interview");
            const clash = await api(farhan).post("/api/events", eventPayload(club, venues.hall, { eventDate: day, startTime: "13:00", endTime: "15:00", registrationEnd: inDays(1) }));
            expect(clash.status).toBe(409);
            expect(clash.body.message).toContain("Acme Corp — Interview");
        });

        test("the final selection matches current finalists and reads their role and CTC", async () => {
            await PlacementDrive.updateOne({ _id: drive._id, "rounds._id": secondRound._id }, { $set: { "rounds.$.startAt": new Date(Date.now() - HOUR) } });
            const sheet = `Email,Role,CTC (LPA)\n${asha.email},software engineer,14.5\n${bina.email},Analyst,lots\n${chirag.email},,12\n${esha.email},,\n`;
            const early = await uploadSheet(coordinator, url("selection/preview"), sheet);
            expect(early.body.message).toMatch(/after Interview is finished/);
            expect((await api(coordinator).post(url(`rounds/${secondRound._id}/finish`))).body.data.canSelect).toBe(true);
            const res = await uploadSheet(coordinator, url("selection/preview"), sheet);
            expect(res.body.data.rows.map((row) => [row.status, row.reason, row.role, row.payLabel])).toEqual([
                ["MATCHED", null, "Software Engineer", "₹14.5 LPA"],
                ["INVALID", 'Can\'t read the CTC "lots"', undefined, undefined],
                ["UNMATCHED", "Not shortlisted for Interview", undefined, undefined],
                ["UNMATCHED", "Not shortlisted for Online aptitude test", undefined, undefined]
            ]);
        });

        test("offers go out once, and finalists who weren't chosen hear about it", async () => {
            const item = { applicationId: await idOf(asha), role: "Software Engineer", pay: 1450000 };
            const send = (body) => api(coordinator).post(url("selection"), { items: [item], respondBy: inDays(3), ...body });
            expect((await send({ respondBy: inDays(-1) })).status).toBe(400);
            expect((await send({ respondBy: inDays(90) })).status).toBe(400);
            expect((await send({ items: [{ applicationId: await idOf(chirag) }] })).status).toBe(409);
            const both = await Promise.all([send(), send()]);
            expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
            expect(await told(asha, /You have an offer/)).toBe(1);
            expect(await told(bina, /Final result/)).toBe(1);
            expect((await viewAs(asha, drive._id)).application.offer).toMatchObject({ role: "Software Engineer", payLabel: "₹14.5 LPA" });
            expect((await viewAs(coordinator, drive._id)).canPublishRound).toBe(false);
            expect((await api(coordinator).post(url("complete"))).body.message).toMatch(/still waiting/);
            await flushEmails();
            expect(mailsTo(asha.email).at(-1).text).toMatch(/14\.5 LPA/);
        });

        test("accepting creates a record that can't change, with an optional offer letter", async () => {
            const applicationId = await idOf(asha);
            expect((await api(bina).post(`${BASE}/applications/${applicationId}/accept`)).status).toBe(404);
            const letter = await uploadPdf(asha, "OFFER_LETTER", { application: applicationId }, { name: "Acme offer.pdf" });
            await expect(uploadPdf(bina, "OFFER_LETTER", { application: applicationId })).rejects.toThrow(/can't upload/);
            const accept = () => api(asha).post(`${BASE}/applications/${applicationId}/accept`, { offerLetter: letter });
            const both = await Promise.all([accept(), accept()]);
            expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
            expect(both.find((res) => res.status === 200).body.data.application).toMatchObject({ status: "ACCEPTED", offerLetter: { name: "Acme offer.pdf" } });
            expect(onDisk((await appOf(asha, drive._id)).offerLetter.key)).toBe(true);
            expect((await api(asha).post(`${BASE}/applications/${applicationId}/decline`)).status).toBe(409);

            const record = await PlacementRecord.findOne({ student: asha._id });
            expect(record).toMatchObject({ companyName: "Acme Corp", role: "Software Engineer", pay: 1450000, location: "Ahmedabad", batchCode: "24", departmentCode: "CE", referral: false });
            await PlacementRecord.updateOne({ _id: record._id }, { $set: { pay: 1 } });
            expect((await PlacementRecord.findById(record._id)).pay).toBe(1450000);
            await expect(PlacementRecord.deleteOne({ _id: record._id })).rejects.toThrow(/can't be changed/);
            expect(await told(coordinator, /Offer accepted/)).toBe(1);

            const next = await uploadPdf(asha, "OFFER_LETTER", { application: applicationId }, { name: "Signed.pdf" });
            const { key } = (await appOf(asha, drive._id)).offerLetter;
            expect((await api(asha).put(`${BASE}/applications/${applicationId}/offer-letter`, { media: next })).body.data.application.offerLetter.name).toBe("Signed.pdf");
            expect(onDisk(key)).toBe(false);
        });

        test("a late offer to another finalist, left unanswered, counts as declined", async () => {
            const item = { applicationId: await idOf(bina), role: "Software Engineer" };
            const res = await api(coordinator).post(url("selection"), { items: [item], respondBy: inDays(1) });
            expect(res.body.data.offersSent).toBe(1);
            // No pay in the sheet: the drive's own.
            expect((await appOf(bina, drive._id)).offer.pay).toBe(1200000);
            await PlacementApplication.updateOne({ _id: item.applicationId }, { $set: { "offer.respondBy": new Date(Date.now() - 1000) } });
            expect((await api(bina).post(`${BASE}/applications/${item.applicationId}/accept`)).body.message).toMatch(/has passed/);
            expect(await appOf(bina, drive._id)).toMatchObject({ status: "DECLINED", closedReason: "NO_RESPONSE" });
            expect(await told(bina, /Offer expired/)).toBe(1);
            expect(await PlacementRecord.countDocuments({ student: bina._id })).toBe(0);
        });

        test("completing the drive", async () => {
            expect((await api(admin).post(url("complete"))).status).toBe(403);
            expect((await api(coordinator).post(url("complete"))).body.data).toMatchObject({ status: "COMPLETED", canPublishRound: false, canSelect: false, canComplete: false });
            expect((await api(coordinator).post(url("rounds"), { ...roundBody(), applicationIds: [await idOf(bina)] })).status).toBe(409);
        });

        test("my applications", async () => {
            const mine = (await api(asha).get(`${BASE}/applications/mine`)).body.data;
            expect(mine).toHaveLength(1);
            expect(mine[0]).toMatchObject({ status: "ACCEPTED", drive: { company: { name: "Acme Corp" } }, lastRound: { name: "Interview" } });
            expect((await api(coordinator).get(`${BASE}/applications/mine`)).status).toBe(403);
        });
    });

    describe("the CTC rule and internships (R16.2, R16.15)", () => {
        test("a placed student may only apply to drives paying enough more; a referral can't change that", async () => {
            const small = await publishedDrive(coordinator, { company: { name: "Small Co" }, offer: { roles: ["Dev"], pay: 1849999 } });
            const big = await publishedDrive(coordinator, { company: { name: "Big Co" }, offer: { roles: ["Dev"], pay: 1850000 } });
            const intern = await publishedDrive(coordinator, { type: "INTERNSHIP", company: { name: "Intern Co" }, offer: { roles: ["Intern"], pay: 20000, ppoPossible: true } });
            const blocked = await viewAs(asha, small._id);
            expect(blocked).toMatchObject({ canApply: false, canRequestReferral: false, eligibility: { status: "BLOCKED_BY_CTC", reasons: ["You're placed at ₹14.5 LPA, so you can apply to drives of ₹18.5 LPA or more"] } });
            expect((await applyTo(asha, small._id)).status).toBe(403);
            expect((await api(asha).post(`${BASE}/drives/${small._id}/referrals`, { reason: "Please let me in anyway." })).body.message).toMatch(/CTC rule/);
            expect((await api(coordinator).post(`${BASE}/drives/${small._id}/refer`, { student: String(asha._id) })).status).toBe(409);
            expect((await applyTo(asha, big._id)).status).toBe(201);
            expect((await applyTo(asha, intern._id)).status).toBe(201);
            // Bina has no placement, so nothing changes for her.
            expect((await viewAs(bina, small._id)).canApply).toBe(true);
        });

        test("an internship goes the same way, is recorded apart, and never blocks placements", async () => {
            const drive = await publishedDrive(coordinator, { type: "INTERNSHIP", company: { name: "Summer Co" }, offer: { roles: ["Intern", "Research intern"], pay: 20000 } });
            await applyTo(bina, drive._id);
            await passDeadline(drive._id);
            const id = String((await appOf(bina, drive._id))._id);
            const round = await api(coordinator).post(`${BASE}/drives/${drive._id}/rounds`, { ...roundBody(), applicationIds: [id] });
            await passRound(drive._id, round.body.data.rounds[0]._id);
            const preview = await uploadSheet(coordinator, `${BASE}/drives/${drive._id}/selection/preview`, `Roll no,Role,Stipend\n${roll(bina)},Research Intern,"25,000"\n${roll(bina)},,`);
            expect(preview.body.data.rows[0]).toMatchObject({ status: "MATCHED", role: "Research intern", pay: 25000, payLabel: "₹25,000/month" });
            // Two roles on offer, so the sheet must say which.
            const blank = await uploadSheet(coordinator, `${BASE}/drives/${drive._id}/selection/preview`, `Roll no\n${roll(bina)}`);
            expect(blank.body.data.rows[0]).toMatchObject({ status: "INVALID", reason: "Role is missing" });
            await api(coordinator).post(`${BASE}/drives/${drive._id}/selection`, { items: [{ applicationId: id, role: "Research intern", pay: 25000 }], respondBy: inDays(2) });
            const res = await api(bina).post(`${BASE}/applications/${id}/accept`);
            expect(res.body.data.application.status).toBe("ACCEPTED");
            // Nobody is left to offer a place to, so the drive completes itself.
            expect(res.body.data.status).toBe("COMPLETED");
            expect(await PlacementRecord.findOne({ student: bina._id })).toMatchObject({ type: "INTERNSHIP", pay: 25000 });
            const small = await PlacementDrive.findOne({ "company.name": "Small Co" });
            expect((await viewAs(bina, small._id)).eligibility.status).toBe("ELIGIBLE");
        });
    });

    describe("reminders (R16.16)", () => {
        const at = (driveId, hours) => PlacementDrive.updateOne({ _id: driveId }, { $set: { applyDeadline: new Date(Date.now() + hours * HOUR), remindersSent: [] } });

        test("24 hours and 2 hours before the deadline, to those who can apply but haven't", async () => {
            const drive = await publishedDrive(coordinator, { company: { name: "Remind Co" }, offer: { roles: ["Dev"], pay: 3000000 } });
            await applyTo(asha, drive._id);
            const count = (user, lead) => told(user, `${lead} left to apply: Remind Co`);
            await sweepPlacements();
            expect(await count(bina, "24 hours")).toBe(0);
            await at(drive._id, 23);
            await Promise.all([sweepPlacements(), sweepPlacements()]);
            await sweepPlacements();
            expect(await count(bina, "24 hours")).toBe(1);
            expect(await count(asha, "24 hours")).toBe(0);
            expect(await count(chirag, "24 hours")).toBe(0);
            await PlacementDrive.updateOne({ _id: drive._id }, { $set: { applyDeadline: new Date(Date.now() + 1.5 * HOUR) } });
            await sweepPlacements();
            await sweepPlacements();
            expect(await count(bina, "2 hours")).toBe(1);
            // After a long stop only the nearest reminder goes out.
            await at(drive._id, 1);
            await sweepPlacements();
            expect(await count(bina, "24 hours")).toBe(1);
            await passDeadline(drive._id);
            await sweepPlacements();
            expect((await PlacementDrive.findById(drive._id)).status).toBe("APPLICATIONS_CLOSED");
        });

        test("a day and an hour before a round, to the shortlisted", async () => {
            const drive = await PlacementDrive.findOne({ "company.name": "Remind Co" });
            const id = String((await appOf(asha, drive._id))._id);
            const res = await api(coordinator).post(`${BASE}/drives/${drive._id}/rounds`, { ...roundBody({ name: "HR round" }), applicationIds: [id] });
            const { _id } = res.body.data.rounds[0];
            const move = (hours) => PlacementDrive.updateOne({ _id: drive._id, "rounds._id": _id }, { $set: { "rounds.$.startAt": new Date(Date.now() + hours * HOUR) } });
            await sweepPlacements();
            expect(await told(asha, /HR round — Remind Co/)).toBe(0);
            await move(23);
            await sweepPlacements();
            await sweepPlacements();
            expect(await told(asha, "Tomorrow: HR round — Remind Co")).toBe(1);
            await move(0.9);
            await sweepPlacements();
            await sweepPlacements();
            expect(await told(asha, "In 1 hour: HR round — Remind Co")).toBe(1);
        });

        test("the sweep finishes what a stopped server left half done", async () => {
            const drive = await publishedDrive(coordinator, { company: { name: "Crash Co" }, offer: { roles: ["Dev"], pay: 4000000 } });
            await applyTo(asha, drive._id);
            await applyTo(bina, drive._id);
            const id = (await appOf(asha, drive._id))._id;
            // Stopped right after publishing the round: closed, not locked, results not written.
            await PlacementDrive.updateOne(
                { _id: drive._id },
                { $set: { status: "IN_ROUNDS", applyDeadline: new Date(Date.now() - 1000), applicationsLocked: false, rounds: [{ name: "Test", mode: "ONLINE", startAt: new Date(inDays(2)), endAt: new Date(inDays(2.1)), meetingLink: "https://x.example.com", shortlist: [id], publishedAt: new Date(), applied: false }] } }
            );
            await sweepPlacements();
            await sweepPlacements();
            expect(await appOf(asha, drive._id)).toMatchObject({ status: "SHORTLISTED" });
            expect(await appOf(bina, drive._id)).toMatchObject({ status: "NOT_SHORTLISTED" });
            expect((await appOf(asha, drive._id)).lockedAt).not.toBeNull();
            expect(await told(asha, "Shortlisted for Test: Crash Co")).toBe(1);

            // Accepted, but the record wasn't written.
            await PlacementApplication.updateOne({ _id: id }, { $set: { status: "ACCEPTED", respondedAt: new Date(), offer: { role: "Dev", pay: 4000000, offeredAt: new Date(), respondBy: new Date() } } });
            await sweepPlacements();
            await sweepPlacements();
            expect(await PlacementRecord.countDocuments({ application: id })).toBe(1);
        });
    });

    describe("analytics (R16.17)", () => {
        const get = async (user, query = "") => (await api(user).get(`${BASE}/analytics${query}`)).body.data;

        test("a coordinator sees their department", async () => {
            const data = await get(coordinator);
            const students = await require("../../models/User").countDocuments({ accountType: "STUDENT", departmentCode: "CE", batchCode: "24" });
            expect(data).toMatchObject({ viewer: "COORDINATOR", departmentCode: "CE", type: "PLACEMENT" });
            // Asha holds two accepted offers: placed once, at the better one.
            expect(data.summary).toMatchObject({ students, placed: 1, accepted: 2, offers: 3, highest: 4000000, average: 4000000, median: 4000000, percent: Math.round((1 / students) * 1000) / 10 });
            expect(data.byCompany.find((row) => row.name === "Acme Corp")).toMatchObject({ offers: 2, placed: 1, highest: 1450000 });
            expect(data.students.map((row) => [row.name, row.company])).toEqual([["Asha Patel", "Crash Co"], ["Asha Patel", "Acme Corp"]]);
            expect(data.trend).toHaveLength(1);
            expect((await get(coordinator, "?company=acmecorp&role=Software%20Engineer")).summary).toMatchObject({ placed: 1, offers: 2, companies: 1 });
            expect((await get(coordinator, "?type=INTERNSHIP")).summary).toMatchObject({ placed: 1, highest: 25000 });
            expect((await get(coordinator, "?year=2019-20")).summary).toMatchObject({ placed: 0, drives: 0, percent: null });
            expect((await api(coordinator).get(`${BASE}/analytics?department=IT`)).status).toBe(403);
            expect((await api(coordinator).get(`${BASE}/analytics?year=abc`)).status).toBe(400);
        });

        test("the admin compares departments and companies", async () => {
            await publishedDrive(itCoordinator, { departmentCode: "IT", company: { name: "ACME corp." } });
            const data = await get(admin);
            expect(data.byDepartment.map((row) => row.code)).toEqual(["CE", "IT"]);
            const acme = data.companyMatrix.find((row) => row.key === "acmecorp");
            expect(acme.departments).toEqual({ CE: { offers: 2, placed: 1 }, IT: { offers: 0, placed: 0 } });
            expect((await get(admin, "?department=IT")).summary).toMatchObject({ drives: 1, placed: 0 });
        });

        test("students see an anonymous summary", async () => {
            const data = await get(chirag);
            expect(data).toMatchObject({ viewer: "STUDENT", departmentCode: "CE" });
            expect(data.students).toBeUndefined();
            expect(data.byDepartment).toBeUndefined();
            // One person placed at Acme: their pay isn't shown.
            expect(data.byCompany.find((row) => row.name === "Acme Corp")).toMatchObject({ placed: 1, highest: null, median: null });
            expect(data.summary).toMatchObject({ placed: 1, highest: null, average: null, median: null });
            expect(JSON.stringify(data)).not.toContain("Asha");
            // Students can't look into another department.
            expect((await get(chirag, "?department=IT")).departmentCode).toBe("CE");
        });

        test("PDF and Excel", async () => {
            const pdf = await binary(api(coordinator).get(`${BASE}/analytics/export/pdf`));
            expect(pdf.headers["content-type"]).toBe("application/pdf");
            expect(pdf.body.toString("ascii", 0, 5)).toBe("%PDF-");
            const excel = await binary(api(admin).get(`${BASE}/analytics/export/xlsx`));
            const rows = readXlsx(excel.body);
            expect(rows[0]).toEqual(["Measure", "Value"]);
            expect(rows.find((row) => row[0] === "Highest CTC")[1]).toBe("4000000");
            expect((await api(coordinator).get(`${BASE}/analytics/export/doc`)).status).toBe(400);
            expect((await binary(api(chirag).get(`${BASE}/analytics/export/xlsx`))).body.toString("latin1")).not.toContain("Asha");
        });
    });
});
