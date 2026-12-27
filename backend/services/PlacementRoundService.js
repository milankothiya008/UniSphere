const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const Venue = require("../models/Venue");
const mongoose = require("mongoose");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { AUDIT_ACTIONS, PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_CLOSED_REASONS: CLOSED, PLACEMENT_DRIVE_STATUS: D, ROUND_MODES, VENUE_STATUS } = require("../constants/Statuses");
const { formatPay, parsePay, MAX_PAY } = require("../utils/Pay");
const { readTable } = require("../utils/Spreadsheet");
const { recordAudit } = require("./AuditService");
const { ROUND_REMINDERS, loadManaged, remindersPassed, roundOver, staffView } = require("./PlacementDriveService");
const lifecycle = require("./PlacementLifecycleService");
const mailer = require("./PlacementMailer");
const { EMAIL, ROLL } = require("./PlacementProfileService");
const { assertVenueAvailable, assertVenueFitsAudience, withVenueLock } = require("./VenueService");

// After the deadline: the company's shortlist becomes a published round, round after round, until the final
// selection goes out as offers. Sheets are previewed first — nothing changes until the coordinator publishes.

const DAY = 86400000;
const MAX_ROUNDS = 15;
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const conflict = (message) => new AppError(message, 409, ERROR_CODES.INVALID_STATE);
const changedMeanwhile = () => new AppError("Someone else just changed this drive. Refresh the page and try again.", 409, ERROR_CODES.CONFLICT);

const RUNNING = [A.APPLIED, A.SHORTLISTED];
const lastRound = (drive) => drive.rounds[drive.rounds.length - 1] || null;

/** Finishes a published round whose results didn't reach every application (the server stopped halfway). */
const settleRounds = async (drive) => {
    for (const round of drive.rounds.filter((item) => !item.applied)) await lifecycle.applyRound(drive, round);
};

// ---------------------------------------------------------------- Which stage the drive is at

const assertCanPublishRound = (drive) => {
    if ([D.DRAFT, D.PUBLISHED].includes(drive.status)) throw conflict("Rounds can be published after the apply deadline");
    if (drive.status === D.COMPLETED) throw conflict("This drive is completed");
    if (drive.finalSelectionAt) throw conflict("The final selection has been sent, so there can't be another round");
    const last = lastRound(drive);
    if (last && !roundOver(last)) throw conflict(`Finish ${last.name} before publishing the next round`);
    if (drive.rounds.length >= MAX_ROUNDS) throw conflict(`A drive can have up to ${MAX_ROUNDS} rounds`);
};

const assertCanSelect = (drive) => {
    if (drive.status === D.COMPLETED) throw conflict("This drive is completed");
    const last = lastRound(drive);
    if (drive.status !== D.IN_ROUNDS || !last) throw conflict("Publish at least one round before the final selection");
    if (!roundOver(last)) throw conflict(`The final selection can be uploaded after ${last.name} is finished`);
};

// ---------------------------------------------------------------- Matching a company's sheet to the applicants

// Finalists, including ones not chosen the first time or who let an offer lapse.
const SELECTABLE = (application) => application.status === A.SHORTLISTED || (application.status === A.NOT_SHORTLISTED && application.closedReason === CLOSED.NOT_SELECTED) || (application.status === A.DECLINED && application.closedReason === CLOSED.NO_RESPONSE);

const whyNot = (drive, application) => {
    if (application.status === A.WITHDRAWN) return "Withdrew the application";
    if ([A.OFFERED, A.ACCEPTED].includes(application.status)) return "Already has an offer";
    if (application.status === A.DECLINED) return "Declined the offer";
    const out = application.roundResults.find((result) => !result.shortlisted);
    const round = out && drive.rounds.find((item) => String(item._id) === String(out.round));
    return round ? `Not shortlisted for ${round.name}` : "Not in the running any more";
};

/** Each row with the applicant it belongs to: MATCHED, DUPLICATE or UNMATCHED (with the reason). */
const matchRows = (drive, applications, rows, isCandidate) => {
    const byRoll = new Map(applications.map((application) => [application.snapshot.rollNumber, application]));
    const byEmail = new Map(applications.map((application) => [application.snapshot.email.toLowerCase(), application]));
    const find = (value) => (value.includes("@") ? byEmail.get(value.toLowerCase()) : byRoll.get(value.toUpperCase().replace(/\s/g, "")));
    const seen = new Map();
    return rows.map((row) => {
        const out = { line: row.line, value: row.roll || row.email || "", status: "UNMATCHED", reason: null, application: null };
        if (!out.value) return { ...out, reason: "Roll number or email is missing" };
        const matches = [row.roll, row.email].filter(Boolean).map(find).filter(Boolean);
        if (matches.length === 2 && matches[0] !== matches[1]) return { ...out, reason: "Roll number and email belong to different students" };
        const application = matches[0];
        if (!application) return { ...out, reason: "Nobody with this roll number or email applied" };
        const named = { ...out, application: { _id: application._id, name: application.snapshot.name, rollNumber: application.snapshot.rollNumber, referral: application.referral } };
        const id = String(application._id);
        if (seen.has(id)) return { ...named, status: "DUPLICATE", reason: `Same student as row ${seen.get(id)}` };
        if (!isCandidate(application)) return { ...named, reason: whyNot(drive, application) };
        seen.set(id, row.line);
        return { ...named, status: "MATCHED" };
    });
};

const previewView = (rows, candidates) => {
    const count = (status) => rows.filter((row) => row.status === status).length;
    return { rows, candidates, counts: { total: rows.length, matched: count("MATCHED"), unmatched: count("UNMATCHED"), duplicates: count("DUPLICATE"), invalid: count("INVALID") } };
};

const allApplications = (drive) => PlacementApplication.find({ drive: drive._id }).select("snapshot status closedReason roundResults referral").lean();

// ---------------------------------------------------------------- Rounds

const loadForRounds = async (actor, driveId) => {
    const drive = await loadManaged(actor, driveId);
    if (drive.rounds.some((round) => !round.applied)) {
        await settleRounds(drive);
        return PlacementDrive.findById(drive._id);
    }
    return drive;
};

const previewShortlist = async (actor, driveId, file) => {
    const drive = await loadForRounds(actor, driveId);
    assertCanPublishRound(drive);
    const { rows } = readTable(file, { roll: ROLL, email: EMAIL }, { anyOf: ["roll", "email"], maxRows: 2000, what: "The shortlist" });
    const applications = await allApplications(drive);
    const isCandidate = (application) => RUNNING.includes(application.status);
    return previewView(matchRows(drive, applications, rows, isCandidate), applications.filter(isCandidate).length);
};

const HTTP_URL = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

/** The round's own details, checked: { fields, venue }. */
const readRound = async (drive, payload) => {
    const name = String(payload.name || "").trim();
    if (!name || name.length > 80) throw invalid('Name the round, e.g. "Aptitude test"');
    if (![ROUND_MODES.ONLINE, ROUND_MODES.OFFLINE].includes(payload.mode)) throw invalid("Choose online or on campus");
    const startAt = new Date(payload.startAt);
    const endAt = new Date(payload.endAt);
    if (!payload.startAt || Number.isNaN(startAt.getTime())) throw invalid("Set the start time");
    if (!payload.endAt || Number.isNaN(endAt.getTime())) throw invalid("Set the end time");
    if (startAt <= new Date()) throw invalid("The round must start in the future");
    if (endAt <= startAt) throw invalid("The round must end after it starts");
    if (endAt - startAt > 3 * DAY) throw invalid("A round can span up to 3 days");
    const instructions = String(payload.instructions || "").trim();
    if (instructions.length > 1000) throw invalid("Instructions can be up to 1000 characters");

    let venue = null;
    let meetingLink = null;
    if (payload.mode === ROUND_MODES.OFFLINE) {
        venue = mongoose.isValidObjectId(payload.venue) ? await Venue.findById(payload.venue) : null;
        if (!venue || venue.status !== VENUE_STATUS.ACTIVE) throw invalid("Choose a venue");
        assertVenueFitsAudience(venue, [drive.departmentCode]);
    } else {
        meetingLink = String(payload.meetingLink || "").trim();
        if (!HTTP_URL.test(meetingLink) || meetingLink.length > 500) throw invalid("Add the meeting link (it must start with https://)");
    }
    return { fields: { name, mode: payload.mode, startAt, endAt, venue: venue?._id || null, meetingLink, instructions }, venue };
};

/** Saves the round while its venue is held, so two bookings can never take the same slot. */
const claimVenue = (venue, { startAt, endAt }, roundId, save) =>
    venue
        ? withVenueLock(venue._id, async () => {
              await assertVenueAvailable({ venueId: venue._id, startAt, endAt, excludeRoundId: roundId });
              return save();
          })
        : save();

/** Publishes the next round for the shortlisted applicants; everyone else still in the running is out. */
const publishRound = async (actor, driveId, payload) => {
    const drive = await loadForRounds(actor, driveId);
    assertCanPublishRound(drive);
    const { fields, venue } = await readRound(drive, payload);
    const ids = [...new Set((payload.applicationIds || []).map(String))];
    if (!ids.length) throw invalid("Shortlist at least one student");
    const candidates = await PlacementApplication.countDocuments({ _id: { $in: ids }, drive: drive._id, status: { $in: RUNNING } });
    if (candidates !== ids.length) throw conflict("Some of these students aren't in the running any more. Upload the shortlist again.");

    const now = new Date();
    const round = {
        _id: new mongoose.Types.ObjectId(),
        ...fields,
        shortlist: ids.map((id) => new mongoose.Types.ObjectId(id)),
        publishedAt: now,
        remindersSent: remindersPassed(fields.startAt, now, ROUND_REMINDERS)
    };
    const saved = await claimVenue(venue, fields, round._id, () =>
        PlacementDrive.findOneAndUpdate(
            { _id: drive._id, status: { $in: [D.APPLICATIONS_CLOSED, D.IN_ROUNDS] }, rounds: { $size: drive.rounds.length }, finalSelectionAt: null },
            { $push: { rounds: round }, $set: { status: D.IN_ROUNDS }, $inc: { revision: 1 } },
            { returnDocument: "after", runValidators: true }
        )
    );
    if (!saved) throw changedMeanwhile();
    await recordAudit({
        action: AUDIT_ACTIONS.PLACEMENT_ROUND_PUBLISHED,
        actor: actor._id,
        targetType: "PlacementDrive",
        targetId: drive._id,
        metadata: { round: fields.name, startAt: fields.startAt, shortlisted: ids.length, venue: fields.venue }
    });
    await lifecycle.applyRound(saved, saved.rounds.id(round._id));
    return staffView(actor, await PlacementDrive.findById(drive._id));
};

const findRound = (drive, roundId) => {
    const round = drive.rounds.id(roundId);
    if (!round) throw new AppError("Round not found", 404, ERROR_CODES.NOT_FOUND);
    return round;
};

/** Changes a round's time, place or name before it starts, and tells the shortlisted students. */
const updateRound = async (actor, driveId, roundId, payload) => {
    const drive = await loadForRounds(actor, driveId);
    const round = findRound(drive, roundId);
    const now = new Date();
    if (drive.status !== D.IN_ROUNDS || round.finishedAt || round.startAt <= now) throw conflict("A round can only change before it starts");
    const { fields, venue } = await readRound(drive, payload);
    const same = Object.entries(fields).every(([key, value]) => String(value instanceof Date ? value.getTime() : (value ?? "")) === String(round[key] instanceof Date ? round[key].getTime() : (round[key] ?? "")));
    if (same) return staffView(actor, drive);

    const set = Object.fromEntries(Object.entries({ ...fields, remindersSent: remindersPassed(fields.startAt, now, ROUND_REMINDERS) }).map(([key, value]) => [`rounds.$.${key}`, value]));
    const saved = await claimVenue(venue, fields, round._id, () =>
        PlacementDrive.findOneAndUpdate(
            { _id: drive._id, status: D.IN_ROUNDS, rounds: { $elemMatch: { _id: round._id, revision: round.revision, finishedAt: null } } },
            { $set: set, $inc: { "rounds.$.revision": 1 } },
            { returnDocument: "after", runValidators: true }
        )
    );
    if (!saved) throw changedMeanwhile();
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_ROUND_RESCHEDULED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, metadata: { round: fields.name, from: round.startAt, to: fields.startAt } });
    const students = await PlacementApplication.find({ _id: { $in: round.shortlist } }).distinct("applicant");
    await mailer.roundChanged(saved, saved.rounds.id(round._id), students);
    return staffView(actor, saved);
};

/** Marks a round finished before its end time (it finishes by itself at the end), which also frees its venue. */
const finishRound = async (actor, driveId, roundId) => {
    const drive = await loadForRounds(actor, driveId);
    const round = findRound(drive, roundId);
    if (drive.status !== D.IN_ROUNDS) throw conflict("This drive has no round in progress");
    if (round.startAt > new Date()) throw conflict("This round hasn't started yet");
    const saved = await PlacementDrive.findOneAndUpdate({ _id: drive._id, rounds: { $elemMatch: { _id: round._id, finishedAt: null } } }, { $set: { "rounds.$.finishedAt": new Date() } }, { returnDocument: "after" });
    if (saved) await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_ROUND_FINISHED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, metadata: { round: round.name } });
    return staffView(actor, saved || (await PlacementDrive.findById(drive._id)));
};

// ---------------------------------------------------------------- Final selection

const SELECTION_COLUMNS = {
    roll: ROLL,
    email: EMAIL,
    role: /^(job|offered|selected)?(role|roles|profile|position|designation|title|jobtitle)(offered)?$/,
    pay: /^(offered|annual|monthly|final)?(ctc|stipend|package|salary|pay|compensation)(offered|inlpa|lpa|inr|rs|perannum|permonth|pa|pm|annual|monthly)*$/
};

const readOffer = (drive, { role, pay }) => {
    const chosenRole = String(role || "").trim() || (drive.offer.roles.length === 1 ? drive.offer.roles[0] : "");
    if (!chosenRole) return { problem: "Role is missing" };
    if (chosenRole.length > 80) return { problem: "Role is too long" };
    // Spelled like one of the drive's roles: use the drive's own spelling.
    const known = drive.offer.roles.find((item) => item.toLowerCase() === chosenRole.toLowerCase());
    const blank = pay === undefined || pay === null || String(pay).trim() === "";
    const amount = blank ? drive.offer.pay : typeof pay === "number" ? Math.round(pay) : parsePay(pay, drive.type);
    if (amount === null || amount < 0 || amount > MAX_PAY || (drive.type === "PLACEMENT" && amount === 0)) return { problem: `Can't read the ${drive.type === "PLACEMENT" ? "CTC" : "stipend"} "${pay}"` };
    return { role: known || chosenRole, pay: amount };
};

const previewSelection = async (actor, driveId, file) => {
    const drive = await loadForRounds(actor, driveId);
    assertCanSelect(drive);
    const { rows } = readTable(file, SELECTION_COLUMNS, { anyOf: ["roll", "email"], maxRows: 2000, what: "The final selection" });
    const applications = await allApplications(drive);
    const matched = matchRows(drive, applications, rows, SELECTABLE).map((row, index) => {
        if (row.status !== "MATCHED") return row;
        const offer = readOffer(drive, rows[index]);
        return offer.problem ? { ...row, status: "INVALID", reason: offer.problem } : { ...row, role: offer.role, pay: offer.pay, payLabel: formatPay(offer.pay, drive.type) };
    });
    return previewView(matched, applications.filter(SELECTABLE).length);
};

/** Sends the offers. The first selection also tells the finalists who weren't chosen. */
const sendSelection = async (actor, driveId, { items, respondBy }) => {
    const drive = await loadForRounds(actor, driveId);
    assertCanSelect(drive);
    const now = new Date();
    const deadline = new Date(respondBy);
    if (!respondBy || Number.isNaN(deadline.getTime()) || deadline <= now) throw invalid("Choose a response deadline in the future");
    if (deadline - now > 60 * DAY) throw invalid("Give students up to 60 days to answer");

    const wanted = new Map((items || []).map((item) => [String(item.applicationId), item]));
    if (!wanted.size) throw invalid("Select at least one student");
    const applications = await PlacementApplication.find({ _id: { $in: [...wanted.keys()] }, drive: drive._id }).lean();
    if (applications.length !== wanted.size || !applications.every(SELECTABLE)) throw conflict("Some of these students can't be offered a place any more. Upload the selection again.");
    const offers = applications.map((application) => {
        const offer = readOffer(drive, wanted.get(String(application._id)));
        if (offer.problem) throw invalid(`${application.snapshot.name}: ${offer.problem}`);
        return { application, offer };
    });

    // From here on there can be no further round.
    const claimed = await PlacementDrive.updateOne(
        { _id: drive._id, status: D.IN_ROUNDS, rounds: { $size: drive.rounds.length } },
        { $set: { finalSelectionAt: drive.finalSelectionAt || now }, $inc: { revision: 1 } }
    );
    if (!claimed.matchedCount) throw changedMeanwhile();

    let sent = 0;
    for (const { application, offer } of offers) {
        const saved = await PlacementApplication.findOneAndUpdate(
            { _id: application._id, status: application.status, closedReason: application.closedReason ?? null },
            { $set: { status: A.OFFERED, closedReason: null, respondedAt: null, offer: { ...offer, respondBy: deadline, offeredAt: now, offeredBy: actor._id } } },
            { returnDocument: "after", runValidators: true }
        );
        if (!saved) continue;
        sent += 1;
        await mailer.offerSent(drive, saved);
    }
    // Another coordinator offered them a place, or closed the drive, a moment earlier.
    if (!sent) throw changedMeanwhile();
    await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_OFFERS_SENT, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, metadata: { offers: sent, respondBy: deadline } });
    await lifecycle.closeFinalists(drive);
    return { ...(await staffView(actor, await PlacementDrive.findById(drive._id))), offersSent: sent, offersSkipped: offers.length - sent };
};

/** Ends the drive. Anyone still waiting is told they weren't selected. */
const completeDrive = async (actor, driveId) => {
    const drive = await loadForRounds(actor, driveId);
    if (drive.status === D.COMPLETED) return staffView(actor, drive);
    if (![D.APPLICATIONS_CLOSED, D.IN_ROUNDS].includes(drive.status)) throw conflict("A drive can be completed after its apply deadline");
    await lifecycle.expireOffers(new Date(), { drive: drive._id });
    if (await PlacementApplication.exists({ drive: drive._id, status: A.OFFERED })) throw conflict("Some offers are still waiting for an answer");
    await lifecycle.closeFinalists(drive);
    const saved = await PlacementDrive.findOneAndUpdate(
        { _id: drive._id, status: { $in: [D.APPLICATIONS_CLOSED, D.IN_ROUNDS] } },
        { $set: { status: D.COMPLETED, completedAt: new Date() }, $inc: { revision: 1 } },
        { returnDocument: "after" }
    );
    if (saved) await recordAudit({ action: AUDIT_ACTIONS.PLACEMENT_DRIVE_COMPLETED, actor: actor._id, targetType: "PlacementDrive", targetId: drive._id, fromState: drive.status, toState: D.COMPLETED });
    return staffView(actor, await PlacementDrive.findById(drive._id));
};

module.exports = { previewShortlist, publishRound, updateRound, finishRound, previewSelection, sendSelection, completeDrive, settleRounds };
