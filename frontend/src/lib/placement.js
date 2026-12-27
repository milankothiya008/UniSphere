import { batchLabel, countdownParts, formatDate, plural } from "./format";

// Pay is kept in whole rupees: a year for placements (CTC), a month for internships (stipend).
const LAKH = 100000;

export const isInternship = (type) => type === "INTERNSHIP";
export const typeLabel = (type) => (isInternship(type) ? "Internship" : "Placement");
export const payWord = (type) => (isInternship(type) ? "Stipend" : "CTC");

/** "₹12.5 LPA", "₹25,000/month" or "Unpaid"; a dash when there's no figure. */
export const formatPay = (pay, type = "PLACEMENT") => {
    if (pay === null || pay === undefined) return "—";
    if (isInternship(type)) return pay > 0 ? `₹${Math.round(pay).toLocaleString("en-IN")}/month` : "Unpaid";
    return `₹${Number((pay / LAKH).toFixed(2))} LPA`;
};

/** What a pay field shows: lakhs a year for a CTC, rupees a month for a stipend. */
export const toPayInput = (pay, type) => (pay === null || pay === undefined ? "" : String(isInternship(type) ? pay : Number((pay / LAKH).toFixed(5))));
export const fromPayInput = (value, type) => (String(value ?? "").trim() === "" ? null : Math.round(Number(value) * (isInternship(type) ? 1 : LAKH)));

/** The CTC a student placed at `pay` needs next, under a department's rule. */
export const nextAllowedPay = (policy, pay) => (policy.thresholdType === "PERCENT" ? Math.round((pay * (100 + policy.thresholdValue)) / 100) : pay + policy.thresholdValue);

export const policyLabel = (policy) => (policy.thresholdType === "PERCENT" ? `${policy.thresholdValue}% above the current CTC` : `${formatPay(policy.thresholdValue)} above the current CTC`);

/** "Batch 2023 · CGPA 7+ · no backlogs · 10th 60%+". */
export const criteriaParts = ({ batch, minCgpa, maxBacklogs, minTenth, minTwelfth } = {}) => {
    const given = (value) => value !== null && value !== undefined;
    return [
        batch && `Batch ${batchLabel(batch)}`,
        given(minCgpa) && `CGPA ${minCgpa}+`,
        given(maxBacklogs) && (maxBacklogs === 0 ? "No active backlogs" : `Up to ${plural(maxBacklogs, "active backlog")}`),
        given(minTenth) && `10th ${minTenth}%+`,
        given(minTwelfth) && `12th or diploma ${minTwelfth}%+`
    ].filter(Boolean);
};

/** "Closes in 2 days 5 hrs". */
export const closesIn = (deadline, now = Date.now()) => {
    const parts = countdownParts(new Date(deadline) - now);
    return `Closes in ${parts
        .filter(([value], index) => value > 0 || index === parts.length - 1)
        .slice(0, 2)
        .map(([value, unit]) => `${value} ${unit}`)
        .join(" ")}`;
};

/** What a finished application came to, in words. */
export const outcomeText = (application) => {
    if (application.closedReason === "NO_RESPONSE") return "The offer wasn't answered in time";
    if (application.closedReason === "NOT_SELECTED") return "Not selected in the final round";
    if (application.closedReason === "NOT_SHORTLISTED") return "Not shortlisted";
    if (application.status === "DECLINED") return "You declined this offer";
    if (application.status === "ACCEPTED") return `Accepted${application.respondedAt ? ` on ${formatDate(application.respondedAt)}` : ""}`;
    return null;
};

/** Saves a small CSV made in the browser (sample sheets). */
export const downloadCsv = (filename, rows) => {
    const cell = (value) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
    const url = URL.createObjectURL(new Blob([`\ufeff${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
};
