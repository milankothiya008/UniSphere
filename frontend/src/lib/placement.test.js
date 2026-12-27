import { closesIn, criteriaParts, formatPay, fromPayInput, nextAllowedPay, outcomeText, policyLabel, toPayInput } from "./placement";

describe("pay", () => {
    test("a CTC reads in lakh a year, a stipend in rupees a month", () => {
        expect(formatPay(1250000)).toBe("₹12.5 LPA");
        expect(formatPay(25000, "INTERNSHIP")).toBe("₹25,000/month");
        expect(formatPay(0, "INTERNSHIP")).toBe("Unpaid");
        expect(formatPay(null)).toBe("—");
    });

    test.each([
        ["12.5", "PLACEMENT", 1250000],
        ["7.85", "PLACEMENT", 785000],
        ["25000", "INTERNSHIP", 25000]
    ])("%s typed for a %s is saved as %i rupees and shown the same again", (typed, type, rupees) => {
        expect(fromPayInput(typed, type)).toBe(rupees);
        expect(toPayInput(rupees, type)).toBe(typed);
    });

    test("an empty field stays empty rather than becoming 0", () => {
        expect(fromPayInput("", "PLACEMENT")).toBeNull();
        expect(toPayInput(null, "PLACEMENT")).toBe("");
    });
});

test("the CTC rule: what a placed student needs next", () => {
    expect(nextAllowedPay({ thresholdType: "PERCENT", thresholdValue: 20 }, 600000)).toBe(720000);
    expect(nextAllowedPay({ thresholdType: "FIXED", thresholdValue: 300000 }, 600000)).toBe(900000);
    expect(policyLabel({ thresholdType: "PERCENT", thresholdValue: 20 })).toBe("20% above the current CTC");
    expect(policyLabel({ thresholdType: "FIXED", thresholdValue: 300000 })).toBe("₹3 LPA above the current CTC");
});

test("only the criteria that are set are listed; zero backlogs is a limit, not a gap", () => {
    expect(criteriaParts({ batch: "23", minCgpa: 7, maxBacklogs: 0, minTenth: null, minTwelfth: 60 })).toEqual(["Batch 2023", "CGPA 7+", "No active backlogs", "12th or diploma 60%+"]);
    expect(criteriaParts({ maxBacklogs: 2 })).toEqual(["Up to 2 active backlogs"]);
    expect(criteriaParts()).toEqual([]);
});

test("the deadline shows its two largest units", () => {
    const now = Date.now();
    expect(closesIn(now + (2 * 24 + 5) * 3600000 + 1000, now)).toBe("Closes in 2 days 5 hrs");
});

test("why an application ended", () => {
    expect(outcomeText({ status: "DECLINED", closedReason: "NO_RESPONSE" })).toMatch(/answered in time/);
    expect(outcomeText({ status: "DECLINED" })).toBe("You declined this offer");
    expect(outcomeText({ status: "APPLIED" })).toBeNull();
});
