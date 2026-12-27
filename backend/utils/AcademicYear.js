const { offsetMinutes } = require("./CampusTime");

// Academic years run July to June ("2026-27"), with semesters July–December ("2026-2") and
// January–June ("2027-1"). The keys sort in time order, so they can be compared as text.

const campusDate = (date = new Date()) => new Date(new Date(date).getTime() + offsetMinutes() * 60000);
const DAY = 86400000;
const two = (year) => String(year % 100).padStart(2, "0");
const yearKey = (startYear) => `${startYear}-${two(startYear + 1)}`;

const academicYearOf = (date = new Date()) => {
    const local = campusDate(date);
    return yearKey(local.getUTCMonth() >= 6 ? local.getUTCFullYear() : local.getUTCFullYear() - 1);
};

const isAcademicYear = (value) => {
    const match = /^(20\d{2})-(\d{2})$/.exec(String(value || ""));
    return Boolean(match) && yearKey(Number(match[1])) === value;
};

const nextAcademicYear = (year) => yearKey(Number(String(year).slice(0, 4)) + 1);

const semesterOf = (date = new Date()) => {
    const local = campusDate(date);
    return `${local.getUTCFullYear()}-${local.getUTCMonth() >= 6 ? 2 : 1}`;
};

const nextSemester = (semester) => {
    const [year, half] = String(semester).split("-").map(Number);
    return half === 1 ? `${year}-2` : `${year + 1}-1`;
};

const semesterLabel = (semester) => {
    const [year, half] = String(semester).split("-");
    return half === "1" ? `Jan–Jun ${year}` : `Jul–Dec ${year}`;
};

/** The semesters a coordinator can verify for. In a semester's last month the next one is suggested. */
const semesterChoices = (date = new Date()) => {
    const current = semesterOf(date);
    const next = nextSemester(current);
    const almostOver = semesterOf(new Date(new Date(date).getTime() + 30 * DAY)) !== current;
    return { current, options: [current, next].map((value) => ({ value, label: semesterLabel(value) })), suggested: almostOver ? next : current };
};

module.exports = { academicYearOf, isAcademicYear, nextAcademicYear, semesterOf, nextSemester, semesterLabel, semesterChoices };
