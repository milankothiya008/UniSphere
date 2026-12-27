import { useEffect, useState } from "react";
import { AlertTriangle, Archive, Download, ExternalLink, FileSpreadsheet, FileText, Flag, Inbox } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction, useApi } from "../../hooks/useApi";
import { useDebounce } from "../../hooks/useDebounce";
import { useToast } from "../../context/ToastContext";
import { ActionMenu, Alert, ApiErrorAlert, AsyncContent, Avatar, Badge, Button, Card, EmptyState, Input, Modal, Pagination, SearchInput, Select, Textarea } from "../ui";
import { PLACEMENT_APPLICATION_STATUSES } from "../../lib/constants";
import { batchLabel, formatDateTime, fromDateTimeInput, plural, toDateTimeInput } from "../../lib/format";
import { ApplicationStatusBadge, FileLink, ReferredTag } from "./PlacementParts";

const STATUSES = [{ value: "", label: "Every status" }, ...["APPLIED", "SHORTLISTED", "NOT_SHORTLISTED", "OFFERED", "ACCEPTED", "DECLINED"].map((value) => ({ value, label: PLACEMENT_APPLICATION_STATUSES[value][0] }))];
const SOURCES = [
    { value: "", label: "Everyone" },
    { value: "REFERRAL", label: "Via referral" },
    { value: "FLAGGED", label: "Waiting for a correction" }
];

const isFlagged = (application) => Boolean(application.flag && !application.flag.resolvedAt && !application.lockedAt);

/** CSV, Excel and the zip of resumes — once the deadline has locked every application. */
const ExportMenu = ({ drive }) => {
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const locked = ["APPLICATIONS_CLOSED", "IN_ROUNDS", "COMPLETED"].includes(drive.status);
    const save = async (work) => {
        setBusy(true);
        try {
            await work();
        } catch (error) {
            toast.error(error);
        } finally {
            setBusy(false);
        }
    };
    if (!locked || !drive.counts.total) return null;
    return (
        <ActionMenu
            label="Export applications"
            items={[
                { label: "Excel sheet", icon: FileSpreadsheet, onClick: () => save(() => placementApi.exportSheet(drive._id, "xlsx")) },
                { label: "CSV", icon: FileText, onClick: () => save(() => placementApi.exportSheet(drive._id, "csv")) },
                { label: "Resumes (zip)", icon: Archive, onClick: () => save(() => placementApi.exportResumes(drive._id)) }
            ]}
            trigger={({ open, toggle, menuId }) => (
                <Button variant="secondary" size="sm" onClick={toggle} loading={busy} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}>
                    <Download size={14} /> Export
                </Button>
            )}
        />
    );
};

const FlagForm = ({ drive, application, onSaved, onCancel }) => {
    // By default the student gets a day, or until an hour before the deadline if that is sooner.
    const [note, setNote] = useState("");
    const [fixBy, setFixBy] = useState(() => {
        const deadline = new Date(drive.applyDeadline).getTime();
        const suggested = Math.min(Date.now() + 86400000, deadline - 3600000);
        return toDateTimeInput(new Date(suggested > Date.now() ? suggested : deadline));
    });
    const { pending, error, run } = useAction();
    const submit = async (event) => {
        event.preventDefault();
        const response = await run(() => placementApi.flag(application._id, { note: note.trim(), fixBy: fromDateTimeInput(fixBy) }));
        if (response) onSaved(response.data);
    };
    return (
        <form className="pl-panel stack" onSubmit={submit}>
            <Textarea label="What needs fixing?" value={note} onChange={(event) => setNote(event.target.value)} rows={3} maxLength={500} placeholder="e.g. The resume is from last year. Upload the latest one." required />
            <Input label="Fix by" type="datetime-local" value={fixBy} max={toDateTimeInput(drive.applyDeadline)} onChange={(event) => setFixBy(event.target.value)} hint={`Applications close ${formatDateTime(drive.applyDeadline)}`} required />
            <ApiErrorAlert error={error} />
            <div className="row pl-form-actions">
                <Button variant="secondary" size="sm" onClick={onCancel} disabled={pending}>
                    Cancel
                </Button>
                <Button size="sm" type="submit" loading={pending} disabled={note.trim().length < 5 || !fixBy}>
                    <Flag size={14} /> Ask the student to fix it
                </Button>
            </div>
        </form>
    );
};

const Contact = ({ snapshot }) => (
    <div className="account-strip">
        <span className="small">{snapshot.email}</span>
        {snapshot.phone && (
            <a className="small" href={`tel:${snapshot.phone}`}>
                {snapshot.phone}
            </a>
        )}
    </div>
);

/** Everything one applicant sent, with the flag for the coordinator. */
const ApplicantDialog = ({ drive, application, onClose, onChange }) => {
    const toast = useToast();
    const [flagging, setFlagging] = useState(false);
    const [busy, setBusy] = useState(false);
    const { snapshot } = application;
    const reviewable = drive.canManage && drive.status === "PUBLISHED" && application.status === "APPLIED" && !application.lockedAt;

    const clear = async () => {
        setBusy(true);
        try {
            const response = await placementApi.clearFlag(application._id);
            onChange(response.data);
            toast.success("Flag removed");
        } catch (error) {
            toast.error(error);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal open onClose={onClose} size="lg" title={snapshot.name} description={`${snapshot.rollNumber} · Batch ${batchLabel(snapshot.batchCode)} · applied ${formatDateTime(application.submittedAt)}`}>
            <div className="stack">
                <div className="row">
                    <ApplicationStatusBadge status={application.status} />
                    {application.referral && <ReferredTag />}
                </div>
                {application.criteriaProblems.length > 0 && (
                    <Alert type="warning" title="No longer meets the criteria">
                        {application.criteriaProblems.join(" · ")}
                    </Alert>
                )}
                {application.flag && (isFlagged(application) || application.flag.resolvedAt) && (
                    <Alert type={isFlagged(application) ? "warning" : "success"} title={isFlagged(application) ? `Correction asked, due ${formatDateTime(application.flag.fixBy)}` : `Corrected ${formatDateTime(application.flag.resolvedAt)}`}>
                        <span className="pre-line">{application.flag.note}</span>
                    </Alert>
                )}
                <dl className="pl-facts is-marks">
                    {[
                        ["CGPA", snapshot.cgpa],
                        ["Active backlogs", snapshot.activeBacklogs],
                        ["10th", snapshot.tenth !== null && snapshot.tenth !== undefined ? `${snapshot.tenth}%` : null],
                        ["12th", snapshot.twelfth !== null && snapshot.twelfth !== undefined ? `${snapshot.twelfth}%` : null],
                        ["Diploma", snapshot.diploma !== null && snapshot.diploma !== undefined ? `${snapshot.diploma}%` : null]
                    ]
                        .filter(([, value]) => value !== null && value !== undefined)
                        .map(([label, value]) => (
                            <div key={label}>
                                <dt>{label}</dt>
                                <dd>{value}</dd>
                            </div>
                        ))}
                </dl>
                <Contact snapshot={snapshot} />
                <FileLink file={application.resume.file} label={`Resume: ${application.resume.label}`} />
                {application.answers.length > 0 && (
                    <div className="stack-sm">
                        {application.answers.map((answer, index) => (
                            <div key={index} className="recruit-answer">
                                <span className="recruit-answer-q">{answer.label}</span>
                                {answer.type === "LINK" && /^https?:\/\//i.test(answer.text) ? (
                                    <a href={answer.text} target="_blank" rel="noreferrer" className="recruit-answer-link">
                                        {answer.text} <ExternalLink size={13} />
                                    </a>
                                ) : (
                                    <p className="pre-line">{answer.text || <span className="subtle">No answer</span>}</p>
                                )}
                            </div>
                        ))}
                    </div>
                )}
                {application.rounds.length > 0 && (
                    <div className="row">
                        {application.rounds.map((round, index) => (
                            <Badge key={index} tone={round.shortlisted ? "success" : "neutral"}>
                                {round.name}: {round.shortlisted ? "shortlisted" : "not shortlisted"}
                            </Badge>
                        ))}
                    </div>
                )}
                {application.offer && (
                    <p>
                        Offer: <strong>{application.offer.role}</strong>, {application.offer.payLabel} — {application.status === "OFFERED" ? `answer due ${formatDateTime(application.offer.respondBy)}` : application.closedReason === "NO_RESPONSE" ? "not answered in time" : PLACEMENT_APPLICATION_STATUSES[application.status][0].toLowerCase()}
                    </p>
                )}
                {application.offerLetter && <FileLink file={application.offerLetter} label="Offer letter" />}
                {reviewable &&
                    (flagging ? (
                        <FlagForm
                            drive={drive}
                            application={application}
                            onCancel={() => setFlagging(false)}
                            onSaved={(next) => {
                                toast.success("The student has been asked to fix this");
                                setFlagging(false);
                                onChange(next);
                            }}
                        />
                    ) : (
                        <div className="row">
                            <Button variant="secondary" size="sm" onClick={() => setFlagging(true)}>
                                <Flag size={14} /> {isFlagged(application) ? "Change the request" : "Ask for a correction"}
                            </Button>
                            {isFlagged(application) && (
                                <Button variant="ghost" size="sm" onClick={clear} loading={busy}>
                                    Remove the flag
                                </Button>
                            )}
                        </div>
                    ))}
            </div>
        </Modal>
    );
};

/** Every application to the drive, searchable, with one click to the details. */
export const ApplicantsPanel = ({ drive, onChanged }) => {
    const [search, setSearch] = useState("");
    const [status, setStatus] = useState("");
    const [source, setSource] = useState("");
    const [page, setPage] = useState(1);
    const [open, setOpen] = useState(null);
    const term = useDebounce(search.trim(), 300);
    useEffect(() => setPage(1), [term, status, source]);
    const { data, loading, error, reload, setData } = useApi(() => placementApi.applications(drive._id, { search: term, status, source, page }), [drive._id, drive.status, term, status, source, page]);
    const filtered = Boolean(term || status || source);
    const selected = open && data?.items.find((application) => application._id === open);

    return (
        <Card title={data ? plural(data.total, "application") : "Applications"} actions={<ExportMenu drive={drive} />} padded={false}>
            <div className="recruit-filters">
                <SearchInput value={search} onChange={setSearch} placeholder="Search by name or email" />
                <Select aria-label="Status" value={status} onChange={(event) => setStatus(event.target.value)} options={STATUSES} />
                <Select aria-label="Show" value={source} onChange={(event) => setSource(event.target.value)} options={SOURCES} />
            </div>
            {drive.status === "PUBLISHED" && data?.total > 0 && <p className="subtle small pl-note">Sheets and resumes can be exported after the deadline, when every application is locked.</p>}
            <AsyncContent
                loading={loading && !data}
                error={error}
                onRetry={reload}
                isEmpty={data && !data.items.length}
                empty={<EmptyState icon={Inbox} title={filtered ? "No applications match" : "No applications yet"} description={filtered ? undefined : "They appear here as students apply."} />}
            >
                <ul className="recruit-app-list">
                    {data?.items.map((application) => (
                        <li key={application._id}>
                            <button type="button" className="recruit-app-row" onClick={() => setOpen(application._id)}>
                                <Avatar name={application.snapshot.name} size="sm" />
                                <span className="grow">
                                    <strong>{application.snapshot.name}</strong>
                                    <span className="subtle small">
                                        {application.snapshot.rollNumber} · CGPA {application.snapshot.cgpa} · {application.resume.label}
                                    </span>
                                </span>
                                {application.criteriaProblems.length > 0 && <AlertTriangle size={15} className="pl-warn" aria-label="No longer meets the criteria" />}
                                {application.referral && <ReferredTag />}
                                {isFlagged(application) ? <Badge tone="danger">Correction asked</Badge> : <ApplicationStatusBadge status={application.status} />}
                            </button>
                        </li>
                    ))}
                </ul>
                <div className="pl-pages">
                    <Pagination meta={data} onPage={setPage} />
                </div>
            </AsyncContent>
            {selected && (
                <ApplicantDialog
                    key={selected._id}
                    drive={drive}
                    application={selected}
                    onClose={() => setOpen(null)}
                    onChange={(next) => {
                        setData((current) => ({ ...current, items: current.items.map((item) => (item._id === next._id ? next : item)) }));
                        onChanged?.();
                    }}
                />
            )}
        </Card>
    );
};
