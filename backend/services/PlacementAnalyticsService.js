const Department = require("../models/Department");
const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementRecord = require("../models/PlacementRecord");
const User = require("../models/User");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { env } = require("../config/env");
const { ACCOUNT_TYPES } = require("../constants/Roles");
const { PLACEMENT_DRIVE_STATUS: D, PLACEMENT_TYPES } = require("../constants/Statuses");
const { academicYearOf } = require("../utils/AcademicYear");
const { formatDate } = require("../utils/CampusTime");
const { formatPay } = require("../utils/Pay");
const { renderPdf, table, NAVY, INK, MUTED } = require("../utils/Pdf");
const { toXlsx, XLSX_MIME } = require("../utils/Spreadsheet");
const { rollNumberOf } = require("../utils/UniversityRules");
const { isAdmin, isStudent } = require("./AuthorizationService");
const { resolveDepartment } = require("./PlacementAccessService");
const { batchName } = require("./PlacementEligibilityService");

// Placement and internship numbers. A coordinator sees their department, the admin every department with a
// company-by-department view, and students an anonymous summary of their own department.
//
// "Placed" means an accepted offer (a PlacementRecord). Pay figures count each placed student once, at their best
// accepted offer. The percentage is out of the active students of the batches that drives were held for.

// Pay for a group this small would point at one person, so students don't see it.
const SMALLEST_GROUP = 3;

const idOf = (value) => String(value);
const groupBy = (rows, keyOf) => {
    const groups = new Map();
    rows.forEach((row) => {
        const key = keyOf(row);
        if (key === null || key === undefined || key === "") return;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    });
    return groups;
};
const distinct = (rows, keyOf) => new Set(rows.map(keyOf)).size;
const percentOf = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

const payStats = (records) => {
    const best = new Map();
    records.forEach((record) => best.set(idOf(record.student), Math.max(best.get(idOf(record.student)) ?? 0, record.pay)));
    const pays = [...best.values()].sort((a, b) => a - b);
    if (!pays.length) return { highest: null, average: null, median: null };
    const middle = Math.floor(pays.length / 2);
    return {
        highest: pays[pays.length - 1],
        average: Math.round(pays.reduce((sum, pay) => sum + pay, 0) / pays.length),
        median: pays.length % 2 ? pays[middle] : Math.round((pays[middle - 1] + pays[middle]) / 2)
    };
};

/** Active students per "CE:24". */
const cohortSizes = async (departmentCode) => {
    const rows = await User.aggregate([
        { $match: { accountType: ACCOUNT_TYPES.STUDENT, isActive: true, isEmailVerified: true, ...(departmentCode ? { departmentCode } : {}) } },
        { $group: { _id: { department: "$departmentCode", batch: "$batchCode" }, count: { $sum: 1 } } }
    ]);
    return new Map(rows.map((row) => [`${row._id.department}:${row._id.batch}`, row.count]));
};

const cohortOf = (drives, sizes) => [...new Set(drives.map((drive) => `${drive.departmentCode}:${drive.criteria.batch}`))].reduce((sum, key) => sum + (sizes.get(key) || 0), 0);

const summarise = ({ drives, records, offers }, cohortDrives, sizes) => {
    const placed = distinct(records, (record) => idOf(record.student));
    const students = cohortOf(cohortDrives, sizes);
    return {
        students,
        placed,
        percent: percentOf(placed, students),
        offers: offers.length,
        accepted: records.length,
        companies: distinct(drives, (drive) => drive.company.key),
        drives: drives.length,
        referrals: records.filter((record) => record.referral).length,
        ...payStats(records)
    };
};

const getAnalytics = async (actor, query = {}) => {
    const student = isStudent(actor);
    const departmentCode = student ? actor.departmentCode : await resolveDepartment(actor, query.department);
    const type = Object.values(PLACEMENT_TYPES).includes(query.type) ? query.type : PLACEMENT_TYPES.PLACEMENT;
    const year = query.year === "ALL" ? null : String(query.year || academicYearOf());
    const scope = departmentCode ? { departmentCode } : {};

    // Everything of this type in scope; the filters are applied in memory so the trend and the options stay whole.
    const [allDrives, allRecords, sizes, departments] = await Promise.all([
        PlacementDrive.find({ ...scope, type, status: { $ne: D.DRAFT } }).select("academicYear departmentCode company criteria.batch offer.roles").lean(),
        PlacementRecord.find({ ...scope, type }).lean(),
        cohortSizes(departmentCode),
        Department.find(departmentCode ? { code: departmentCode } : {}).select("code name").sort({ code: 1 }).lean()
    ]);
    const driveOf = new Map(allDrives.map((drive) => [idOf(drive._id), drive]));
    const allOffers = (await PlacementApplication.find({ ...scope, type, "offer.offeredAt": { $ne: null } }).select("drive snapshot.batchCode offer.role offer.pay").lean())
        .filter((offer) => driveOf.has(idOf(offer.drive)))
        .map((offer) => {
            const drive = driveOf.get(idOf(offer.drive));
            return { drive: offer.drive, academicYear: drive.academicYear, departmentCode: drive.departmentCode, companyKey: drive.company.key, companyName: drive.company.name, sector: drive.company.sector, batchCode: offer.snapshot.batchCode, role: offer.offer.role };
        });

    const { batch, company, role } = query;
    const keep = (withYear) => ({
        cohort: (drive) => (!withYear || !year || drive.academicYear === year) && (!batch || drive.criteria.batch === batch),
        drive: (drive) => (!withYear || !year || drive.academicYear === year) && (!batch || drive.criteria.batch === batch) && (!company || drive.company.key === company) && (!role || drive.offer.roles.includes(role)),
        row: (row) => (!withYear || !year || row.academicYear === year) && (!batch || row.batchCode === batch) && (!company || row.companyKey === company) && (!role || row.role === role)
    });
    const inYear = keep(true);
    const data = { drives: allDrives.filter(inYear.drive), records: allRecords.filter(inYear.row), offers: allOffers.filter(inYear.row) };
    const cohortDrives = allDrives.filter(inYear.cohort);
    const only = (test) => ({ drives: data.drives.filter(test.drive), records: data.records.filter(test.row), offers: data.offers.filter(test.row) });

    const names = new Map(allDrives.map((drive) => [drive.company.key, drive.company.name]));
    const nameOf = (key) => names.get(key) || allRecords.find((record) => record.companyKey === key)?.companyName || key;
    const hidePay = (row) => (student && row.placed < SMALLEST_GROUP ? { ...row, highest: null, average: null, median: null } : row);

    const byCompany = [...groupBy(data.drives, (drive) => drive.company.key).keys()]
        .map((key) => {
            const part = only({ drive: (drive) => drive.company.key === key, row: (row) => row.companyKey === key });
            return hidePay({ key, name: nameOf(key), sector: part.drives.find((drive) => drive.company.sector)?.company.sector || "", drives: part.drives.length, offers: part.offers.length, placed: distinct(part.records, (record) => idOf(record.student)), ...payStats(part.records) });
        })
        .sort((a, b) => b.placed - a.placed || b.offers - a.offers || a.name.localeCompare(b.name));

    const byRole = [...groupBy(data.offers, (offer) => offer.role)]
        .map(([name, offers]) => {
            const records = data.records.filter((record) => record.role === name);
            return hidePay({ name, offers: offers.length, placed: distinct(records, (record) => idOf(record.student)), ...payStats(records) });
        })
        .sort((a, b) => b.placed - a.placed || b.offers - a.offers || a.name.localeCompare(b.name));

    const batches = [...new Set([...cohortDrives.map((drive) => drive.criteria.batch), ...data.records.map((record) => record.batchCode)])].filter(Boolean).sort();
    const byBatch = batches.map((code) =>
        hidePay({
            batch: code,
            name: batchName(code),
            ...summarise(only({ drive: (drive) => drive.criteria.batch === code, row: (row) => row.batchCode === code }), cohortDrives.filter((drive) => drive.criteria.batch === code), sizes)
        })
    );

    const bySector = [...groupBy(data.records, (record) => record.sector || "Other")]
        .map(([name, records]) => hidePay({ name, placed: distinct(records, (record) => idOf(record.student)), ...payStats(records) }))
        .sort((a, b) => b.placed - a.placed || a.name.localeCompare(b.name));

    // Year over year, with the other filters still applied.
    const anyYear = keep(false);
    const years = [...new Set([...allDrives.map((drive) => drive.academicYear), ...allRecords.map((record) => record.academicYear)])].sort();
    const trend = years.map((key) =>
        hidePay({
            year: key,
            ...summarise(
                {
                    drives: allDrives.filter((drive) => drive.academicYear === key && anyYear.drive(drive)),
                    records: allRecords.filter((record) => record.academicYear === key && anyYear.row(record)),
                    offers: allOffers.filter((offer) => offer.academicYear === key && anyYear.row(offer))
                },
                allDrives.filter((drive) => drive.academicYear === key && anyYear.cohort(drive)),
                sizes
            )
        })
    );

    const result = {
        type,
        year: year || "ALL",
        departmentCode,
        viewer: student ? "STUDENT" : isAdmin(actor) ? "ADMIN" : "COORDINATOR",
        filters: { batch: batch || null, company: company || null, role: role || null },
        options: {
            years: [...new Set([...years, academicYearOf()])].sort().reverse(),
            batches: [...new Set([...allDrives.map((drive) => drive.criteria.batch), ...allRecords.map((record) => record.batchCode)])].filter(Boolean).sort(),
            companies: [...names].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name)),
            roles: [...new Set([...allDrives.flatMap((drive) => drive.offer.roles), ...allRecords.map((record) => record.role)])].sort()
        },
        summary: hidePay(summarise(data, cohortDrives, sizes)),
        byCompany,
        byRole,
        byBatch,
        bySector,
        trend
    };

    if (isAdmin(actor) && !departmentCode) {
        result.byDepartment = departments
            .map(({ code, name }) => ({
                code,
                name,
                ...summarise(only({ drive: (drive) => drive.departmentCode === code, row: (row) => row.departmentCode === code }), cohortDrives.filter((drive) => drive.departmentCode === code), sizes)
            }))
            .filter((row) => row.drives || row.offers);
        // Which departments each company recruited from.
        result.companyMatrix = byCompany.map((row) => ({
            key: row.key,
            name: row.name,
            departments: Object.fromEntries(
                result.byDepartment
                    .map(({ code }) => {
                        const part = only({ drive: (drive) => drive.company.key === row.key && drive.departmentCode === code, row: (item) => item.companyKey === row.key && item.departmentCode === code });
                        return [code, part.drives.length ? { offers: part.offers.length, placed: distinct(part.records, (record) => idOf(record.student)) } : null];
                    })
                    .filter(([, value]) => value)
            ),
            offers: row.offers,
            placed: row.placed
        }));
    }

    if (!student) {
        const users = await User.find({ _id: { $in: data.records.map((record) => record.student) } }).select("name email").lean();
        const userOf = new Map(users.map((user) => [idOf(user._id), user]));
        result.students = data.records
            .map((record) => {
                const user = userOf.get(idOf(record.student));
                return {
                    _id: record._id,
                    name: user?.name || "Former student",
                    rollNumber: user ? rollNumberOf(user.email) : "",
                    departmentCode: record.departmentCode,
                    batch: batchName(record.batchCode),
                    company: record.companyName,
                    role: record.role,
                    pay: record.pay,
                    location: record.location,
                    referral: record.referral,
                    academicYear: record.academicYear,
                    acceptedAt: record.acceptedAt
                };
            })
            .sort((a, b) => b.pay - a.pay || a.rollNumber.localeCompare(b.rollNumber));
    }
    return result;
};

// ---------------------------------------------------------------- Exports

const words = (data) => {
    const internship = data.type === PLACEMENT_TYPES.INTERNSHIP;
    return { title: internship ? "Internship report" : "Placement report", placed: internship ? "Interns" : "Placed", pay: internship ? "stipend" : "CTC", percent: internship ? "Internship %" : "Placement %" };
};

/** The filters in words, e.g. "CE · 2026-27 · Batch 2023". */
const scopeLine = (data) =>
    [
        data.departmentCode || "All departments",
        data.year === "ALL" ? "All years" : data.year,
        data.filters.batch && `Batch ${batchName(data.filters.batch)}`,
        data.filters.company && data.options.companies.find((item) => item.key === data.filters.company)?.name,
        data.filters.role
    ]
        .filter(Boolean)
        .join(" · ");

/** The report as tables, shared by the PDF and the Excel file. `pay` formats an amount for that file. */
const sections = (data, pay) => {
    const label = words(data);
    const percent = (value) => (value === null ? "" : `${value}%`);
    const { summary } = data;
    const payHeads = [`Highest ${label.pay}`, `Average ${label.pay}`, `Median ${label.pay}`];
    const pays = (row) => [pay(row.highest), pay(row.average), pay(row.median)];
    return [
        {
            name: "Summary",
            head: ["Measure", "Value"],
            rows: [
                [label.percent, percent(summary.percent)],
                ["Students", summary.students],
                [data.type === PLACEMENT_TYPES.INTERNSHIP ? "Students with an internship" : "Students placed", summary.placed],
                ["Offers", summary.offers],
                ["Companies", summary.companies],
                ["Drives", summary.drives],
                [payHeads[0], pay(summary.highest)],
                [payHeads[1], pay(summary.average)],
                [payHeads[2], pay(summary.median)]
            ]
        },
        data.byDepartment && { name: "Departments", head: ["Department", "Students", label.placed, label.percent, "Offers", "Companies", ...payHeads], rows: data.byDepartment.map((row) => [row.code, row.students, row.placed, percent(row.percent), row.offers, row.companies, ...pays(row)]) },
        { name: "Companies", head: ["Company", "Sector", "Drives", "Offers", label.placed, ...payHeads], rows: data.byCompany.map((row) => [row.name, row.sector, row.drives, row.offers, row.placed, ...pays(row)]) },
        data.companyMatrix && {
            name: "Companies by department",
            head: ["Company", ...data.byDepartment.map((row) => row.code), "Total"],
            rows: data.companyMatrix.map((row) => [row.name, ...data.byDepartment.map(({ code }) => row.departments[code]?.placed ?? ""), row.placed]),
            wide: true
        },
        { name: "Roles", head: ["Role", "Offers", label.placed, ...payHeads], rows: data.byRole.map((row) => [row.name, row.offers, row.placed, ...pays(row)]) },
        { name: "Batches", head: ["Batch", "Students", label.placed, label.percent, "Offers", ...payHeads], rows: data.byBatch.map((row) => [row.name, row.students, row.placed, percent(row.percent), row.offers, ...pays(row)]) },
        { name: "Sectors", head: ["Sector", label.placed, ...payHeads], rows: data.bySector.map((row) => [row.name, row.placed, ...pays(row)]) },
        { name: "Year by year", head: ["Year", "Students", label.placed, label.percent, "Offers", "Companies", ...payHeads], rows: data.trend.map((row) => [row.year, row.students, row.placed, percent(row.percent), row.offers, row.companies, ...pays(row)]) },
        data.students && {
            name: "Students",
            head: ["Roll number", "Name", "Department", "Batch", "Company", "Role", data.type === PLACEMENT_TYPES.INTERNSHIP ? "Stipend" : "CTC", "Location", "Source", "Year", "Accepted on"],
            rows: data.students.map((row) => [row.rollNumber, row.name, row.departmentCode, row.batch, row.company, row.role, pay(row.pay), row.location, row.referral ? "Referral" : "Eligible", row.academicYear, formatDate(row.acceptedAt)]),
            sheetOnly: ["Location", "Source", "Year", "Accepted on"]
        }
    ].filter(Boolean);
};

const fileBase = (data) => `${data.type === PLACEMENT_TYPES.INTERNSHIP ? "Internships" : "Placements"}-${data.departmentCode || "All"}-${data.year}`;

const toPdf = (data) => {
    const label = words(data);
    // The built-in PDF fonts have no rupee sign.
    const pay = (value) => (value === null ? "–" : formatPay(value, data.type).replace("₹", "Rs "));
    return renderPdf({ size: "A4", margin: 40, info: { Title: `${label.title} — ${scopeLine(data)}` } }, (doc) => {
        const width = doc.page.width - 80;
        doc.fillColor(MUTED).font("Helvetica").fontSize(9).text(env.universityName.toUpperCase(), 40, 40, { characterSpacing: 1 });
        doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(22).text(label.title, 40, 54);
        doc.fillColor(INK).font("Helvetica").fontSize(11).text(scopeLine(data), 40, 82);
        doc.fillColor(MUTED).fontSize(9).text(`Generated ${formatDate(new Date())}`, 40, 98);
        doc.y = 122;
        sections(data, pay).forEach((section) => {
            const columns = section.head.map((heading, index) => ({ heading, index })).filter(({ heading }) => !section.sheetOnly?.includes(heading));
            if (doc.y > doc.page.height - 130) doc.addPage();
            doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(13).text(section.name, 40, doc.y);
            doc.moveDown(0.5);
            // The first column holds names, so it gets twice the room.
            const share = width / (columns.length + 1);
            const layout = columns.map(({ heading }, position) => ({ label: heading, width: section.name === "Summary" ? width / 2 : position === 0 ? share * 2 : share, bold: position === 0 }));
            table(doc, { x: 40, columns: layout, rows: section.rows.map((row) => columns.map(({ index }) => row[index])), empty: "Nothing to show yet." });
        });
    });
};

const exportAnalytics = async (actor, query, format) => {
    if (!["pdf", "xlsx"].includes(format)) throw new AppError("Choose PDF or Excel", 400, ERROR_CODES.VALIDATION_ERROR);
    const data = await getAnalytics(actor, query);
    if (format === "pdf") return { body: await toPdf(data), type: "application/pdf", filename: `${fileBase(data)}.pdf` };
    const sheets = sections(data, (value) => value).map(({ name, head, rows }) => ({ name, rows: [head, ...rows] }));
    return { body: await toXlsx(sheets), type: XLSX_MIME, filename: `${fileBase(data)}.xlsx` };
};

module.exports = { getAnalytics, exportAnalytics, payStats };
