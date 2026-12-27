const { PLACEMENT_TYPES } = require("../constants/Statuses");

// Pay is stored in whole rupees: per year for placements (CTC) and per month for internships (stipend).

const LAKH = 100000;
const MAX_PAY = 100000000;

const trimmed = (value, digits = 2) => String(Number(value.toFixed(digits)));

/** "₹12.5 LPA", "₹25,000/month" or "Unpaid". */
const formatPay = (pay, type = PLACEMENT_TYPES.PLACEMENT) => {
    if (pay === null || pay === undefined) return "";
    if (type === PLACEMENT_TYPES.INTERNSHIP) return pay > 0 ? `₹${Math.round(pay).toLocaleString("en-IN")}/month` : "Unpaid";
    return `₹${trimmed(pay / LAKH)} LPA`;
};

/**
 * Pay typed in a company's sheet, in rupees; null when it can't be read. Understands "12", "12.5 LPA",
 * "₹12,50,000", "6 lakh", "25k", "25,000/month" and "unpaid". A bare number up to 1000 in a placement sheet
 * means lakhs, because nobody is offered ₹12 a year.
 */
const parsePay = (value, type = PLACEMENT_TYPES.PLACEMENT) => {
    const text = String(value ?? "").toLowerCase().replace(/[₹,\s]/g, "").replace(/^(rs\.?|inr)/, "");
    if (!text) return null;
    const internship = type === PLACEMENT_TYPES.INTERNSHIP;
    if (/^(unpaid|nil|none|na|n\/a)$/.test(text)) return internship ? 0 : null;
    const match = /^(\d+(?:\.\d+)?)(.*)$/.exec(text);
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2].replace(/(\/-|\/?p\.?a\.?|\/?(per)?(annum|year|yr)|\/?p\.?m\.?|\/?(per)?month|\/mo|inr|rs\.?)$/, "");
    let rupees;
    if (/^(l|lac|lacs|lakh|lakhs|lpa)$/.test(unit) || match[2] === "lpa") rupees = amount * LAKH;
    else if (/^(k|thousand)$/.test(unit)) rupees = amount * 1000;
    else if (/^(cr|crore|crores)$/.test(unit)) rupees = amount * 100 * LAKH;
    else if (unit === "") rupees = !internship && amount <= 1000 ? amount * LAKH : amount;
    else return null;
    rupees = Math.round(rupees);
    if (rupees > MAX_PAY || (!internship && rupees <= 0)) return null;
    return rupees;
};

module.exports = { formatPay, parsePay, MAX_PAY, LAKH };
