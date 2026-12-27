import { useState } from "react";
import { BriefcaseBusiness, CalendarClock, History, Plus } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useDebounce } from "../../hooks/useDebounce";
import { useQueryState } from "../../hooks/useQueryState";
import { AsyncContent, Badge, Button, ButtonLink, Card, EmptyState, Pagination, SearchInput, Select, Tabs } from "../ui";
import { formatDateTime, plural } from "../../lib/format";
import { DriveDeadline, DriveRow, DriveStatusBadge, TypeBadge } from "./PlacementParts";
import { driveScope } from "./DriveDetails";
import { CopyDriveDialog } from "./CopyDriveDialog";

const STATUS_TABS = [
    { value: "", label: "All" },
    { value: "OPEN", label: "Open" },
    { value: "RUNNING", label: "In rounds" },
    { value: "DRAFT", label: "Drafts" },
    { value: "COMPLETED", label: "Completed" }
];
const TYPES = [
    { value: "", label: "Placements and internships" },
    { value: "PLACEMENT", label: "Placements" },
    { value: "INTERNSHIP", label: "Internships" }
];

/** One line about where the drive stands. */
const progress = (drive) => {
    const { counts } = drive;
    if (drive.status === "DRAFT") return drive.reviewRequired.length ? `${plural(drive.reviewRequired.length, "section")} to check` : "Not published yet";
    const parts = [plural(counts.total, "application")];
    if (counts.pendingReferrals) parts.push(`${plural(counts.pendingReferrals, "referral")} to decide`);
    if (drive.roundsPublished) parts.push(plural(drive.roundsPublished, "round"));
    if (counts.OFFERED) parts.push(`${plural(counts.OFFERED, "offer")} waiting`);
    if (counts.ACCEPTED) parts.push(`${counts.ACCEPTED} accepted`);
    return parts.join(" · ");
};

/** Every drive of a department, by how far it is. Read-only for the admin (`department` may be empty: all). */
export const DriveDesk = ({ department, canManage, departments }) => {
    const [filters, setFilters] = useQueryState({ status: "", type: "", search: "", page: "1" });
    const [search, setSearch] = useState(filters.search);
    const [copying, setCopying] = useState(false);
    const term = useDebounce(search.trim(), 300);
    const query = { department, status: filters.status, type: filters.type, search: term, page: term === filters.search ? filters.page : 1 };
    const { data, loading, error, reload } = useApi(() => placementApi.drives(query), [department, filters.status, filters.type, term, query.page]);
    const total = data ? Object.values(data.tabs).reduce((sum, count) => sum + count, 0) : null;
    const filtered = Boolean(filters.type || term || filters.status);

    return (
        <div className="stack">
            <Tabs
                tabs={STATUS_TABS.filter((tab) => canManage || tab.value !== "DRAFT").map((tab) => ({ ...tab, count: data ? (tab.value ? data.tabs[tab.value] : total) : null }))}
                value={filters.status}
                onChange={(status) => setFilters({ status })}
            />
            <div className="pl-toolbar">
                <SearchInput
                    value={search}
                    onChange={(value) => {
                        setSearch(value);
                        setFilters({ search: value.trim() });
                    }}
                    placeholder="Search companies"
                />
                <Select aria-label="Type" value={filters.type} onChange={(event) => setFilters({ type: event.target.value })} options={TYPES} />
                {departments}
                {canManage && (
                    <span className="row pl-toolbar-actions">
                        <Button variant="secondary" onClick={() => setCopying(true)}>
                            <History size={16} /> Reuse a past drive
                        </Button>
                        <ButtonLink to={`/placements/drives/new?department=${department}`}>
                            <Plus size={16} /> New drive
                        </ButtonLink>
                    </span>
                )}
            </div>
            <Card padded={false}>
                <AsyncContent
                    loading={loading && !data}
                    error={error}
                    onRetry={reload}
                    isEmpty={data && !data.items.length}
                    empty={
                        <EmptyState
                            icon={BriefcaseBusiness}
                            title={filtered ? "No drives match" : "No drives yet"}
                            description={filtered ? undefined : canManage ? "Create the first drive, or start from a past one." : "Drives appear here once a coordinator publishes them."}
                        />
                    }
                >
                    <div className="recruit-open-list">
                        {data?.items.map((drive) => (
                            <DriveRow
                                key={drive._id}
                                to={`/placements/drives/${drive._id}`}
                                drive={drive}
                                right={
                                    <span className="pl-row-side">
                                        <DriveStatusBadge status={drive.status} />
                                        {drive.status !== "COMPLETED" && drive.status !== "IN_ROUNDS" && <DriveDeadline drive={drive} />}
                                    </span>
                                }
                            >
                                <span className="subtle small">{[drive.offer.roles.join(", "), drive.offer.payLabel !== "—" && drive.offer.payLabel, driveScope(drive)].filter(Boolean).join(" · ")}</span>
                                <span className="pl-row-tags">
                                    <TypeBadge type={drive.type} />
                                    <span className="small">{progress(drive)}</span>
                                    {drive.counts.pendingReferrals > 0 && canManage && <Badge tone="warning">Needs you</Badge>}
                                </span>
                                {drive.nextRound && (
                                    <span className="recruit-next">
                                        <CalendarClock size={14} /> {drive.nextRound.name} · {formatDateTime(drive.nextRound.startAt)}
                                    </span>
                                )}
                            </DriveRow>
                        ))}
                    </div>
                    <div className="pl-pages">
                        <Pagination meta={data} onPage={(page) => setFilters({ page: String(page) })} />
                    </div>
                </AsyncContent>
            </Card>
            {canManage && <CopyDriveDialog open={copying} onClose={() => setCopying(false)} departmentCode={department} />}
        </div>
    );
};
