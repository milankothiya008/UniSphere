import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Check, CheckCircle2, ClipboardList, Copy, Flag, Inbox, LayoutList, Pencil, Send, Trash2, UserRoundCheck } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { useQueryState } from "../../hooks/useQueryState";
import { ActionMenu, ApiErrorAlert, Button, ButtonLink, Card, ConfirmDialog, Input, Modal, Switch, Tabs, Textarea } from "../ui";
import { formatDate, formatDateTime, fromDateTimeInput, plural, toDateInput, toDateTimeInput } from "../../lib/format";
import { criteriaParts, payWord } from "../../lib/placement";
import { FORM_TYPES } from "../forms/QuestionBuilder";
import { DriveAbout, DriveCriteria, DriveHead, driveScope } from "./DriveDetails";
import { ApplicantsPanel } from "./ApplicantsPanel";
import { ReferralsPanel } from "./ReferralsPanel";
import { SelectionPanel } from "./SelectionPanel";

const SECTIONS = {
    DATES: { label: "Dates", step: "eligibility", value: (drive) => [drive.applyDeadline && `Apply by ${formatDateTime(drive.applyDeadline)}`, drive.offer.joiningDate && `Joining ${formatDate(drive.offer.joiningDate)}`].filter(Boolean).join(" · ") },
    CTC: { label: "Roles and pay", step: "offer", value: (drive) => [drive.offer.roles.join(", "), `${payWord(drive.type)} ${drive.offer.payLabel}`].filter(Boolean).join(" · ") },
    CRITERIA: { label: "Who can apply", step: "eligibility", value: (drive) => criteriaParts(drive.criteria).join(" · ") },
    ROUNDS: { label: "Planned rounds", step: "process", value: (drive) => drive.plannedRounds.join(" → ") || "None planned" },
    JD: { label: "Job description", step: "company", value: (drive) => [drive.jd && "PDF attached", drive.description && "Description added"].filter(Boolean).join(" · ") }
};

/** A draft's last checks: confirm what a copied drive brought along, then publish. */
const PublishCard = ({ drive, onChange }) => {
    const toast = useToast();
    const [busy, setBusy] = useState(null);
    const [publishing, setPublishing] = useState(false);
    const missing = drive.publishProblems.filter((problem) => !problem.startsWith("Review and confirm"));
    const ready = drive.publishProblems.length === 0;

    const confirm = async (section) => {
        setBusy(section);
        try {
            onChange((await placementApi.confirmSection(drive._id, section)).data);
        } catch (error) {
            toast.error(error);
        } finally {
            setBusy(null);
        }
    };

    return (
        <Card title={<h2 className="row"><ClipboardList size={18} /> {ready ? "Ready to publish" : "Before you publish"}</h2>}>
            <div className="stack">
                {drive.source && (
                    <p className="subtle small">
                        Copied from {drive.source.company} · {drive.source.departmentCode} · {drive.source.academicYear}. Check each part before publishing.
                    </p>
                )}
                {missing.length > 0 && (
                    <ul className="pl-reasons">
                        {missing.map((problem) => (
                            <li key={problem}>
                                <AlertTriangle size={14} /> {problem}
                            </li>
                        ))}
                    </ul>
                )}
                {drive.reviewRequired.length > 0 && (
                    <ul className="pl-confirm">
                        {drive.reviewRequired.map((section) => (
                            <li key={section}>
                                <span className="grow">
                                    <strong>{SECTIONS[section].label}</strong>
                                    <span className="subtle small pl-block">{SECTIONS[section].value(drive) || "Nothing here yet"}</span>
                                </span>
                                <ButtonLink to={`/placements/drives/${drive._id}/edit?step=${SECTIONS[section].step}`} variant="ghost" size="sm">
                                    Change
                                </ButtonLink>
                                <Button variant="secondary" size="sm" onClick={() => confirm(section)} loading={busy === section} disabled={Boolean(busy)} aria-label={`${SECTIONS[section].label} is right`}>
                                    <Check size={14} /> It&apos;s right
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                {ready && <p className="subtle small">Every {drive.departmentCode} student of the batch is notified. After that only the deadline, referrals, description and joining details can change.</p>}
                <div className="row">
                    <Button onClick={() => setPublishing(true)} disabled={!ready}>
                        <Send size={16} /> Publish drive
                    </Button>
                    <ButtonLink to={`/placements/drives/${drive._id}/edit`} variant="secondary">
                        <Pencil size={15} /> Edit
                    </ButtonLink>
                </div>
            </div>
            <ConfirmDialog
                open={publishing}
                onClose={() => setPublishing(false)}
                onConfirm={async () => {
                    const { notified, ...next } = (await placementApi.publishDrive(drive._id)).data;
                    toast.success(`Published — ${plural(notified, "student")} notified`);
                    onChange(next);
                }}
                title={`Publish the ${drive.company.name} drive?`}
                description={`Students can apply until ${formatDateTime(drive.applyDeadline)}. The roles, pay and criteria can't change after this.`}
                confirmLabel="Publish"
            />
        </Card>
    );
};

/** What can still change while applications are open. */
const LiveEditDialog = ({ drive, onClose, onChange }) => {
    const toast = useToast();
    const [form, setForm] = useState(() => ({
        applyDeadline: toDateTimeInput(drive.applyDeadline),
        referralsAllowed: drive.referralsAllowed,
        location: drive.offer.location || "",
        bond: drive.offer.bond || "",
        joiningDate: drive.offer.joiningDate ? toDateInput(drive.offer.joiningDate) : "",
        description: drive.description || ""
    }));
    const { pending, error, run } = useAction();
    const set = (patch) => setForm((current) => ({ ...current, ...patch }));

    const save = async (event) => {
        event.preventDefault();
        const deadline = fromDateTimeInput(form.applyDeadline);
        const response = await run(() =>
            placementApi.updateLive(drive._id, {
                // Only a changed deadline is sent: students are emailed about it.
                ...(form.applyDeadline !== toDateTimeInput(drive.applyDeadline) ? { applyDeadline: deadline } : {}),
                referralsAllowed: form.referralsAllowed,
                location: form.location.trim(),
                bond: form.bond.trim(),
                joiningDate: form.joiningDate ? fromDateTimeInput(`${form.joiningDate}T00:00`) : null,
                description: form.description.trim()
            })
        );
        if (response) {
            toast.success("Drive updated");
            onChange(response.data);
            onClose();
        }
    };

    return (
        <Modal open onClose={pending ? undefined : onClose} title="Change the drive" size="lg">
            <form className="stack" onSubmit={save}>
                <div className="form-grid">
                    <Input className="span-2" label="Apply deadline" type="datetime-local" value={form.applyDeadline} min={toDateTimeInput(new Date())} onChange={(event) => set({ applyDeadline: event.target.value })} hint="Students are told when it changes" required />
                    <Input label="Location" value={form.location} onChange={(event) => set({ location: event.target.value })} maxLength={200} />
                    <Input label="Joining date" type="date" value={form.joiningDate} onChange={(event) => set({ joiningDate: event.target.value })} />
                    <Input className="span-2" label="Bond" value={form.bond} onChange={(event) => set({ bond: event.target.value })} maxLength={300} placeholder="Leave empty if there is none" />
                    <Textarea className="span-2" label="Description" value={form.description} onChange={(event) => set({ description: event.target.value })} rows={5} maxLength={6000} />
                </div>
                <Switch label="Accept referrals" description={drive.referralsAllowed && !form.referralsAllowed ? "Requests still waiting will be closed" : "Students who miss a requirement can ask you to consider them"} checked={form.referralsAllowed} onChange={(referralsAllowed) => set({ referralsAllowed })} />
                <ApiErrorAlert error={error} />
                <div className="row pl-form-actions">
                    <Button variant="secondary" onClick={onClose} disabled={pending}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={pending}>
                        Save changes
                    </Button>
                </div>
            </form>
        </Modal>
    );
};

const Pipeline = ({ drive, onOpen }) => {
    const { counts } = drive;
    const steps = [
        ["Applied", counts.total, "applications"],
        ["Shortlisted", drive.rounds.length ? drive.rounds[drive.rounds.length - 1].shortlistedCount : 0, "selection"],
        ["Offers", (counts.OFFERED || 0) + (counts.ACCEPTED || 0) + (counts.DECLINED || 0), "selection"],
        ["Accepted", counts.ACCEPTED || 0, "applications"]
    ];
    return (
        <Card title="Progress" padded={false}>
            <div className="pl-pipeline">
                {steps.map(([label, value, tab]) => (
                    <button key={label} type="button" onClick={() => onOpen(tab)}>
                        <strong>{value}</strong>
                        <span>{label}</span>
                    </button>
                ))}
            </div>
            {(counts.flagged > 0 || counts.pendingReferrals > 0) && (
                <div className="list-rows">
                    {counts.pendingReferrals > 0 && (
                        <button type="button" className="list-row" onClick={() => onOpen("referrals")}>
                            <UserRoundCheck size={16} className="pl-warn" />
                            <span className="grow">{plural(counts.pendingReferrals, "referral request")} to decide</span>
                        </button>
                    )}
                    {counts.flagged > 0 && (
                        <button type="button" className="list-row" onClick={() => onOpen("applications")}>
                            <Flag size={16} className="pl-warn" />
                            <span className="grow">{plural(counts.flagged, "application")} waiting for a correction</span>
                        </button>
                    )}
                </div>
            )}
        </Card>
    );
};

const Questions = ({ questions }) =>
    questions.length ? (
        <Card title="Questions for applicants" padded={false}>
            <ol className="list-rows">
                {questions.map((question) => (
                    <li key={question._id} className="list-row">
                        <span className="grow">
                            <span className="title">
                                {question.label}
                                {question.required && <span className="req"> *</span>}
                            </span>
                            <span className="subtle small pl-block">{[FORM_TYPES.find((type) => type.value === question.type)?.label, question.options?.join(", ")].filter(Boolean).join(" · ")}</span>
                        </span>
                    </li>
                ))}
            </ol>
        </Card>
    ) : null;

/** A drive as its coordinators run it; the admin sees the same without the buttons. */
export const StaffDrive = ({ drive, onChange, reload }) => {
    const navigate = useNavigate();
    const toast = useToast();
    const [{ tab }, setQuery] = useQueryState({ tab: "overview" });
    const [dialog, setDialog] = useState(null); // "live" | "delete" | "copy"
    const draft = drive.status === "DRAFT";
    const go = (value) => setQuery({ tab: value });
    const refresh = () => reload({ silent: true });

    const tabs = [
        { value: "overview", label: "Overview", icon: LayoutList },
        ...(draft
            ? []
            : [
                  { value: "applications", label: "Applications", icon: Inbox, count: drive.counts.total },
                  { value: "referrals", label: "Referrals", icon: UserRoundCheck, count: drive.counts.pendingReferrals || null },
                  { value: "selection", label: "Rounds & offers", icon: CheckCircle2, count: drive.rounds.length || null }
              ])
    ];
    const current = tabs.some((item) => item.value === tab) ? tab : "overview";

    const actions = drive.canManage && (
        <>
            {drive.status === "PUBLISHED" && (
                <Button variant="secondary" size="sm" onClick={() => setDialog("live")}>
                    <Pencil size={14} /> Change
                </Button>
            )}
            <ActionMenu
                label="Drive actions"
                items={[
                    !draft && { label: "Copy to a new draft", icon: Copy, onClick: () => setDialog("copy") },
                    draft && { label: "Delete draft", icon: Trash2, onClick: () => setDialog("delete"), danger: true }
                ]}
            />
        </>
    );

    return (
        <div className="stack-lg">
            <DriveHead drive={drive} actions={actions} />
            {tabs.length > 1 && <Tabs tabs={tabs} value={current} onChange={go} />}
            {current === "overview" && (
                <div className="detail-layout">
                    <div className="stack">
                        {draft && drive.canManage && <PublishCard drive={drive} onChange={onChange} />}
                        {!draft && <Pipeline drive={drive} onOpen={go} />}
                        <DriveAbout drive={drive} />
                        <Questions questions={drive.questions} />
                    </div>
                    <aside className="stack">
                        <DriveCriteria drive={drive} />
                        <Card title="Details">
                            <dl className="pl-side">
                                {[
                                    ["For", driveScope(drive)],
                                    ["Published", drive.publishedAt && formatDateTime(drive.publishedAt)],
                                    ["Completed", drive.completedAt && formatDateTime(drive.completedAt)],
                                    ["Referrals", drive.referralsAllowed ? "Accepted" : "Off"]
                                ]
                                    .filter(([, value]) => value)
                                    .map(([label, value]) => (
                                        <div key={label}>
                                            <dt>{label}</dt>
                                            <dd>{value}</dd>
                                        </div>
                                    ))}
                            </dl>
                        </Card>
                    </aside>
                </div>
            )}
            {current === "applications" && <ApplicantsPanel drive={drive} onChanged={refresh} />}
            {current === "referrals" && <ReferralsPanel drive={drive} onChanged={refresh} />}
            {current === "selection" && <SelectionPanel drive={drive} onChange={onChange} />}

            {dialog === "live" && <LiveEditDialog drive={drive} onClose={() => setDialog(null)} onChange={onChange} />}
            <ConfirmDialog
                open={dialog === "delete"}
                onClose={() => setDialog(null)}
                onConfirm={async () => {
                    await placementApi.removeDrive(drive._id);
                    toast.success("Draft deleted");
                    navigate("/placements", { replace: true });
                }}
                title="Delete this draft?"
                description="You can't undo this."
                confirmLabel="Delete"
                variant="danger"
            />
            <ConfirmDialog
                open={dialog === "copy"}
                onClose={() => setDialog(null)}
                onConfirm={async () => {
                    const response = await placementApi.copyDrive(drive._id, { departmentCode: drive.departmentCode, company: drive.company.name });
                    toast.success("Copied as a draft. Check each section before publishing.");
                    navigate(`/placements/drives/${response.data._id}`);
                }}
                title={`Copy the ${drive.company.name} drive?`}
                description="Its details go into a new draft for the next batch, with the dates moved a year. You check each part before publishing."
                confirmLabel="Copy"
            />
        </div>
    );
};
