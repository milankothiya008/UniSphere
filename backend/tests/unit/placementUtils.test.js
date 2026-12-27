const { academicYearOf, isAcademicYear, nextAcademicYear, semesterOf, nextSemester, semesterLabel, semesterChoices } = require("../../utils/AcademicYear");
const { formatPay, parsePay } = require("../../utils/Pay");
const { crc32, openZip, zipBuffer } = require("../../utils/Zip");
const { readCsv, readTable, readXlsx, toCsv, toXlsx } = require("../../utils/Spreadsheet");
const { criteriaProblems, evaluate } = require("../../services/PlacementEligibilityService");
const { payStats } = require("../../services/PlacementAnalyticsService");
const { requiredPay } = require("../../services/PlacementPolicyService");
const { companyKey, remindersPassed, DEADLINE_REMINDERS } = require("../../services/PlacementDriveService");
const { safeName } = require("../../services/PlacementExportService");

describe("academic years and semesters", () => {
    test("a year runs July to June, on campus time", () => {
        expect(academicYearOf(new Date("2026-06-30T18:29:00Z"))).toBe("2025-26");
        // 1 July 00:00 IST.
        expect(academicYearOf(new Date("2026-06-30T18:30:00Z"))).toBe("2026-27");
        expect(academicYearOf(new Date("2099-12-01T00:00:00Z"))).toBe("2099-00");
        expect(nextAcademicYear("2026-27")).toBe("2027-28");
        expect(["2026-27", "2026-28", "26-27", "", null].map(isAcademicYear)).toEqual([true, false, false, false, false]);
    });

    test("semesters sort in time order", () => {
        expect(semesterOf(new Date("2026-08-01T00:00:00Z"))).toBe("2026-2");
        expect(semesterOf(new Date("2027-02-01T00:00:00Z"))).toBe("2027-1");
        expect([nextSemester("2026-1"), nextSemester("2026-2")]).toEqual(["2026-2", "2027-1"]);
        expect(["2026-1", "2026-2", "2027-1"].sort()).toEqual(["2026-1", "2026-2", "2027-1"]);
        expect(semesterLabel("2026-2")).toBe("Jul–Dec 2026");
        // Verifying in December is usually for the semester about to start.
        expect(semesterChoices(new Date("2026-12-20T00:00:00Z"))).toMatchObject({ current: "2026-2", suggested: "2027-1" });
        expect(semesterChoices(new Date("2026-09-20T00:00:00Z"))).toMatchObject({ current: "2026-2", suggested: "2026-2" });
    });
});

describe("pay", () => {
    test("reads the ways companies write a CTC", () => {
        const cases = { 12: 1200000, "12.5 LPA": 1250000, "₹12,50,000": 1250000, "1250000": 1250000, "Rs. 6 lakh": 600000, "6,00,000 per annum": 600000, "8 lakhs p.a.": 800000, "1.2 cr": 12000000, "7 l/yr": 700000 };
        Object.entries(cases).forEach(([text, pay]) => expect([text, parsePay(text)]).toEqual([text, pay]));
        ["", "abc", "0", "-5", "12 apples", "999 cr"].forEach((text) => expect([text, parsePay(text)]).toEqual([text, null]));
    });

    test("reads stipends", () => {
        const cases = { "25,000/month": 25000, "25k": 25000, "25000 per month": 25000, Unpaid: 0, 0: 0, 500: 500, "₹30,000 pm": 30000 };
        Object.entries(cases).forEach(([text, pay]) => expect([text, parsePay(text, "INTERNSHIP")]).toEqual([text, pay]));
    });

    test("shows it back", () => {
        expect(formatPay(1250000)).toBe("₹12.5 LPA");
        expect(formatPay(2500000, "INTERNSHIP")).toBe("₹25,00,000/month");
        expect(formatPay(0, "INTERNSHIP")).toBe("Unpaid");
        expect(formatPay(null)).toBe("");
    });
});

describe("zip and sheets", () => {
    const rows = [
        ["Roll number", "Name", "CGPA"],
        ["24CEUOG001", 'Asha "AP" Patel, Jr', 8.7],
        ["24CEUOG002", "બીના <Shah> & Co", null]
    ];

    test("a ZIP holds compressed and stored files", async () => {
        expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
        const zip = openZip(await zipBuffer([{ name: "a.txt", data: "hello ".repeat(100) }, { name: "b/ç.pdf", data: Buffer.from([1, 2, 3]), compress: false }]));
        expect(zip.read("a.txt").toString()).toBe("hello ".repeat(100));
        expect([...zip.read("b/ç.pdf")]).toEqual([1, 2, 3]);
        expect(zip.read("missing")).toBeFalsy();
    });

    test("Excel files read back as written", async () => {
        const back = readXlsx(await toXlsx([{ name: "One: [draft]", rows }, { name: "Two", rows: [["x"]] }]));
        expect(back[0]).toEqual(rows[0]);
        expect(back[1]).toEqual(["24CEUOG001", 'Asha "AP" Patel, Jr', "8.7"]);
        expect(back[2].slice(0, 2)).toEqual(["24CEUOG002", "બીના <Shah> & Co"]);
        expect(() => readXlsx(Buffer.from("PK\u0003\u0004 not really"))).toThrow(/couldn't be read/);
    });

    test("CSV quotes, line breaks, separators and formulas", () => {
        const back = readCsv(toCsv([...rows, ["=1+1", "@cmd", "+91 98765 43210"], ["two\nlines", "-", "-5"]]));
        expect(back[1][1]).toBe('Asha "AP" Patel, Jr');
        expect(back[3]).toEqual(["'=1+1", "'@cmd", "+91 98765 43210"]);
        expect(back[4]).toEqual(["two\nlines", "'-", "-5"]);
        expect(readCsv(Buffer.from("sep=;\r\na;b\r\n1;2"))).toEqual([["a", "b"], ["1", "2"]]);
        expect(readCsv(Buffer.from("a\tb\n1\t2"))[1]).toEqual(["1", "2"]);
    });

    test("tables find their headings below a title and skip blank rows", () => {
        const table = readTable({ buffer: Buffer.from("DDU exam cell,,\n\nRoll No.,Student Name,CGPA\n24CEUOG001,Asha,8.7\n,,\n24CEUOG002,Bina,7\n") }, { roll: /^rollno$/, cgpa: /^cgpa$/ }, { anyOf: ["roll"] });
        expect(table).toEqual({ found: ["roll", "cgpa"], rows: [{ line: 4, roll: "24CEUOG001", cgpa: "8.7" }, { line: 6, roll: "24CEUOG002", cgpa: "7" }] });
        const read = (text) => () => readTable({ buffer: Buffer.from(text) }, { roll: /^rollno$/ }, { anyOf: ["roll"], maxRows: 1 });
        expect(read("Name\nAsha")).toThrow(/heading row/);
        expect(read("Roll no\n")).toThrow(/no rows/);
        expect(read("Roll no\n1\n2")).toThrow(/up to 1 rows/);
        expect(() => readTable({ buffer: Buffer.alloc(0) }, {}, { anyOf: [] })).toThrow(/Choose a CSV/);
        expect(() => readTable({ buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) }, {}, { anyOf: [] })).toThrow(/\.xls files/);
    });
});

describe("eligibility", () => {
    const now = new Date("2026-09-01T00:00:00Z");
    const user = { departmentCode: "CE", batchCode: "24" };
    const profile = { cgpa: 8, activeBacklogs: 0, tenth: 90, twelfth: null, diploma: 85, status: "VERIFIED", verifiedSemester: "2026-2" };
    const drive = { departmentCode: "CE", type: "PLACEMENT", offer: { pay: 1200000 }, criteria: { batch: "24", minCgpa: 7.5, maxBacklogs: 0, minTenth: 60, minTwelfth: 60 } };
    const policy = { thresholdType: "FIXED", thresholdValue: 400000 };
    const check = (extra = {}) => evaluate({ drive, user, profile, now, ...extra });

    test("every criterion must hold, and diploma stands in for 12th", () => {
        expect(check().status).toBe("ELIGIBLE");
        const marks = { cgpa: 7, activeBacklogs: 2, tenth: 50, twelfth: null, diploma: 40 };
        expect(criteriaProblems(drive, marks, "25")).toEqual(["Open to batch 2024 only", "CGPA 7 is below 7.5", "2 active backlogs (none allowed)", "10th 50% is below 60%", "Diploma 40% is below 60%"]);
        // Exactly at the limit is enough.
        expect(check({ profile: { ...profile, cgpa: 7.5 } }).status).toBe("ELIGIBLE");
    });

    test("only marks verified for this semester count", () => {
        expect(check({ profile: null })).toMatchObject({ status: "NOT_ELIGIBLE", needsProfile: true });
        expect(check({ profile: { ...profile, status: "PENDING" } }).reasons[0]).toMatch(/waiting for verification/);
        expect(check({ profile: { ...profile, verifiedSemester: "2026-1" } }).reasons[0]).toMatch(/needs verifying/);
        expect(check({ profile: { ...profile, verifiedSemester: "2027-1" } }).status).toBe("ELIGIBLE");
    });

    test("a referral covers criteria but never the CTC rule", () => {
        const low = { ...profile, cgpa: 5 };
        const referral = { status: "APPROVED" };
        expect(check({ profile: low }).status).toBe("NOT_ELIGIBLE");
        expect(check({ profile: low, referral: { status: "PENDING" } }).status).toBe("NOT_ELIGIBLE");
        expect(check({ profile: low, referral }).status).toBe("REFERRED");
        expect(check({ profile: low, referral, placedAt: 900000, policy }).status).toBe("BLOCKED_BY_CTC");
    });

    test("the CTC rule: X + threshold or more, placements only", () => {
        expect(check({ placedAt: 800000, policy }).status).toBe("ELIGIBLE");
        expect(check({ placedAt: 800001, policy }).status).toBe("BLOCKED_BY_CTC");
        expect(check({ placedAt: 5000000, policy: null }).status).toBe("ELIGIBLE");
        expect(check({ placedAt: 5000000, policy, drive: { ...drive, type: "INTERNSHIP" } }).status).toBe("ELIGIBLE");
        expect(requiredPay({ thresholdType: "PERCENT", thresholdValue: 50 }, 800000)).toBe(1200000);
        expect(requiredPay(policy, null)).toBeNull();
    });
});

test("small helpers", () => {
    expect(companyKey("Tata  Consultancy-Services Ltd.")).toBe("tataconsultancyservicesltd");
    expect(companyKey("टाटा")).not.toBe("");
    expect(safeName("Åsha / Patel (Jr.)", "x")).toBe("Asha-Patel-Jr");
    expect(safeName("आशा", "Student")).toBe("Student");
    const now = new Date();
    const inHours = (hours) => new Date(now.getTime() + hours * 3600000);
    expect([30, 12, 1].map((hours) => remindersPassed(inHours(hours), now, DEADLINE_REMINDERS))).toEqual([[], ["24h"], ["24h", "2h"]]);
    // Pay figures count each student once, at their best offer.
    const records = [["a", 10], ["a", 20], ["b", 30], ["c", 50], ["d", 60]].map(([student, pay]) => ({ student, pay }));
    expect(payStats(records)).toEqual({ highest: 60, average: 40, median: 40 });
    expect(payStats([])).toEqual({ highest: null, average: null, median: null });
});
