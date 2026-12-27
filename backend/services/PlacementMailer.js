const User = require("../models/User");
const Venue = require("../models/Venue");
const logger = require("../utils/Logger");
const { EMAIL_CATEGORIES } = require("../constants/EmailCategories");
const { ACCOUNT_TYPES } = require("../constants/Roles");
const { ELIGIBILITY, NOTIFICATION_TYPES: N, PLACEMENT_TYPES, ROUND_MODES } = require("../constants/Statuses");
const { formatDate, formatSchedule, formatTime } = require("../utils/CampusTime");
const { formatPay } = require("../utils/Pay");
const { emailUsers, notify } = require("./NotificationService");

// Every placement notification and email. New drives and deadline reminders use the optional "Placement and
// internship drives" category; anything about a student's own application is an ACCOUNT email, which always
// arrives. Nothing here may undo the change that triggered it, so failures are logged and swallowed.

const { ACCOUNT, PLACEMENT } = EMAIL_CATEGORIES;
const safely = (label, task) =>
    task().catch((error) => {
        logger.error(`Placement notification failed: ${label}`, { message: error.message });
    });

const clip = (text, max) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));
const tell = (users, { title, message = "", ...rest }) => notify(users, { title: clip(title, 190), message: clip(message, 900), ...rest });

const drivePath = (drive, tab = null) => `/placements/drives/${drive._id}${tab ? `?tab=${tab}` : ""}`;
const at = (date) => `${formatDate(date)}, ${formatTime(date)}`;
const kindWord = (drive) => (drive.type === PLACEMENT_TYPES.INTERNSHIP ? "internship" : "placement");
const rolesOf = (drive) => (drive.offer?.roles || []).join(", ");
const payOf = (drive) => formatPay(drive.offer?.pay, drive.type);
const payLabel = (drive) => (drive.type === PLACEMENT_TYPES.INTERNSHIP ? "Stipend" : "CTC");
const coordinators = (drive) => require("./PlacementAccessService").coordinatorIds(drive.departmentCode);

/** Every active student of the drive's department and batch. */
const audienceOf = (drive) =>
    User.find({ accountType: ACCOUNT_TYPES.STUDENT, isActive: true, isEmailVerified: true, departmentCode: drive.departmentCode, batchCode: drive.criteria?.batch })
        .select("name email departmentCode batchCode")
        .lean();

// ---------------------------------------------------------------- Coordinators and profiles

const coordinatorAssigned = (user, department) =>
    safely("coordinator assigned", async () => {
        const title = `You're now a placement coordinator for ${department.name}`;
        await tell([user._id], { type: N.PLACEMENT_COORDINATOR, title, message: "Set the CTC policy, verify student profiles and create drives.", link: "/placements" });
        await emailUsers([user._id], {
            category: ACCOUNT,
            compose: () => ({
                subject: title,
                heading: title,
                paragraphs: [`The university admin has made you a placement coordinator for ${department.name}.`, "You can set the department's CTC policy, verify students' academic profiles, and run placement and internship drives."],
                action: { label: "Open placements", url: "/placements" }
            })
        });
    });

const coordinatorRemoved = (userId, departmentCode) =>
    safely("coordinator removed", () => tell([userId], { type: N.PLACEMENT_COORDINATOR, title: `You're no longer a placement coordinator for ${departmentCode}`, link: "/dashboard" }));

const profilesVerified = (userIds, semester) =>
    safely("profiles verified", () =>
        tell(userIds, { type: N.PLACEMENT_PROFILE, title: "Your academic profile is verified", message: `It counts for placement and internship drives in ${semester}.`, link: "/placements?tab=profile" })
    );

// ---------------------------------------------------------------- Drives

const STATUS_LINE = {
    [ELIGIBILITY.ELIGIBLE]: () => "Eligible",
    [ELIGIBILITY.REFERRED]: () => "Eligible via referral",
    [ELIGIBILITY.NOT_ELIGIBLE]: (reasons) => `Not eligible — ${reasons.join("; ")}`,
    [ELIGIBILITY.BLOCKED_BY_CTC]: (reasons) => `Blocked by the CTC rule — ${reasons.join("; ")}`
};

/** A published drive: everyone in the department and batch hears about it, each with their own eligibility. */
const driveLaunched = (drive, students, eligibilityOf) =>
    safely("drive launched", async () => {
        const title = `New ${kindWord(drive)} drive: ${drive.company.name}`;
        await tell(
            students.map((student) => student._id),
            { type: N.PLACEMENT_DRIVE, title, message: `${rolesOf(drive)} · ${payOf(drive)}. Apply by ${at(drive.applyDeadline)}.`, link: drivePath(drive) }
        );
        await emailUsers(
            students.map((student) => student._id),
            {
                category: PLACEMENT,
                dedupeKey: (user) => `placement-drive:${drive._id}:${user._id}`,
                compose: (user) => {
                    const eligibility = eligibilityOf.get(String(user._id));
                    return {
                        subject: title,
                        heading: `${drive.company.name} is hiring`,
                        paragraphs: [clip(drive.description || "", 600)].filter(Boolean),
                        details: [
                            ["Roles", rolesOf(drive)],
                            [payLabel(drive), payOf(drive)],
                            ["Location", drive.offer.location],
                            ["Apply by", at(drive.applyDeadline)],
                            ["Your status", eligibility ? STATUS_LINE[eligibility.status](eligibility.reasons) : null]
                        ],
                        action: { label: "See the drive", url: drivePath(drive) },
                        reason: `You're receiving this because the drive is for ${drive.departmentCode} students of your batch.`
                    };
                }
            }
        );
    });

const deadlineChanged = (drive) =>
    safely("deadline changed", async () => {
        const students = await audienceOf(drive);
        await tell(
            students.map((student) => student._id),
            { type: N.PLACEMENT_DRIVE, title: `New deadline: ${drive.company.name}`, message: `You can now apply until ${at(drive.applyDeadline)}.`, link: drivePath(drive) }
        );
    });

const deadlineReminder = (drive, userIds, kind) =>
    safely("deadline reminder", async () => {
        const lead = kind === "2h" ? "2 hours left" : "24 hours left";
        const title = `${lead} to apply: ${drive.company.name}`;
        await tell(userIds, { type: N.PLACEMENT_REMINDER, title, message: `Applications close ${at(drive.applyDeadline)}.`, link: drivePath(drive) });
        await emailUsers(userIds, {
            category: PLACEMENT,
            dedupeKey: (user) => `placement-deadline:${kind}:${drive._id}:${new Date(drive.applyDeadline).getTime()}:${user._id}`,
            compose: () => ({
                subject: title,
                heading: title,
                paragraphs: [`You're eligible for ${drive.company.name} but haven't applied yet.`],
                details: [
                    ["Roles", rolesOf(drive)],
                    [payLabel(drive), payOf(drive)],
                    ["Apply by", at(drive.applyDeadline)]
                ],
                action: { label: "Apply now", url: drivePath(drive) }
            })
        });
    });

const applicationsClosed = (drive, count) =>
    safely("applications closed", async () =>
        tell(await coordinators(drive), {
            type: N.PLACEMENT_DRIVE,
            title: `Applications closed: ${drive.company.name}`,
            message: `${count} application${count === 1 ? "" : "s"} locked. Export them for the company.`,
            link: drivePath(drive, "applications")
        })
    );

// ---------------------------------------------------------------- Referrals

const referralRequested = (drive, student) =>
    safely("referral requested", async () =>
        tell(await coordinators(drive), { type: N.PLACEMENT_REFERRAL, title: `Referral request: ${drive.company.name}`, message: `${student.name} asked to be referred.`, link: drivePath(drive, "referrals") })
    );

const referralDecided = (drive, studentId, approved, { direct = false } = {}) =>
    safely("referral decided", async () => {
        const title = approved ? (direct ? `You've been referred: ${drive.company.name}` : `Referral approved: ${drive.company.name}`) : `Referral declined: ${drive.company.name}`;
        const message = approved ? `You can apply until ${at(drive.applyDeadline)}.` : "The placement coordinator declined your request for this drive.";
        await tell([studentId], { type: N.PLACEMENT_REFERRAL, title, message, link: drivePath(drive) });
        await emailUsers([studentId], {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-referral:${approved ? "yes" : "no"}:${drive._id}:${user._id}`,
            compose: () => ({ subject: title, heading: title, paragraphs: [message], action: { label: approved ? "Apply now" : "See the drive", url: drivePath(drive) } })
        });
    });

const referralsClosed = (drive, userIds) =>
    safely("referrals closed", () => tell(userIds, { type: N.PLACEMENT_REFERRAL, title: `Referral request closed: ${drive.company.name}`, message: "Referrals for this drive are closed.", link: drivePath(drive) }));

// ---------------------------------------------------------------- Applications

const applicationReceived = (drive, user, resumeLabel) =>
    safely("application received", () =>
        emailUsers([user._id], {
            category: ACCOUNT,
            compose: () => ({
                subject: `Application received: ${drive.company.name}`,
                heading: `You've applied to ${drive.company.name}`,
                paragraphs: ["You can swap your resume or withdraw until the deadline. After that your application is locked and sent to the company."],
                details: [
                    ["Roles", rolesOf(drive)],
                    ["Resume", resumeLabel],
                    ["Deadline", at(drive.applyDeadline)]
                ],
                action: { label: "View your application", url: drivePath(drive) }
            })
        })
    );

const applicationFlagged = (drive, userId, flag) =>
    safely("application flagged", async () => {
        const title = `Fix your application: ${drive.company.name}`;
        await tell([userId], { type: N.PLACEMENT_APPLICATION, title, message: `${flag.note} — fix by ${at(flag.fixBy)}.`, link: drivePath(drive) });
        await emailUsers([userId], {
            category: ACCOUNT,
            compose: () => ({
                subject: title,
                heading: "Your application needs a correction",
                paragraphs: [`The placement coordinator looked at your application to ${drive.company.name} and asked you to correct something.`],
                details: [
                    ["What to fix", flag.note],
                    ["Fix by", at(flag.fixBy)]
                ],
                action: { label: "Update your application", url: drivePath(drive) }
            })
        });
    });

const flagResolved = (drive, student, flaggedBy) =>
    safely("flag resolved", () =>
        tell([flaggedBy], { type: N.PLACEMENT_APPLICATION, title: `Application updated: ${drive.company.name}`, message: `${student.name} updated the application you flagged.`, link: drivePath(drive, "applications") })
    );

// ---------------------------------------------------------------- Rounds

const whereOf = (round, venue) => (round.mode === ROUND_MODES.ONLINE ? "Online" : venue ? [venue.name, venue.location].filter(Boolean).join(", ") : null);
const venueOf = (round) => (round.venue ? Venue.findById(round.venue).select("name location").lean() : null);

const roundEmail = (drive, round, venue, { subject, heading, paragraphs }) => ({
    subject,
    heading,
    paragraphs: [...paragraphs, round.instructions].filter(Boolean),
    details: [
        ["Round", round.name],
        ["When", formatSchedule(round.startAt, round.endAt)],
        ["Where", whereOf(round, venue)],
        ["Meeting link", round.mode === ROUND_MODES.ONLINE ? round.meetingLink : null]
    ],
    action: round.mode === ROUND_MODES.ONLINE && round.meetingLink ? { label: "Join the meeting", url: round.meetingLink } : { label: "View details", url: drivePath(drive) }
});

const roundPublished = (drive, round, shortlisted, others) =>
    safely("round published", async () => {
        const venue = await venueOf(round);
        const title = `Shortlisted for ${round.name}: ${drive.company.name}`;
        await tell(shortlisted, { type: N.PLACEMENT_ROUND, title, message: `${formatSchedule(round.startAt, round.endAt)} · ${whereOf(round, venue)}`, link: drivePath(drive) });
        await emailUsers(shortlisted, {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-round:${round._id}:${user._id}`,
            compose: () => roundEmail(drive, round, venue, { subject: title, heading: `You're shortlisted for ${round.name}`, paragraphs: [`${drive.company.name} has shortlisted you for the next round.`] })
        });
        const sorry = `Result: ${drive.company.name}`;
        await tell(others, { type: N.PLACEMENT_ROUND, title: sorry, message: `You weren't shortlisted for ${round.name}.`, link: drivePath(drive) });
        await emailUsers(others, {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-round-out:${round._id}:${user._id}`,
            compose: () => ({
                subject: `${sorry} — ${round.name}`,
                heading: `Your application to ${drive.company.name}`,
                paragraphs: [`Thank you for applying. You weren't shortlisted for ${round.name}.`, "Other drives are open on your placement board."],
                action: { label: "Open the placement board", url: "/placements" }
            })
        });
    });

const roundChanged = (drive, round, userIds) =>
    safely("round changed", async () => {
        const venue = await venueOf(round);
        const title = `${round.name} has changed: ${drive.company.name}`;
        await tell(userIds, { type: N.PLACEMENT_ROUND, title, message: `${formatSchedule(round.startAt, round.endAt)} · ${whereOf(round, venue)}`, link: drivePath(drive) });
        await emailUsers(userIds, {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-round-change:${round._id}:${round.revision}:${user._id}`,
            compose: () => roundEmail(drive, round, venue, { subject: title, heading: `${round.name}: new details`, paragraphs: ["The time or place of your round has changed. Here are the new details."] })
        });
    });

const roundReminder = (drive, round, userIds, kind) =>
    safely("round reminder", async () => {
        const venue = await venueOf(round);
        const title = `${kind === "1h" ? "In 1 hour" : "Tomorrow"}: ${round.name} — ${drive.company.name}`;
        await tell(userIds, { type: N.PLACEMENT_REMINDER, title, message: `${formatSchedule(round.startAt, round.endAt)} · ${whereOf(round, venue)}`, link: drivePath(drive) });
        await emailUsers(userIds, {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-round-reminder:${kind}:${round._id}:${round.revision}:${user._id}`,
            compose: () => roundEmail(drive, round, venue, { subject: title, heading: title, paragraphs: [`A reminder about your round with ${drive.company.name}.`] })
        });
    });

// ---------------------------------------------------------------- Offers

const offerSent = (drive, application) =>
    safely("offer sent", async () => {
        const { offer, applicant } = application;
        const title = `You have an offer from ${drive.company.name}`;
        await tell([applicant], { type: N.PLACEMENT_OFFER, title, message: `${offer.role} · ${formatPay(offer.pay, drive.type)}. Answer by ${at(offer.respondBy)}.`, link: drivePath(drive) });
        await emailUsers([applicant], {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-offer:${application._id}:${new Date(offer.offeredAt).getTime()}:${user._id}`,
            compose: () => ({
                subject: title,
                heading: `Congratulations! ${drive.company.name} has selected you`,
                paragraphs: ["Accept or decline the offer before the deadline. An offer that isn't answered in time counts as declined."],
                details: [
                    ["Role", offer.role],
                    [payLabel(drive), formatPay(offer.pay, drive.type)],
                    ["Location", drive.offer.location],
                    ["Answer by", at(offer.respondBy)]
                ],
                action: { label: "Answer the offer", url: drivePath(drive) }
            })
        });
    });

const notSelected = (drive, userIds) =>
    safely("not selected", async () => {
        const title = `Final result: ${drive.company.name}`;
        await tell(userIds, { type: N.PLACEMENT_APPLICATION, title, message: "You weren't selected this time.", link: drivePath(drive) });
        await emailUsers(userIds, {
            category: ACCOUNT,
            dedupeKey: (user) => `placement-not-selected:${drive._id}:${user._id}`,
            compose: () => ({
                subject: title,
                heading: `Your application to ${drive.company.name}`,
                paragraphs: ["Thank you for taking part. You weren't selected this time.", "Other drives are open on your placement board."],
                action: { label: "Open the placement board", url: "/placements" }
            })
        });
    });

const offerAnswered = (drive, student, accepted) =>
    safely("offer answered", async () =>
        tell(await coordinators(drive), {
            type: N.PLACEMENT_OFFER,
            title: `Offer ${accepted ? "accepted" : "declined"}: ${drive.company.name}`,
            message: `${student.name} ${accepted ? "accepted" : "declined"} the offer.`,
            link: drivePath(drive, "selection")
        })
    );

const offerExpired = (drive, student) =>
    safely("offer expired", async () => {
        const title = `Offer expired: ${drive.company.name}`;
        const message = "It wasn't answered in time, so it counts as declined. Talk to your placement coordinator if this is a mistake.";
        await tell([student._id], { type: N.PLACEMENT_OFFER, title, message, link: drivePath(drive) });
        await emailUsers([student._id], { category: ACCOUNT, compose: () => ({ subject: title, heading: title, paragraphs: [message], action: { label: "View the drive", url: drivePath(drive) } }) });
        await tell(await coordinators(drive), { type: N.PLACEMENT_OFFER, title, message: `${student.name} didn't answer in time.`, link: drivePath(drive, "selection") });
    });

module.exports = {
    audienceOf,
    coordinatorAssigned,
    coordinatorRemoved,
    profilesVerified,
    driveLaunched,
    deadlineChanged,
    deadlineReminder,
    applicationsClosed,
    referralRequested,
    referralDecided,
    referralsClosed,
    applicationReceived,
    applicationFlagged,
    flagResolved,
    roundPublished,
    roundChanged,
    roundReminder,
    offerSent,
    notSelected,
    offerAnswered,
    offerExpired
};
