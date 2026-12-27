const Event = require("../models/Event");
const PlacementDrive = require("../models/PlacementDrive");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { EVENT_STATUS, PLACEMENT_DRIVE_STATUS } = require("../constants/Statuses");
const { CLUB_PERMISSIONS } = require("../constants/Permissions");
const { env } = require("../config/env");
const { toDateKey, dateKeyToDate } = require("../utils/UniversityRules");
const { offsetMinutes } = require("../utils/CampusTime");
const { isAdmin, isFaculty } = require("./AuthorizationService");
const { clubIdsWithAnyPermission } = require("./MembershipService");
const { pausedClubIds } = require("./ClubStatusService");
const { audienceOf } = require("./VenueService");

const DAY = 86400000;
const offsetMs = () => offsetMinutes() * 60000;
const MAX_DAYS = 31;

// What takes up a slot: live and approved events, plus ones waiting for the mentor (shown as tentative).
// Drafts, returned, rejected and cancelled events don't hold time.
const CONFIRMED = [EVENT_STATUS.PUBLISHED, EVENT_STATUS.APPROVED, EVENT_STATUS.COMPLETED];
const TENTATIVE = [EVENT_STATUS.PENDING_APPROVAL];

// Clubs whose events the user plans (officers with event authority), or [] for others.
const plannerClubIds = (actor) => clubIdsWithAnyPermission(actor._id, [CLUB_PERMISSIONS.MANAGE_EVENTS, CLUB_PERMISSIONS.PUBLISH_EVENTS]);

/** The admin, faculty and club officers who plan events can see the whole campus schedule. */
const assertCanPlan = async (actor) => {
    if (isAdmin(actor) || isFaculty(actor)) return [];
    const clubs = await plannerClubIds(actor);
    if (!clubs.length) {
        throw new AppError("The event planner is for club officers, mentors and the admin", 403, ERROR_CODES.FORBIDDEN);
    }
    return clubs;
};

/** Published placement and internship rounds in the window, shown next to the events. */
const placementRounds = async (from, to) => {
    const drives = await PlacementDrive.find({
        status: { $in: [PLACEMENT_DRIVE_STATUS.IN_ROUNDS, PLACEMENT_DRIVE_STATUS.COMPLETED] },
        rounds: { $elemMatch: { startAt: { $lt: to }, endAt: { $gt: from } } }
    })
        .select("type departmentCode company criteria.batch rounds")
        .populate("rounds.venue", "name location")
        .lean();
    return drives.flatMap((drive) =>
        drive.rounds
            .filter((round) => round.startAt < to && round.endAt > from)
            .map((round) => ({
                _id: round._id,
                kind: "PLACEMENT",
                title: `${drive.company.name}: ${round.name}`,
                category: drive.type,
                status: "PLACEMENT",
                tentative: false,
                startAt: round.startAt,
                endAt: round.endAt,
                club: { _id: drive._id, name: `${drive.departmentCode} placements`, logo: drive.company.logo },
                venue: round.venue ? { _id: round.venue._id, name: round.venue.name, location: round.venue.location } : null,
                audience: [drive.departmentCode],
                batches: drive.criteria.batch ? [drive.criteria.batch] : [],
                registeredCount: round.shortlist.length,
                maxParticipants: null,
                mine: false
            }))
    );
};

/**
 * Every event holding time between `from` (a university-calendar date, default today) and the following
 * `days` days, so clubs can see what's already on before they pick a slot. Times are UTC; the page
 * lays them out in the university's timezone (`timezoneOffset`).
 */
const getSchedule = async (actor, query = {}) => {
    const myClubs = await assertCanPlan(actor);
    const fromKey = query.from ? toDateKey(query.from) : toDateKey(new Date(Date.now() + offsetMs()));
    const days = Math.min(Math.max(Number.parseInt(query.days, 10) || 7, 1), MAX_DAYS);
    const from = new Date(dateKeyToDate(fromKey).getTime() - offsetMs());
    const to = new Date(from.getTime() + days * DAY);

    const paused = await pausedClubIds();
    const filter = {
        status: { $in: [...CONFIRMED, ...TENTATIVE] },
        startAt: { $lt: to },
        endAt: { $gt: from }
    };
    if (paused.length) filter.club = { $nin: paused };

    const events = await Event.find(filter)
        .select("title category status startAt endAt club venue eligibility registeredCount maxParticipants revision.status")
        .populate("club", "name logo allDepartments departmentCodes")
        .populate("venue", "name location")
        .sort({ startAt: 1 })
        .lean();

    const mine = new Set(myClubs.map(String));
    const rounds = await placementRounds(from, to);
    return {
        from: from.toISOString(),
        to: to.toISOString(),
        fromDate: fromKey,
        days,
        timezoneOffset: env.timezoneOffset,
        items: events
            .filter((event) => event.club)
            .map((event) => ({
                _id: event._id,
                title: event.title,
                category: event.category,
                status: event.status,
                tentative: TENTATIVE.includes(event.status),
                startAt: event.startAt,
                endAt: event.endAt,
                club: { _id: event.club._id, name: event.club.name, logo: event.club.logo },
                venue: event.venue ? { _id: event.venue._id, name: event.venue.name, location: event.venue.location } : null,
                audience: audienceOf(event.club, event.eligibility?.departments),
                batches: event.eligibility?.batches || [],
                registeredCount: event.registeredCount || 0,
                maxParticipants: event.maxParticipants ?? null,
                mine: mine.has(String(event.club._id))
            }))
            .concat(rounds)
            .sort((a, b) => a.startAt - b.startAt)
    };
};

module.exports = { getSchedule, assertCanPlan };
