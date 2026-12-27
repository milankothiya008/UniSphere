import { useEffect, useState } from "react";
import { CalendarClock, Check, Clock, ExternalLink, Flag, ListChecks, MapPin, Pencil, Plus, Send, Trophy, Users, Video } from "lucide-react";
import { placementApi, referenceApi } from "../../api/endpoints";
import { useAction } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { Alert, ApiErrorAlert, Badge, Button, Card, ConfirmDialog, EmptyState, Input, Modal, Segmented, Select, StatStrip, Textarea } from "../ui";
import { FormSection, Stepper, WizardNav } from "../forms/Wizard";
import { formatDateTime, formatEventDates, formatEventTimes, fromDateTimeInput, plural, toDateTimeInput } from "../../lib/format";
import { isInternship } from "../../lib/placement";
import { SheetPicker, SheetPreview } from "./SheetUpload";

// After the deadline: shortlist → round, again for each round, then the final selection and the offers.

// ---------------------------------------------------------------- Round details

const blankRound = { name: "", mode: "OFFLINE", startAt: "", endAt: "", venue: "", meetingLink: "", instructions: "" };
const fromRound = (round) => ({
    name: round.name,
    mode: round.mode,
    startAt: toDateTimeInput(round.startAt),
    endAt: toDateTimeInput(round.endAt),
    venue: round.venue?._id || "",
    meetingLink: round.meetingLink || "",
    instructions: round.instructions || ""
});

const roundProblem = (form) => {
    if (!form.name.trim()) return "Name the round";
    if (!form.startAt) return "Set the start time";
    if (!form.endAt) return "Set the end time";
    if (new Date(fromDateTimeInput(form.startAt)) <= new Date()) return "The round must start in the future";
    if (form.endAt <= form.startAt) return "The round must end after it starts";
    if (form.mode === "OFFLINE" && !form.venue) return "Choose a venue";
    if (form.mode === "ONLINE" && !/^https?:\/\/\S+\.\S+/i.test(form.meetingLink.trim())) return "Add the meeting link, starting with https://";
    return null;
};

const toRoundPayload = (form) => ({
    name: form.name.trim(),
    mode: form.mode,
    startAt: fromDateTimeInput(form.startAt),
    endAt: fromDateTimeInput(form.endAt),
    venue: form.mode === "OFFLINE" ? form.venue : undefined,
    meetingLink: form.mode === "ONLINE" ? form.meetingLink.trim() : undefined,
    instructions: form.instructions.trim()
});

/** Name, time and place. Venues that are taken at that time can't be chosen. */
const RoundFields = ({ drive, form, set, roundId, onVenues }) => {
    const [venues, setVenues] = useState([]);
    const offline = form.mode === "OFFLINE";
    const ready = form.startAt && form.endAt && form.endAt > form.startAt;

    useEffect(() => {
        if (!offline) return undefined;
        let active = true;
        const request = ready
            ? referenceApi.availableVenues({
                  eventDate: form.startAt.slice(0, 10),
                  endDate: form.endAt.slice(0, 10),
                  startTime: form.startAt.slice(11, 16),
                  endTime: form.endAt.slice(11, 16),
                  departments: drive.departmentCode,
                  excludeRoundId: roundId
              })
            : referenceApi.venues({ status: "ACTIVE", departments: drive.departmentCode });
        request
            .then((response) => {
                if (!active) return;
                setVenues(response.data);
                onVenues?.(response.data);
            })
            .catch(() => active && setVenues([]));
        return () => {
            active = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [offline, ready, form.startAt, form.endAt, drive.departmentCode, roundId]);

    const chosen = venues.find((venue) => venue._id === form.venue);
    return (
        <div className="stack">
            <Segmented
                label="Where"
                value={form.mode}
                onChange={(mode) => set({ mode })}
                options={[
                    { value: "OFFLINE", label: "On campus" },
                    { value: "ONLINE", label: "Online" }
                ]}
            />
            <div className="form-grid">
                <Input className="span-2" label="Round name" value={form.name} onChange={(event) => set({ name: event.target.value })} maxLength={80} placeholder="e.g. Aptitude test" list="pl-round-names" required />
                <datalist id="pl-round-names">
                    {drive.plannedRounds
                        .filter((name) => !drive.rounds.some((round) => round.name.toLowerCase() === name.toLowerCase()))
                        .map((name) => (
                            <option key={name} value={name} />
                        ))}
                </datalist>
                <Input
                    label="Starts"
                    type="datetime-local"
                    value={form.startAt}
                    min={toDateTimeInput(new Date())}
                    // A new start keeps a two-hour round until an end is chosen.
                    onChange={(event) => {
                        const startAt = event.target.value;
                        const needsEnd = startAt && (!form.endAt || form.endAt <= startAt);
                        set({ startAt, ...(needsEnd ? { endAt: toDateTimeInput(new Date(new Date(fromDateTimeInput(startAt)).getTime() + 2 * 3600000)) } : {}) });
                    }}
                    required
                />
                <Input label="Ends" type="datetime-local" value={form.endAt} min={form.startAt || undefined} onChange={(event) => set({ endAt: event.target.value })} required />
                {offline ? (
                    <Select
                        className="span-2"
                        label="Venue"
                        value={form.venue}
                        onChange={(event) => set({ venue: event.target.value })}
                        placeholder="Choose a venue"
                        error={chosen?.available === false ? "This venue is taken at that time" : null}
                        hint="It's booked for the round, so no event can take it"
                        options={venues.map((venue) => ({
                            value: venue._id,
                            label: `${venue.name} · ${venue.location} · ${venue.capacity} seats${venue.available === false ? ` — booked (${venue.bookedBy?.[0]?.title || "busy"})` : ""}`,
                            disabled: venue.available === false
                        }))}
                        required
                    />
                ) : (
                    <Input className="span-2" label="Meeting link" type="url" value={form.meetingLink} onChange={(event) => set({ meetingLink: event.target.value })} maxLength={500} placeholder="https://" hint="Only shortlisted students see it" required />
                )}
                <Textarea className="span-2" label="Instructions" value={form.instructions} onChange={(event) => set({ instructions: event.target.value })} rows={3} maxLength={1000} placeholder="What to bring or prepare" />
            </div>
        </div>
    );
};

// ---------------------------------------------------------------- Publishing a round

const ROUND_STEPS = [
    { key: "shortlist", label: "Shortlist" },
    { key: "details", label: "Round details" },
    { key: "review", label: "Review" }
];

const Review = ({ rows }) => (
    <dl className="review-list pl-review">
        {rows.map(([label, value]) => (
            <div key={label}>
                <dt>{label}</dt>
                <dd className="pre-line">{value || "—"}</dd>
            </div>
        ))}
    </dl>
);

const RoundWizard = ({ drive, onDone, onCancel }) => {
    const [step, setStep] = useState(0);
    const [sheet, setSheet] = useState(null); // { name, preview }
    const [venues, setVenues] = useState([]);
    const [form, setForm] = useState(() => ({ ...blankRound, name: drive.plannedRounds[drive.rounds.length] || "" }));
    const set = (patch) => setForm((current) => ({ ...current, ...patch }));
    const { pending, error, setError, run } = useAction();
    const matched = sheet?.preview.rows.filter((row) => row.status === "MATCHED") || [];
    const left = (sheet?.preview.candidates || 0) - matched.length;
    const skipped = sheet ? sheet.preview.counts.unmatched : 0;

    const next = () => {
        const problem = step === 0 ? (!sheet ? "Upload the company's shortlist first" : !matched.length ? "Nobody in this sheet can be shortlisted" : null) : roundProblem(form);
        setError(problem ? { message: problem } : null);
        if (!problem) setStep(step + 1);
    };
    const publish = async () => {
        const response = await run(() => placementApi.publishRound(drive._id, { ...toRoundPayload(form), applicationIds: matched.map((row) => row.application._id) }));
        if (response) onDone(response.data, "Round published — every applicant is being notified");
    };
    const venue = venues.find((item) => item._id === form.venue);

    return (
        <div className="wiz stack-lg pl-wizard">
            <Stepper steps={ROUND_STEPS} current={step} onStep={setStep} />
            <ApiErrorAlert error={error} />
            {step === 0 && (
                <FormSection title="Who goes to this round" description="Upload the sheet the company sent. Students are matched by roll number or email; nothing is published yet.">
                    <div className="stack">
                        <SheetPicker
                            fileName={sheet?.name}
                            columns="Needs a column named Roll number or Email"
                            sample={["shortlist-sample.csv", [["Roll number", "Email"], ["23CE001", "23ce001@example.edu"]]]}
                            onFile={async (file) => {
                                const response = await placementApi.previewShortlist(drive._id, file);
                                setSheet({ name: file.name, preview: response.data, key: Date.now() });
                                setError(null);
                            }}
                        />
                        {sheet && (
                            <>
                                <SheetPreview key={sheet.key} preview={sheet.preview} detailsHead="Result" />
                                {matched.length > 0 && (
                                    <Alert type={skipped ? "warning" : "info"}>
                                        {plural(matched.length, "student")} will be shortlisted and {plural(left, "other")} will be told they weren&apos;t.
                                        {skipped > 0 && ` ${plural(skipped, "row")} didn't match a candidate and will be left out.`}
                                    </Alert>
                                )}
                            </>
                        )}
                    </div>
                </FormSection>
            )}
            {step === 1 && (
                <FormSection title="Round details" description="Shortlisted students get these by email and on their calendar.">
                    <RoundFields drive={drive} form={form} set={set} onVenues={setVenues} />
                </FormSection>
            )}
            {step === 2 && (
                <FormSection title="Review and publish" description="Every student in the running is notified as soon as you publish.">
                    <Review
                        rows={[
                            ["Round", form.name.trim()],
                            ["When", `${formatEventDates(fromDateTimeInput(form.startAt), fromDateTimeInput(form.endAt))} · ${formatEventTimes(fromDateTimeInput(form.startAt), fromDateTimeInput(form.endAt))}`],
                            ["Where", form.mode === "OFFLINE" ? (venue ? `${venue.name}, ${venue.location}` : "Chosen venue") : form.meetingLink.trim()],
                            ["Instructions", form.instructions.trim()],
                            ["Shortlisted", plural(matched.length, "student")],
                            ["Not shortlisted", plural(left, "student")]
                        ]}
                    />
                </FormSection>
            )}
            <WizardNav
                current={step}
                total={ROUND_STEPS.length}
                onBack={() => {
                    setError(null);
                    setStep(step - 1);
                }}
                onNext={next}
                final={
                    <>
                        <Button variant="secondary" onClick={onCancel} disabled={pending}>
                            Cancel
                        </Button>
                        <Button onClick={publish} loading={pending}>
                            <Send size={16} /> Publish round
                        </Button>
                    </>
                }
            />
        </div>
    );
};

const EditRound = ({ drive, round, onClose, onDone }) => {
    const [form, setForm] = useState(() => fromRound(round));
    const { pending, error, setError, run } = useAction();
    const submit = async (event) => {
        event.preventDefault();
        const problem = roundProblem(form);
        if (problem) {
            setError({ message: problem });
            return;
        }
        const response = await run(() => placementApi.updateRound(drive._id, round._id, toRoundPayload(form)));
        if (response) {
            onDone(response.data, "Round updated — shortlisted students are being told");
            onClose();
        }
    };
    return (
        <Modal open onClose={pending ? undefined : onClose} title={`Change ${round.name}`} size="lg">
            <form className="stack" onSubmit={submit} noValidate>
                <RoundFields drive={drive} form={form} set={(patch) => setForm((current) => ({ ...current, ...patch }))} roundId={round._id} />
                <ApiErrorAlert error={error} />
                <div className="row pl-form-actions">
                    <Button variant="secondary" onClick={onClose} disabled={pending}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={pending}>
                        Save and notify
                    </Button>
                </div>
            </form>
        </Modal>
    );
};

// ---------------------------------------------------------------- Final selection

const SELECTION_STEPS = [
    { key: "sheet", label: "Selection" },
    { key: "review", label: "Send offers" }
];

const SelectionWizard = ({ drive, onDone, onCancel }) => {
    const [step, setStep] = useState(0);
    const [sheet, setSheet] = useState(null);
    const [respondBy, setRespondBy] = useState(() => `${toDateTimeInput(new Date(Date.now() + 3 * 86400000)).slice(0, 10)}T18:00`);
    const { pending, error, setError, run } = useAction();
    const matched = sheet?.preview.rows.filter((row) => row.status === "MATCHED") || [];
    const first = !drive.finalSelectionAt;
    const left = (sheet?.preview.candidates || 0) - matched.length;
    const internship = isInternship(drive.type);

    const next = () => {
        const problem = !sheet ? "Upload the final selection first" : !matched.length ? "Nobody in this sheet can be offered a place" : null;
        setError(problem ? { message: problem } : null);
        if (!problem) setStep(1);
    };
    const send = async () => {
        if (!respondBy || new Date(fromDateTimeInput(respondBy)) <= new Date()) {
            setError({ message: "Choose a response deadline in the future" });
            return;
        }
        const response = await run(() =>
            placementApi.sendSelection(drive._id, { items: matched.map((row) => ({ applicationId: row.application._id, role: row.role, pay: row.pay })), respondBy: fromDateTimeInput(respondBy) })
        );
        if (response) onDone(response.data, response.message);
    };

    return (
        <div className="wiz stack-lg pl-wizard">
            <Stepper steps={SELECTION_STEPS} current={step} onStep={setStep} />
            <ApiErrorAlert error={error} />
            {step === 0 && (
                <FormSection title="Who was selected" description="Upload the company's final list. Each student is checked against the drive's finalists before anything is sent.">
                    <div className="stack">
                        <SheetPicker
                            fileName={sheet?.name}
                            columns={`Roll number or Email, Role, ${internship ? "Stipend (₹ a month)" : "CTC (LPA)"}. ${drive.offer.roles.length === 1 ? "Leave the role or pay empty to use the drive's own." : "Leave the pay empty to use the drive's own."}`}
                            sample={["selection-sample.csv", [["Roll number", "Role", internship ? "Stipend" : "CTC"], ["23CE001", drive.offer.roles[0] || "Software Engineer", internship ? "25000" : "12"]]]}
                            onFile={async (file) => {
                                const response = await placementApi.previewSelection(drive._id, file);
                                setSheet({ name: file.name, preview: response.data, key: Date.now() });
                                setError(null);
                            }}
                        />
                        {sheet && <SheetPreview key={sheet.key} preview={sheet.preview} detailsHead="Offer" details={(row) => `${row.role} · ${row.payLabel}`} />}
                    </div>
                </FormSection>
            )}
            {step === 1 && (
                <FormSection title="Send the offers" description="Selected students are emailed their offer and answer here.">
                    <div className="stack">
                        <Input label="Students must answer by" type="datetime-local" value={respondBy} min={toDateTimeInput(new Date())} onChange={(event) => setRespondBy(event.target.value)} hint="An offer that isn't answered by then is declined automatically" required />
                        <Review
                            rows={[
                                ["Offers", plural(matched.length, "student")],
                                ...(first && left > 0 ? [["Told they weren't selected", plural(left, "student")]] : []),
                                ...(sheet.preview.counts.unmatched + sheet.preview.counts.invalid > 0 ? [["Rows left out", String(sheet.preview.counts.unmatched + sheet.preview.counts.invalid)]] : [])
                            ]}
                        />
                    </div>
                </FormSection>
            )}
            <WizardNav
                current={step}
                total={SELECTION_STEPS.length}
                onBack={() => {
                    setError(null);
                    setStep(0);
                }}
                onNext={next}
                final={
                    <>
                        <Button variant="secondary" onClick={onCancel} disabled={pending}>
                            Cancel
                        </Button>
                        <Button onClick={send} loading={pending}>
                            <Send size={16} /> Send {plural(matched.length, "offer")}
                        </Button>
                    </>
                }
            />
        </div>
    );
};

// ---------------------------------------------------------------- The tab

const RoundCard = ({ drive, round, index, isLast, onEdit, onFinish }) => (
    <Card
        className={`recruit-round ${round.finished ? "is-done" : isLast ? "is-current" : ""}`}
        title={
            <h2 className="row recruit-round-title">
                <span className="recruit-round-num">{round.finished ? <Check size={16} strokeWidth={3} /> : index + 1}</span>
                <span className="grow">
                    {round.name}
                    <small>
                        <Users size={13} /> {plural(round.shortlistedCount, "student")} shortlisted
                    </small>
                </span>
            </h2>
        }
        actions={<Badge tone={round.finished ? "ink" : round.started ? "success" : "info"}>{round.finished ? "Finished" : round.started ? "Happening now" : "Scheduled"}</Badge>}
    >
        <div className="stack">
            <div className="recruit-round-when">
                <span className="pl-inline">
                    <Clock size={15} /> {formatEventDates(round.startAt, round.endAt)} · {formatEventTimes(round.startAt, round.endAt)}
                </span>
                {round.mode === "OFFLINE" ? (
                    <span className="pl-inline">
                        <MapPin size={15} /> {[round.venue?.name, round.venue?.location].filter(Boolean).join(", ")}
                    </span>
                ) : (
                    <a href={round.meetingLink} target="_blank" rel="noreferrer" className="pl-inline">
                        <Video size={15} /> Online <ExternalLink size={12} />
                    </a>
                )}
            </div>
            {round.instructions && <p className="small pre-line">{round.instructions}</p>}
            {drive.canManage && !round.finished && drive.status === "IN_ROUNDS" && (
                <div className="row">
                    {!round.started ? (
                        <Button variant="secondary" size="sm" onClick={() => onEdit(round)}>
                            <Pencil size={14} /> Change time or place
                        </Button>
                    ) : (
                        <Button variant="secondary" size="sm" onClick={() => onFinish(round)}>
                            <Flag size={14} /> Mark as finished
                        </Button>
                    )}
                    <span className="subtle small">{round.started ? `It finishes by itself at ${formatDateTime(round.endAt)}` : "Shortlisted students are told about every change"}</span>
                </div>
            )}
        </div>
    </Card>
);

/** What the coordinator can do next, in one line. */
const nextStep = (drive) => {
    const last = drive.rounds[drive.rounds.length - 1];
    if (drive.status === "COMPLETED") return null;
    if (["DRAFT", "PUBLISHED"].includes(drive.status)) return ["Rounds start after the deadline", `Applications are open until ${formatDateTime(drive.applyDeadline)}. Then upload the company's shortlist here.`];
    if (!drive.counts.total) return ["Nobody applied", "Complete the drive to close it."];
    if (drive.finalSelectionAt) {
        if (drive.counts.OFFERED) return ["Waiting for answers", `${plural(drive.counts.OFFERED, "offer")} still waiting. An offer nobody answers in time is declined automatically.`];
        return ["Offers are answered", "Offer the open places to other finalists, or complete the drive."];
    }
    if (last && !last.finished) return [`${last.name} is ${last.started ? "happening now" : "coming up"}`, "When it's finished, publish the next round or upload the final selection."];
    return last ? ["What comes next?", "Upload the shortlist for another round, or the final selection if this was the last one."] : ["Upload the first shortlist", "Send the exported applicants to the company, then upload the list they send back."];
};

export const SelectionPanel = ({ drive, onChange }) => {
    const toast = useToast();
    const [mode, setMode] = useState(null); // "round" | "selection"
    const [editing, setEditing] = useState(null);
    const [finishing, setFinishing] = useState(null);
    const [completing, setCompleting] = useState(false);
    const done = (next, message) => {
        onChange(next);
        toast.success(message);
        setMode(null);
    };
    const step = nextStep(drive);
    const canRound = drive.canPublishRound && drive.counts.total > 0;
    // Which button leads: another round while planned ones are left, otherwise the final selection.
    const moreRounds = !drive.rounds.length || drive.rounds.length < drive.plannedRounds.length;
    const waiting = (drive.counts.APPLIED || 0) + (drive.counts.SHORTLISTED || 0);

    if (mode === "round" && canRound) return <RoundWizard drive={drive} onDone={done} onCancel={() => setMode(null)} />;
    if (mode === "selection" && drive.canSelect) return <SelectionWizard drive={drive} onDone={done} onCancel={() => setMode(null)} />;

    return (
        <div className="stack">
            {drive.finalSelectionAt && (
                <Card title={<h2 className="row"><Trophy size={18} /> Final selection</h2>}>
                    <div className="stack-sm">
                        <StatStrip
                            items={[
                                { label: "accepted", value: drive.counts.ACCEPTED || 0 },
                                { label: "waiting", value: drive.counts.OFFERED || 0 },
                                { label: "declined", value: drive.counts.DECLINED || 0 }
                            ]}
                        />
                        <span className="subtle small">First offers sent {formatDateTime(drive.finalSelectionAt)}</span>
                    </div>
                </Card>
            )}
            {step && (
                <Card className="pl-next">
                    <div className="stack">
                        <div className="row pl-next-text">
                            <span className="pl-tick">
                                <ListChecks size={16} />
                            </span>
                            <div className="grow">
                                <strong>{step[0]}</strong>
                                <span className="subtle small pl-block">{step[1]}</span>
                            </div>
                        </div>
                        {drive.canManage && (canRound || drive.canSelect || drive.canComplete) && (
                            <div className="row">
                                {canRound && (
                                    <Button variant={moreRounds ? "primary" : "secondary"} onClick={() => setMode("round")}>
                                        <Plus size={16} /> {drive.rounds.length ? "Next round" : "Upload shortlist"}
                                    </Button>
                                )}
                                {drive.canSelect && (
                                    <Button variant={moreRounds || drive.finalSelectionAt ? "secondary" : "primary"} onClick={() => setMode("selection")}>
                                        <Trophy size={16} /> {drive.finalSelectionAt ? "Send more offers" : "Final selection"}
                                    </Button>
                                )}
                                {drive.canComplete && (
                                    <Button variant="secondary" onClick={() => setCompleting(true)}>
                                        <Flag size={16} /> Complete drive
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                </Card>
            )}
            {drive.rounds.length ? (
                [...drive.rounds]
                    .map((round, index) => ({ round, index }))
                    .reverse()
                    .map(({ round, index }) => <RoundCard key={round._id} drive={drive} round={round} index={index} isLast={index === drive.rounds.length - 1} onEdit={setEditing} onFinish={setFinishing} />)
            ) : (
                <Card>
                    <EmptyState icon={CalendarClock} title="No rounds yet" description={drive.plannedRounds.length ? `Planned: ${drive.plannedRounds.join(", ")}` : undefined} />
                </Card>
            )}
            {editing && <EditRound drive={drive} round={editing} onClose={() => setEditing(null)} onDone={done} />}
            <ConfirmDialog
                open={Boolean(finishing)}
                onClose={() => setFinishing(null)}
                onConfirm={async () => done((await placementApi.finishRound(drive._id, finishing._id)).data, "Round finished")}
                title={`Mark ${finishing?.name} as finished?`}
                description="You can then publish the next round or upload the final selection. Its venue is freed too."
                confirmLabel="Mark as finished"
            />
            <ConfirmDialog
                open={completing}
                onClose={() => setCompleting(false)}
                onConfirm={async () => done((await placementApi.completeDrive(drive._id)).data, "Drive completed")}
                title="Complete this drive?"
                description={waiting ? `${plural(waiting, "student")} still in the running will be told they weren't selected. No more rounds or offers after this.` : "No more rounds or offers after this."}
                confirmLabel="Complete drive"
                variant={waiting ? "danger" : "primary"}
            />
        </div>
    );
};
