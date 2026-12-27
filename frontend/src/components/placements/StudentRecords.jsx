import { useEffect, useState } from "react";
import { FileText, GraduationCap, Pencil, Plus, Trash2 } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction, useApi } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { ActionMenu, Alert, ApiErrorAlert, AsyncContent, Button, Card, ConfirmDialog, EmptyState, Input, Modal } from "../ui";
import { formatDate, plural } from "../../lib/format";
import { PdfUpload, ProfileStatusBadge } from "./PlacementParts";

// The student's academic profile and resume library.

const blank = { cgpa: "", activeBacklogs: "", tenth: "", twelfth: "", diploma: "" };
const show = (value) => (value === null || value === undefined ? "" : String(value));

const markProblem = (value, { label, max, whole, optional }) => {
    const text = String(value).trim();
    if (!text) return optional ? null : `Enter your ${label}`;
    const number = Number(text);
    if (!Number.isFinite(number) || number < 0 || number > max || (whole && !Number.isInteger(number))) return `Enter ${whole ? "a whole number" : "a number"} from 0 to ${max}`;
    return null;
};

export const AcademicProfileCard = () => {
    const toast = useToast();
    const { data, loading, error, reload, setData } = useApi(() => placementApi.profile(), []);
    const profile = data?.profile || null;
    const [form, setForm] = useState(blank);
    const [editing, setEditing] = useState(false);
    const [touched, setTouched] = useState(false);
    const { pending, error: saveError, setError, run } = useAction();

    // The form starts from what's saved, again after each save.
    useEffect(() => {
        if (!data) return;
        const saved = data.profile;
        setForm(saved ? Object.fromEntries(Object.keys(blank).map((field) => [field, show(saved[field])])) : blank);
        setEditing(!saved);
        setTouched(false);
    }, [data]);

    const problems = {
        cgpa: markProblem(form.cgpa, { label: "CGPA", max: 10 }),
        activeBacklogs: markProblem(form.activeBacklogs, { label: "active backlogs (0 if none)", max: 60, whole: true }),
        tenth: markProblem(form.tenth, { label: "10th percentage", max: 100 }),
        twelfth: markProblem(form.twelfth, { label: "12th or diploma percentage", max: 100, optional: Boolean(String(form.diploma).trim()) }),
        diploma: markProblem(form.diploma, { label: "diploma percentage", max: 100, optional: true })
    };
    const field = (name) => ({
        value: form[name],
        onChange: (event) => setForm((current) => ({ ...current, [name]: event.target.value })),
        error: touched ? problems[name] : null,
        type: "number",
        inputMode: "decimal"
    });

    const save = async (event) => {
        event.preventDefault();
        setTouched(true);
        if (Object.values(problems).some(Boolean)) return;
        const response = await run(() => placementApi.saveProfile(form));
        if (response) {
            toast.success(response.data.profile.status === "VERIFIED" ? "Nothing changed" : "Saved — your placement coordinator will verify it");
            setData(response.data);
        }
    };

    return (
        <Card
            title={<h2 className="row"><GraduationCap size={18} /> Academic profile</h2>}
            actions={
                profile && !editing ? (
                    <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                        <Pencil size={14} /> Edit
                    </Button>
                ) : null
            }
        >
            <AsyncContent loading={loading && !data} error={error} onRetry={reload}>
                {data && !editing && profile && (
                    <div className="stack">
                        <div className="row">
                            <ProfileStatusBadge status={profile.status} />
                            <span className="subtle small">
                                {profile.status === "VERIFIED"
                                    ? `Verified for ${profile.verifiedFor}`
                                    : profile.status === "EXPIRED"
                                      ? `Last verified for ${profile.verifiedFor}. Your coordinator verifies it again each semester.`
                                      : `Sent on ${formatDate(profile.submittedAt)}. You can apply once your coordinator verifies it.`}
                            </span>
                        </div>
                        <dl className="pl-facts is-marks">
                            {[
                                ["CGPA", profile.cgpa],
                                ["Active backlogs", profile.activeBacklogs],
                                ["10th", `${profile.tenth}%`],
                                ...(profile.twelfth !== null ? [["12th", `${profile.twelfth}%`]] : []),
                                ...(profile.diploma !== null ? [["Diploma", `${profile.diploma}%`]] : [])
                            ].map(([label, value]) => (
                                <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>{value}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                )}
                {data && editing && (
                    <form className="stack" onSubmit={save} noValidate>
                        {["VERIFIED", "EXPIRED"].includes(profile?.status) && <Alert type="warning">Changing your marks sends them for verification again. You can't apply to drives until they're verified.</Alert>}
                        <div className="form-grid">
                            <Input label="CGPA" step="0.01" min="0" max="10" placeholder="e.g. 8.4" required {...field("cgpa")} />
                            <Input label="Active backlogs" step="1" min="0" max="60" placeholder="0 if none" required {...field("activeBacklogs")} />
                            <Input label="10th percentage" step="0.01" min="0" max="100" placeholder="e.g. 88.5" required {...field("tenth")} />
                            <Input label="12th percentage" step="0.01" min="0" max="100" placeholder="e.g. 82" hint="Leave empty if you did a diploma" {...field("twelfth")} />
                            <Input label="Diploma percentage" step="0.01" min="0" max="100" placeholder="e.g. 79" hint="Only if you did a diploma" {...field("diploma")} />
                        </div>
                        <ApiErrorAlert error={saveError} />
                        <div className="row pl-form-actions">
                            {profile && (
                                <Button
                                    variant="secondary"
                                    onClick={() => {
                                        setError(null);
                                        setData({ ...data });
                                    }}
                                    disabled={pending}
                                >
                                    Cancel
                                </Button>
                            )}
                            <Button type="submit" loading={pending}>
                                Save and send for verification
                            </Button>
                        </div>
                    </form>
                )}
            </AsyncContent>
        </Card>
    );
};

const MAX_RESUMES = 10;

/** Adds a resume (label + PDF), or renames `resume`. Not a <form>, so it can sit inside one. */
export const ResumeFields = ({ resume = null, onSaved, onCancel }) => {
    const [label, setLabel] = useState(resume?.label || "");
    const [media, setMedia] = useState(null);
    const { pending, error, run } = useAction();
    const ready = Boolean(label.trim() && (resume || media));

    const save = async () => {
        if (!ready || pending) return;
        const response = await run(() => (resume ? placementApi.renameResume(resume._id, label.trim()) : placementApi.addResume({ label: label.trim(), media })));
        if (response) onSaved(response.data);
    };

    return (
        <div className="stack">
            <Input
                label="Label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        save();
                    }
                }}
                maxLength={40}
                placeholder="e.g. SDE, Data, Core"
                hint="Coordinators see this name next to your application"
                required
            />
            {!resume && <PdfUpload label="Resume" required value={media} onChange={setMedia} ticket={{ purpose: "RESUME" }} />}
            <ApiErrorAlert error={error} />
            <div className="row pl-form-actions">
                {onCancel && (
                    <Button variant="secondary" onClick={onCancel} disabled={pending}>
                        Cancel
                    </Button>
                )}
                <Button onClick={save} loading={pending} disabled={!ready}>
                    {resume ? "Save" : "Add resume"}
                </Button>
            </div>
        </div>
    );
};

export const ResumeLibrary = () => {
    const toast = useToast();
    const { data, loading, error, reload } = useApi(() => placementApi.resumes(), []);
    const [dialog, setDialog] = useState(null); // "new" or the resume being renamed
    const [removing, setRemoving] = useState(null);
    const items = data?.items || [];
    const used = removing ? data.usage[removing._id] || 0 : 0;

    return (
        <Card
            title={<h2 className="row"><FileText size={18} /> Resumes</h2>}
            actions={
                items.length > 0 && items.length < MAX_RESUMES ? (
                    <Button variant="secondary" size="sm" onClick={() => setDialog("new")}>
                        <Plus size={14} /> Add
                    </Button>
                ) : null
            }
            padded={false}
        >
            <AsyncContent
                loading={loading && !data}
                error={error}
                onRetry={reload}
                isEmpty={!items.length}
                empty={
                    <EmptyState
                        icon={FileText}
                        title="No resumes yet"
                        description="Add a PDF for each kind of role. You choose which one to send with every application."
                        action={
                            <Button onClick={() => setDialog("new")}>
                                <Plus size={16} /> Add a resume
                            </Button>
                        }
                    />
                }
            >
                <div className="list-rows">
                    {items.map((resume) => (
                        <div key={resume._id} className="list-row">
                            <span className="pl-tick">
                                <FileText size={15} />
                            </span>
                            <span className="grow">
                                <a href={resume.file.url} target="_blank" rel="noreferrer" className="title pl-block">
                                    {resume.label}
                                </a>
                                <span className="subtle small">
                                    Added {formatDate(resume.createdAt)}
                                    {data.usage[resume._id] ? ` · used in ${plural(data.usage[resume._id], "application")}` : ""}
                                </span>
                            </span>
                            <ActionMenu
                                label={`Actions for ${resume.label}`}
                                items={[
                                    { label: "Rename", icon: Pencil, onClick: () => setDialog(resume) },
                                    { label: "Remove", icon: Trash2, onClick: () => setRemoving(resume), danger: true }
                                ]}
                            />
                        </div>
                    ))}
                </div>
                {items.length >= MAX_RESUMES && <p className="subtle small card-body">You can keep up to {MAX_RESUMES} resumes. Remove one to add another.</p>}
            </AsyncContent>
            <Modal open={dialog !== null} onClose={() => setDialog(null)} title={dialog === "new" ? "Add a resume" : "Rename resume"}>
                <ResumeFields
                    resume={dialog === "new" ? null : dialog}
                    onCancel={() => setDialog(null)}
                    onSaved={() => {
                        toast.success(dialog === "new" ? "Resume added" : "Resume renamed");
                        setDialog(null);
                        reload({ silent: true });
                    }}
                />
            </Modal>
            <ConfirmDialog
                open={Boolean(removing)}
                onClose={() => setRemoving(null)}
                onConfirm={async () => {
                    await placementApi.removeResume(removing._id);
                    toast.success("Resume removed");
                    reload({ silent: true });
                }}
                title={`Remove "${removing?.label}"?`}
                description={used ? `It stays with the ${plural(used, "application")} you already sent it with.` : "You can't undo this."}
                confirmLabel="Remove"
                variant="danger"
            />
        </Card>
    );
};
