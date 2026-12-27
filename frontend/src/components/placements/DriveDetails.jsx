import { Avatar, Badge, Card } from "../ui";
import { batchLabel, formatDate } from "../../lib/format";
import { criteriaParts, payWord } from "../../lib/placement";
import { DriveDeadline, DriveStatusBadge, Facts, FileLink, TypeBadge } from "./PlacementParts";

/** The company, what it offers and until when — the top of a drive's page. */
export const DriveHead = ({ drive, showStatus = true, actions }) => (
    <Card className="pl-head">
        <div className="pl-head-top">
            <Avatar name={drive.company.name} src={drive.company.logo} size="lg" square />
            <div className="grow">
                <h1>{drive.company.name}</h1>
                <div className="row pl-head-tags">
                    <TypeBadge type={drive.type} />
                    {showStatus && <DriveStatusBadge status={drive.status} />}
                    <DriveDeadline drive={drive} />
                </div>
            </div>
            {actions && <div className="row">{actions}</div>}
        </div>
        <Facts
            items={[
                [drive.offer.roles.length === 1 ? "Role" : "Roles", drive.offer.roles.join(", ")],
                [payWord(drive.type), drive.offer.payLabel],
                ["Location", drive.offer.location],
                ["Sector", drive.company.sector],
                ["Joining", drive.offer.joiningDate && formatDate(drive.offer.joiningDate)],
                ["Bond", drive.offer.bond],
                ["Pre-placement offer", drive.offer.ppoPossible && "Possible"]
            ]}
        />
    </Card>
);

export const DriveAbout = ({ drive }) =>
    drive.description || drive.jd || drive.plannedRounds.length ? (
        <Card title="About this drive">
            <div className="stack">
                {drive.description && <p className="prose">{drive.description}</p>}
                <FileLink file={drive.jd} label="Job description (PDF)" />
                {drive.plannedRounds.length > 0 && (
                    <div className="stack-sm">
                        <span className="subtle small">Planned rounds</span>
                        <ol className="pl-planned">
                            {drive.plannedRounds.map((name) => (
                                <li key={name}>{name}</li>
                            ))}
                        </ol>
                    </div>
                )}
            </div>
        </Card>
    ) : null;

export const DriveCriteria = ({ drive }) => (
    <Card title="Who can apply">
        <div className="stack-sm">
            <ul className="pl-criteria">
                {criteriaParts(drive.criteria).map((part) => (
                    <li key={part}>{part}</li>
                ))}
                <li>
                    {drive.departmentCode} department{drive.criteria.batch ? "" : ", any batch"}
                </li>
            </ul>
            {drive.referralsAllowed && (
                <span>
                    <Badge tone="violet">Referrals accepted</Badge>
                </span>
            )}
        </div>
    </Card>
);

/** "CE · 2026-27 · Batch 2023". */
export const driveScope = (drive) => [drive.departmentCode, drive.academicYear, drive.criteria?.batch && `Batch ${batchLabel(drive.criteria.batch)}`].filter(Boolean).join(" · ");
