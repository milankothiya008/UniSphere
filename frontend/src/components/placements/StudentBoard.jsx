import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, BriefcaseBusiness, CalendarClock, Check, ChevronRight, FileText, Gift, GraduationCap, MapPin, Trophy, Video } from "lucide-react";
import { AsyncContent, Badge, Card, EmptyState, Segmented } from "../ui";
import { dateParts, formatDate, formatDateTime, formatTimeRange, plural } from "../../lib/format";
import { typeLabel } from "../../lib/placement";
import { ApplicationStatusBadge, DriveDeadline, DriveRow, EligibilityBadge, ProfileStatusBadge, TypeBadge } from "./PlacementParts";

// The student's placement board: offers to answer, open drives with their own status, and what's coming up.

const TYPES = [
    { value: "", label: "All" },
    { value: "PLACEMENT", label: "Placements" },
    { value: "INTERNSHIP", label: "Internships" }
];

const drivePath = (id) => `/placements/drives/${id}`;

const Offers = ({ offers }) =>
    offers.length ? (
        <Card title={<h2 className="row"><Gift size={18} /> {offers.length === 1 ? "You have an offer" : `You have ${offers.length} offers`}</h2>} padded={false} className="pl-offers">
            <div className="recruit-open-list">
                {offers.map((application) => (
                    <DriveRow key={application._id} to={drivePath(application.drive._id)} drive={application.drive}>
                        <span className="subtle small">
                            {application.offer.role} · {application.offer.payLabel}
                        </span>
                        <span className="recruit-next is-good">
                            <Gift size={14} /> Answer by {formatDateTime(application.offer.respondBy)}
                        </span>
                    </DriveRow>
                ))}
            </div>
        </Card>
    ) : null;

/** What the student needs before they can apply; gone once both are done. */
const GetReady = ({ profile, resumes }) => {
    if (profile?.status === "VERIFIED" && resumes > 0) return null;
    const profileHint = !profile
        ? "Add your CGPA, backlogs and board marks"
        : profile.status === "PENDING"
          ? "Your placement coordinator will verify it"
          : profile.status === "EXPIRED"
            ? "Your coordinator verifies it again each semester"
            : `For ${profile.verifiedFor}`;
    return (
        <Card title="Before you apply" padded={false}>
            <div className="list-rows">
                <Link to="/placements?tab=profile" className="list-row">
                    <span className={`pl-tick ${profile?.status === "VERIFIED" ? "is-done" : ""}`}>{profile?.status === "VERIFIED" ? <Check size={15} strokeWidth={3} /> : <GraduationCap size={15} />}</span>
                    <span className="grow">
                        <span className="title">Academic profile</span>
                        <span className="subtle small pl-block">{profileHint}</span>
                    </span>
                    {profile ? <ProfileStatusBadge status={profile.status} /> : <Badge tone="danger">Not added</Badge>}
                </Link>
                <Link to="/placements?tab=profile" className="list-row">
                    <span className={`pl-tick ${resumes ? "is-done" : ""}`}>{resumes ? <Check size={15} strokeWidth={3} /> : <FileText size={15} />}</span>
                    <span className="grow">
                        <span className="title">Resume</span>
                        <span className="subtle small pl-block">{resumes ? `${plural(resumes, "resume")} in your library` : "Upload at least one PDF"}</span>
                    </span>
                    {!resumes && <Badge tone="danger">Not added</Badge>}
                </Link>
            </div>
        </Card>
    );
};

const myStatus = (drive) => {
    if (drive.application?.flag && !drive.application.flag.resolvedAt) return <Badge tone="danger">Needs a correction</Badge>;
    if (drive.application) return <ApplicationStatusBadge status={drive.application.status} />;
    if (drive.referral === "PENDING") return <Badge tone="warning">Referral requested</Badge>;
    return <EligibilityBadge status={drive.eligibility.status} />;
};

const OpenDrives = ({ drives, hasCoordinator }) => {
    const [type, setType] = useState("");
    const shown = drives.filter((drive) => !type || drive.type === type);
    return (
        <Card
            title={<h2 className="row"><BriefcaseBusiness size={18} /> Open drives</h2>}
            actions={drives.length > 0 && <Segmented label="Type of drive" options={TYPES} value={type} onChange={setType} />}
            padded={false}
        >
            {shown.length ? (
                <div className="recruit-open-list">
                    {shown.map((drive) => (
                        <DriveRow
                            key={drive._id}
                            to={drivePath(drive._id)}
                            drive={drive}
                            right={
                                <span className="pl-row-side">
                                    {myStatus(drive)}
                                    <DriveDeadline drive={drive} />
                                </span>
                            }
                        >
                            <span className="subtle small">
                                {[drive.offer.roles.join(", "), drive.offer.payLabel, drive.offer.location].filter(Boolean).join(" · ")}
                            </span>
                            <span className="pl-row-tags">
                                <TypeBadge type={drive.type} />
                                {drive.offer.ppoPossible && <Badge tone="success">PPO possible</Badge>}
                                {!drive.application && !["ELIGIBLE", "REFERRED"].includes(drive.eligibility.status) && drive.eligibility.reasons[0] && (
                                    <span className="subtle small pl-inline">
                                        <AlertTriangle size={12} /> {drive.eligibility.reasons[0]}
                                        {drive.eligibility.reasons.length > 1 && ` (+${drive.eligibility.reasons.length - 1} more)`}
                                    </span>
                                )}
                            </span>
                        </DriveRow>
                    ))}
                </div>
            ) : (
                <EmptyState
                    icon={BriefcaseBusiness}
                    title={drives.length ? `No open ${type === "INTERNSHIP" ? "internship" : "placement"} drives` : "No open drives"}
                    description={hasCoordinator ? "You'll get a notification and an email when a new one is published." : "Your department doesn't have a placement coordinator yet."}
                />
            )}
        </Card>
    );
};

const Upcoming = ({ rounds }) =>
    rounds.length ? (
        <Card title={<h2 className="row"><CalendarClock size={18} /> Your upcoming rounds</h2>}>
            <ul className="pl-rounds">
                {rounds.map((round) => {
                    const { month, day } = dateParts(round.startAt);
                    return (
                        <li key={round._id}>
                            <Link to={drivePath(round.drive._id)} className="recruit-interview">
                                <span className="recruit-interview-date">
                                    <span>{month}</span>
                                    <strong>{day}</strong>
                                </span>
                                <span className="pl-round-text">
                                    <strong>
                                        {round.name} · {round.drive.company.name}
                                    </strong>
                                    <span className="small subtle">{round.started ? "Happening now" : formatTimeRange(round.startAt, round.endAt)}</span>
                                    <span className="small subtle pl-inline">
                                        {round.mode === "OFFLINE" ? <MapPin size={13} /> : <Video size={13} />}
                                        {round.mode === "OFFLINE" ? [round.venue?.name, round.venue?.location].filter(Boolean).join(", ") : "Online"}
                                    </span>
                                </span>
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </Card>
    ) : null;

const MINE = {
    SHORTLISTED: ["You're shortlisted", "success"],
    NOT_SHORTLISTED: ["Not shortlisted", "neutral"],
    OFFERED: ["You got an offer", "success"],
    NOT_SELECTED: ["Not selected", "neutral"]
};

const Results = ({ results }) =>
    results.length ? (
        <Card title={<h2 className="row"><Trophy size={18} /> Latest results</h2>} padded={false}>
            <div className="list-rows">
                {results.map((result) => (
                    <Link key={result.key} to={drivePath(result.drive._id)} className="list-row">
                        <span className="grow">
                            <span className="title">
                                {result.drive.company.name} · {result.name}
                            </span>
                            <span className="subtle small pl-block">
                                {result.kind === "ROUND" ? `${result.count} shortlisted · ` : ""}
                                {formatDate(result.at)}
                            </span>
                        </span>
                        {result.mine && <Badge tone={MINE[result.mine][1]}>{MINE[result.mine][0]}</Badge>}
                    </Link>
                ))}
            </div>
        </Card>
    ) : null;

const Records = ({ records }) =>
    records.length ? (
        <Card title={<h2 className="row"><Check size={18} /> Offers you accepted</h2>} padded={false}>
            <div className="list-rows">
                {records.map((record) => (
                    <div key={record._id} className="list-row">
                        <span className="grow">
                            <span className="title">
                                {record.role}, {record.company}
                            </span>
                            <span className="subtle small pl-block">{[record.payLabel, record.location, record.academicYear].filter(Boolean).join(" · ")}</span>
                        </span>
                        <Badge tone={record.type === "INTERNSHIP" ? "info" : "gold"}>{typeLabel(record.type)}</Badge>
                    </div>
                ))}
            </div>
        </Card>
    ) : null;

export const StudentBoard = ({ board: { data, loading, error, reload } }) => (
    <AsyncContent loading={loading && !data} error={error} onRetry={reload}>
        {data && (
            <div className="stack-lg">
                <Offers offers={data.offers} />
                <div className="detail-layout">
                    <OpenDrives drives={data.open} hasCoordinator={data.hasCoordinator} />
                    <div className="stack">
                        <GetReady profile={data.profile} resumes={data.resumes} />
                        <Upcoming rounds={data.upcoming} />
                        <Results results={data.results} />
                        <Records records={data.records} />
                    </div>
                </div>
            </div>
        )}
    </AsyncContent>
);

/** One of the student's applications, with how far it got. */
export const PlacementApplicationRow = ({ application }) => {
    const { drive, offer, lastRound } = application;
    const flagged = application.flag && !application.flag.resolvedAt;
    return (
        <DriveRow to={drivePath(drive._id)} drive={drive} right={flagged ? <Badge tone="danger">Needs a correction</Badge> : <ApplicationStatusBadge status={application.status} />}>
            <span className="subtle small">
                {[typeLabel(drive.type), drive.roles.join(", "), drive.payLabel, application.resume.label && `Resume: ${application.resume.label}`].filter(Boolean).join(" · ")}
            </span>
            {application.status === "OFFERED" && (
                <span className="recruit-next is-good">
                    <Gift size={14} /> {offer.role}, {offer.payLabel} — answer by {formatDateTime(offer.respondBy)}
                </span>
            )}
            {application.status === "ACCEPTED" && (
                <span className="recruit-next is-good">
                    <Check size={14} /> {offer.role}, {offer.payLabel}
                </span>
            )}
            {application.status === "SHORTLISTED" && lastRound && (
                <span className="recruit-next">
                    <CalendarClock size={14} /> {lastRound.finished ? `${lastRound.name} is over — waiting for the result` : `${lastRound.name} · ${formatDateTime(lastRound.startAt)}`}
                </span>
            )}
        </DriveRow>
    );
};

export const PlacementApplications = ({ applications: { data, loading, error, reload }, limit, title = "Your applications" }) => (
    <Card
        title={title}
        padded={false}
        actions={
            limit && data?.length > limit ? (
                <Link to="/placements?tab=applications" className="small link-arrow">
                    View all <ChevronRight size={14} />
                </Link>
            ) : null
        }
    >
        <AsyncContent
            loading={loading && !data}
            error={error}
            onRetry={reload}
            isEmpty={!data?.length}
            empty={<EmptyState icon={BriefcaseBusiness} title="No applications yet" description="Drives you apply to appear here with their rounds and results." />}
        >
            <div className="recruit-open-list">
                {(limit ? data?.slice(0, limit) : data)?.map((application) => (
                    <PlacementApplicationRow key={application._id} application={application} />
                ))}
            </div>
        </AsyncContent>
    </Card>
);
