import { useEffect, useState } from "react";
import { CheckCheck, FileSpreadsheet, GraduationCap } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction, useApi } from "../../hooks/useApi";
import { useDebounce } from "../../hooks/useDebounce";
import { useToast } from "../../context/ToastContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { Alert, ApiErrorAlert, AsyncContent, Avatar, Button, Card, EmptyState, Modal, Pagination, SearchInput, Select, Tabs } from "../ui";
import { batchLabel, plural, timeAgo } from "../../lib/format";
import { ProfileStatusBadge } from "./PlacementParts";
import { SheetPicker, SheetPreview } from "./SheetUpload";

const FIELDS = { cgpa: "CGPA", activeBacklogs: "Backlogs", tenth: "10th", twelfth: "12th", diploma: "Diploma" };
const EMPTY = {
    TO_VERIFY: ["Nothing to verify", "Profiles appear here when students send or change their marks."],
    VERIFIED: ["No verified profiles yet", undefined],
    MISSING: ["Every student has added a profile", undefined]
};

/** Marks from the exam cell's sheet: see what it changes, then apply it and verify those students. */
const ImportDialog = ({ departmentCode, semester, semesterLabel, onClose, onDone }) => {
    const [file, setFile] = useState(null);
    const [preview, setPreview] = useState(null);
    const { pending, error, run } = useAction();
    const apply = async () => {
        const response = await run(() => placementApi.importProfiles(file, { departmentCode, semester, apply: true }));
        if (response) onDone(response.data);
    };
    const changes = (row) => {
        if (row.isNew) return "New profile";
        if (!row.changes?.length) return "No change — verified as it is";
        return row.changes.map((change) => `${change.field} ${change.from ?? "—"} → ${change.to ?? "—"}`).join(", ");
    };
    return (
        <Modal open onClose={pending ? undefined : onClose} title="Upload the exam cell's sheet" size="lg">
            <div className="stack">
                <SheetPicker
                    fileName={file?.name}
                    columns="Roll number or Email, CGPA, Backlogs, 10th, 12th or Diploma"
                    sample={[
                        "marks-sample.csv",
                        [
                            ["Roll number", "CGPA", "Backlogs", "10th", "12th", "Diploma"],
                            [`23${departmentCode}001`, "8.4", "0", "88.5", "82", ""]
                        ]
                    ]}
                    onFile={async (picked) => {
                        const response = await placementApi.importProfiles(picked, { departmentCode, semester });
                        setFile(picked);
                        setPreview({ ...response.data, key: Date.now() });
                    }}
                />
                {preview && (
                    <>
                        <SheetPreview key={preview.key} preview={preview} detailsHead="Changes" details={changes} />
                        {preview.counts.matched > 0 && <Alert type="info">{plural(preview.counts.matched, "profile")} will be saved with these marks and verified for {semesterLabel}.</Alert>}
                    </>
                )}
                <ApiErrorAlert error={error} />
                <div className="row pl-form-actions">
                    <Button variant="secondary" onClick={onClose} disabled={pending}>
                        Cancel
                    </Button>
                    <Button onClick={apply} loading={pending} disabled={!preview?.counts.matched}>
                        <CheckCheck size={16} /> Save and verify
                    </Button>
                </div>
            </div>
        </Modal>
    );
};

/** Students' academic profiles: check the marks, tick, verify — one at a time or many at once. */
export const ProfilesDesk = ({ department, semesters }) => {
    const toast = useToast();
    const { reference } = useWorkspace();
    const [view, setView] = useState("TO_VERIFY");
    const [batch, setBatch] = useState("");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [semester, setSemester] = useState(semesters.suggested);
    const [chosen, setChosen] = useState(() => new Set());
    const [importing, setImporting] = useState(false);
    const term = useDebounce(search.trim(), 300);
    const { pending, run, error: verifyError } = useAction();
    const { data, loading, error, reload } = useApi(() => placementApi.profiles({ department, view, batch, search: term, page }), [department, view, batch, term, page]);

    useEffect(() => setPage(1), [department, view, batch, term]);
    // Ticks belong to what's on screen.
    useEffect(() => setChosen(new Set()), [data]);

    const checkable = view === "MISSING" ? [] : (data?.items || []).filter((item) => item.profile);
    const all = checkable.length > 0 && chosen.size === checkable.length;
    const toggle = (id) =>
        setChosen((current) => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    const semesterLabel = semesters.options.find((option) => option.value === semester)?.label || semester;

    const verify = async () => {
        const items = checkable.filter((item) => chosen.has(item.profile._id)).map((item) => ({ id: item.profile._id, revision: item.profile.revision }));
        const response = await run(() => placementApi.verifyProfiles({ departmentCode: department, semester, items }));
        if (response) {
            const { verified, changed } = response.data;
            if (verified) toast.success(`${plural(verified, "profile")} verified for ${semesterLabel}`);
            if (changed) toast.info(`${plural(changed, "student")} changed their marks meanwhile — check those again`);
        }
        reload({ silent: true });
    };

    return (
        <div className="stack">
            <Tabs
                tabs={[
                    { value: "TO_VERIFY", label: "To verify", count: data?.counts.TO_VERIFY },
                    { value: "VERIFIED", label: "Verified", count: data?.counts.VERIFIED },
                    { value: "MISSING", label: "Not added", count: data?.counts.MISSING }
                ]}
                value={view}
                onChange={setView}
            />
            <div className="pl-toolbar">
                <SearchInput value={search} onChange={setSearch} placeholder="Name or roll number" />
                <Select aria-label="Batch" value={batch} onChange={(event) => setBatch(event.target.value)} options={[{ value: "", label: "Every batch" }, ...reference.batches.map((item) => ({ value: item.code, label: `Batch ${batchLabel(item.code)}` }))]} />
                <Select aria-label="Verify for" value={semester} onChange={(event) => setSemester(event.target.value)} options={semesters.options.map((option) => ({ value: option.value, label: `For ${option.label}` }))} />
                <span className="row pl-toolbar-actions">
                    <Button variant="secondary" onClick={() => setImporting(true)}>
                        <FileSpreadsheet size={16} /> Upload marks sheet
                    </Button>
                </span>
            </div>
            <ApiErrorAlert error={verifyError} />
            <Card padded={false}>
                {checkable.length > 0 && (
                    <div className="pl-bulk">
                        <label className="checkbox">
                            <input type="checkbox" checked={all} ref={(node) => node && (node.indeterminate = chosen.size > 0 && !all)} onChange={() => setChosen(all ? new Set() : new Set(checkable.map((item) => item.profile._id)))} />
                            {chosen.size ? `${chosen.size} chosen` : "Choose all on this page"}
                        </label>
                        <Button size="sm" onClick={verify} loading={pending} disabled={!chosen.size}>
                            <CheckCheck size={15} /> Verify {chosen.size || ""}
                        </Button>
                    </div>
                )}
                <AsyncContent loading={loading && !data} error={error} onRetry={reload} isEmpty={data && !data.items.length} empty={<EmptyState icon={GraduationCap} title={term || batch ? "No students match" : EMPTY[view][0]} description={term || batch ? undefined : EMPTY[view][1]} />}>
                    <ul className="pl-profiles">
                        {data?.items.map(({ student, profile }) => {
                            const body = (
                                <>
                                    <Avatar name={student.name} src={student.avatar} size="sm" />
                                    <span className="pl-profile-name">
                                        <strong>{student.name}</strong>
                                        <span className="subtle small">
                                            {student.rollNumber} · Batch {batchLabel(student.batchCode)}
                                        </span>
                                    </span>
                                    {profile && (
                                        <>
                                            <span className="pl-marks">
                                                {Object.entries(FIELDS)
                                                    .filter(([field]) => profile[field] !== null && profile[field] !== undefined)
                                                    .map(([field, label]) => (
                                                        <span key={field}>
                                                            <small>{label}</small>
                                                            <b>
                                                                {profile[field]}
                                                                {["tenth", "twelfth", "diploma"].includes(field) ? "%" : ""}
                                                            </b>
                                                        </span>
                                                    ))}
                                            </span>
                                            <span className="pl-row-side">
                                                <ProfileStatusBadge status={profile.status} />
                                                <span className="subtle small">{profile.status === "PENDING" ? `Sent ${timeAgo(profile.submittedAt)}` : `For ${profile.verifiedFor}`}</span>
                                            </span>
                                        </>
                                    )}
                                </>
                            );
                            return (
                                <li key={student._id}>
                                    {profile ? (
                                        <label className={`pl-profile ${chosen.has(profile._id) ? "is-on" : ""}`}>
                                            <input type="checkbox" checked={chosen.has(profile._id)} onChange={() => toggle(profile._id)} aria-label={`Choose ${student.name}`} />
                                            {body}
                                        </label>
                                    ) : (
                                        <div className="pl-profile">{body}</div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <div className="pl-pages">
                        <Pagination meta={data} onPage={setPage} />
                    </div>
                </AsyncContent>
            </Card>
            {importing && (
                <ImportDialog
                    departmentCode={department}
                    semester={semester}
                    semesterLabel={semesterLabel}
                    onClose={() => setImporting(false)}
                    onDone={({ saved }) => {
                        toast.success(`${plural(saved, "profile")} saved and verified`);
                        setImporting(false);
                        reload({ silent: true });
                    }}
                />
            )}
        </div>
    );
};
