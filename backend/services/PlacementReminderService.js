const PlacementApplication = require("../models/PlacementApplication");
const PlacementDrive = require("../models/PlacementDrive");
const PlacementReferral = require("../models/PlacementReferral");
const User = require("../models/User");
const { env } = require("../config/env");
const logger = require("../utils/Logger");
const { PLACEMENT_APPLICATION_STATUS: A, PLACEMENT_DRIVE_STATUS: D, REFERRAL_STATUS } = require("../constants/Statuses");
const { closeDue, DEADLINE_REMINDERS, ROUND_REMINDERS } = require("./PlacementDriveService");
const { canApply, evaluateStudents } = require("./PlacementEligibilityService");
const lifecycle = require("./PlacementLifecycleService");
const mailer = require("./PlacementMailer");

// Everything about drives that happens by the clock, once a minute: closing them at the deadline, reminders, and
// offers that run out. Each reminder is claimed on the drive before it is sent, so restarts or several servers
// never send it twice.

const SWEEP_EVERY_MS = 60 * 1000;

// The nearest reminder first: if the server was down for a day, only "2 hours left" goes out, not both.
const nearestFirst = (points) => Object.entries(points).sort((a, b) => a[1] - b[1]);
const kindsFrom = (points, kind) => Object.keys(points).filter((other) => points[other] >= points[kind]);

/** 24 hours and 2 hours before the deadline: students who can apply but haven't. */
const sweepDeadlineReminders = async (now = new Date()) => {
    let sent = 0;
    for (const [kind, before] of nearestFirst(DEADLINE_REMINDERS)) {
        const drives = await PlacementDrive.find({ status: D.PUBLISHED, applyDeadline: { $gt: now, $lte: new Date(now.getTime() + before) }, remindersSent: { $ne: kind } });
        for (const drive of drives) {
            const claimed = await PlacementDrive.updateOne(
                { _id: drive._id, status: D.PUBLISHED, applyDeadline: drive.applyDeadline, remindersSent: { $ne: kind } },
                { $addToSet: { remindersSent: { $each: kindsFrom(DEADLINE_REMINDERS, kind) } } }
            );
            if (!claimed.modifiedCount) continue;
            const [batch, referred, applied] = await Promise.all([
                mailer.audienceOf(drive),
                PlacementReferral.find({ drive: drive._id, status: REFERRAL_STATUS.APPROVED }).distinct("student"),
                PlacementApplication.find({ drive: drive._id, status: { $ne: A.WITHDRAWN } }).distinct("applicant")
            ]);
            const known = new Set(batch.map((student) => String(student._id)));
            const others = await User.find({ _id: { $in: referred.filter((id) => !known.has(String(id))) }, isActive: true }).select("name email departmentCode batchCode").lean();
            const done = new Set(applied.map(String));
            const waiting = [...batch, ...others].filter((student) => !done.has(String(student._id)));
            const eligibility = await evaluateStudents(drive, waiting);
            const recipients = waiting.filter((student) => canApply(eligibility.get(String(student._id)))).map((student) => student._id);
            if (recipients.length) await mailer.deadlineReminder(drive, recipients, kind);
            sent += recipients.length;
        }
    }
    return sent;
};

/** A day and an hour before each round: the students shortlisted for it. */
const sweepRoundReminders = async (now = new Date()) => {
    let sent = 0;
    for (const [kind, before] of nearestFirst(ROUND_REMINDERS)) {
        const due = { startAt: { $gt: now, $lte: new Date(now.getTime() + before) }, finishedAt: null, applied: true, remindersSent: { $ne: kind } };
        const drives = await PlacementDrive.find({ status: D.IN_ROUNDS, rounds: { $elemMatch: due } });
        for (const drive of drives) {
            for (const round of drive.rounds.filter((item) => item.startAt > now && item.startAt <= due.startAt.$lte && !item.finishedAt && item.applied && !item.remindersSent.includes(kind))) {
                const claimed = await PlacementDrive.updateOne(
                    { _id: drive._id, rounds: { $elemMatch: { _id: round._id, revision: round.revision, remindersSent: { $ne: kind } } } },
                    { $addToSet: { "rounds.$.remindersSent": { $each: kindsFrom(ROUND_REMINDERS, kind) } } }
                );
                if (!claimed.modifiedCount) continue;
                const students = await PlacementApplication.find({ _id: { $in: round.shortlist }, status: A.SHORTLISTED }).distinct("applicant");
                if (students.length) await mailer.roundReminder(drive, round, students, kind);
                sent += students.length;
            }
        }
    }
    return sent;
};

/** Finishes steps a stopped server left half done. */
const heal = async () => {
    for (const drive of await PlacementDrive.find({ status: { $in: [D.APPLICATIONS_CLOSED, D.IN_ROUNDS] }, $or: [{ applicationsLocked: false }, { "rounds.applied": false }] })) {
        const current = await lifecycle.closeIfDue(drive);
        await require("./PlacementRoundService").settleRounds(current);
    }
    for (const application of await PlacementApplication.find({ status: A.ACCEPTED, recordedAt: null })) await lifecycle.ensureRecord(application);
};

const sweepPlacements = async ({ now = new Date() } = {}) => {
    await closeDue({}, now);
    await heal();
    const offers = await lifecycle.expireOffers(now);
    const deadlines = await sweepDeadlineReminders(now);
    const rounds = await sweepRoundReminders(now);
    return { offers, deadlines, rounds };
};

let timer = null;
let running = false;

const startPlacementSweeper = () => {
    if (timer || env.isTest) return;
    const run = async () => {
        if (running) return;
        running = true;
        try {
            const done = await sweepPlacements();
            if (Object.values(done).some(Boolean)) logger.info("Placement sweep", done);
        } catch (error) {
            logger.error("Placement sweep failed", { message: error.message });
        } finally {
            running = false;
        }
    };
    run();
    timer = setInterval(run, SWEEP_EVERY_MS);
    timer.unref();
};

module.exports = { sweepPlacements, sweepDeadlineReminders, sweepRoundReminders, heal, startPlacementSweeper };
