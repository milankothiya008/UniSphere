import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Check, CheckCircle2, ExternalLink, FileText, Gift, Info, MapPin, Pencil, Plus, Send, Trash2, UserRoundCheck, Video, X } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction, useApi } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { Alert, ApiErrorAlert, AsyncContent, Badge, Button, Card, ConfirmDialog, Field, Modal } from "../ui";
import { QuestionFields, answersMap, missingAnswer, toAnswers } from "../forms/QuestionFields";
import { formatDateTime, formatEventDates, formatEventTimes, plural } from "../../lib/format";
import { outcomeText } from "../../lib/placement";
import { ApplicationStatusBadge, EligibilityBadge, FileLink, PdfUpload, ReferralBadge, ReferredTag } from "./PlacementParts";
import { DriveAbout, DriveCriteria, DriveHead } from "./DriveDetails";
import { ResumeFields } from "./StudentRecords";

// ---------------------------------------------------------------- Applying

/** Choose a resume and answer the drive's questions; also edits an application before the deadline. */
const ApplyDialog = ({ open, drive, onClose, onSaved }) => {
    const toast = useToast();
    const existing = drive.application;
    const resumes = useApi(() => placementApi.resumes(), [open], { enabled: open });
    const [resumeId, setResumeId] = useState("");
    const [answers, setAnswers] = useState({});
    const [adding, setAdding] = useState(false);
    const { pending, error, setError, run } = useAction();
    const items = resumes.data?.items || [];
    // The resume sent earlier may have been removed from the library since; keeping it is still fine.
    const keepsOld = existing && !items.some((resume) => resume._id === existing.resume._id);

    useEffect(() => {
        if (!open) return;
        setResumeId(existing?.resume._id || "");
        setAnswers(answersMap(existing?.answers));
        setAdding(false);
        setError(null);
        // Only when the dialog opens: a refresh behind it must not wipe what's being typed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const submit = async (event) => {
        event.preventDefault();
        if (!resumeId) {
            setError({ message: "Choose a resume" });
            return;
        }
        const missing = missingAnswer(drive.questions, answers);
        if (missing) {
            setError({ message: `Answer "${missing.label}"` });
            return;
        }
        const body = { answers: toAnswers(drive.questions, answers) };
        const response = await run(() => (existing ? placementApi.updateApplication(drive._id, { ...body, ...(keepsOld && resumeId === existing.resume._id ? {} : { resumeId }) }) : placementApi.apply(drive._id, { ...body, resumeId })));
        if (response) {
            toast.success(existing ? "Application updated" : "Applied — check your email for the confirmation");
            onSaved(response.data);
            onClose();
        }
    };

    const choices = [...(keepsOld ? [{ _id: existing.resume._id, label: `${existing.resume.label} (sent earlier)` }] : []), ...items];

    return (
        <Modal open={open} onClose={pending ? undefined : onClose} title={existing ? "Edit your application" : `Apply to ${drive.company.name}`} size="lg">
            <form className="stack" onSubmit={submit} noValidate>
                <AsyncContent loading={resumes.loading && !resumes.data} error={resumes.error} onRetry={resumes.reload}>
                    <Field label="Resume to send" required>
                        <div className="choice-list" role="radiogroup" aria-label="Resume to send">
                            {choices.map((resume) => (
                                <label key={resume._id} className={`choice ${resumeId === resume._id ? "is-on" : ""}`}>
                                    <input type="radio" name="resume" checked={resumeId === resume._id} onChange={() => setResumeId(resume._id)} />
                                    <FileText size={16} />
                                    <span className="grow">{resume.label}</span>
                                    {resume.file && (
                                        <a href={resume.file.url} target="_blank" rel="noreferrer" className="small pl-inline" onClick={(event) => event.stopPropagation()}>
                                            View <ExternalLink size={12} />
                                        </a>
                                    )}
                                </label>
                            ))}
                            {!choices.length && !adding && <span className="subtle small">Your resume library is empty. Add one to apply.</span>}
                        </div>
                    </Field>
                    {adding ? (
                        <div className="pl-panel">
                            <ResumeFields
                                onCancel={() => setAdding(false)}
                                onSaved={(list) => {
                                    const known = new Set(items.map((resume) => resume._id));
                                    const added = list.find((resume) => !known.has(resume._id));
                                    resumes.setData((current) => ({ ...current, items: list }));
                                    if (added) setResumeId(added._id);
                                    setAdding(false);
                                }}
                            />
                        </div>
                    ) : (
                        items.length < 10 && (
                            <button type="button" className="link-button pl-inline pl-start" onClick={() => setAdding(true)}>
                                <Plus size={14} /> Add a new resume
                            </button>
                        )
                    )}
                    {drive.questions.length > 0 && (
                        <div className="form-group">
                            <h3 className="form-group-title">Questions from the company</h3>
                            <QuestionFields questions={drive.questions} values={answers} onChange={setAnswers} idPrefix="placement" />
                        </div>
                    )}
                </AsyncContent>
                <p className="subtle small pl-inline">
                    <Info size={13} /> Your name, roll number and verified marks are sent with it. You can change or withdraw it until {formatDateTime(drive.applyDeadline)}.
                </p>
                <ApiErrorAlert error={error} />
                <div className="row pl-form-actions">
                    <Button variant="secondary" onClick={onClose} disabled={pending}>
                        Cancel
                    </Button>
                    <Button type="submit" loading={pending} disabled={adding || !resumes.data}>
                        <Send size={16} /> {existing ? "Save changes" : "Submit application"}
                    </Button>
                </div>
            </form>
        </Modal>
    );
};

// ---------------------------------------------------------------- Where the student stands

const Standing = ({ drive, onApply, onReferral }) => {
    const { eligibility, referral, open } = drive;
    if (drive.application) return null;
    if (!open) {
        return (
            <Card title="Applications are closed">
                <p className="subtle">You didn&apos;t apply to this drive.</p>
            </Card>
        );
    }
    return (
        <Card className="pl-standing">
            <div className="stack">
                <div>
                    <EligibilityBadge status={eligibility.status} />
                </div>
                {eligibility.reasons.length > 0 && (
                    <ul className="pl-reasons">
                        {eligibility.reasons.map((reason) => (
                            <li key={reason}>
                                {eligibility.status === "REFERRED" ? <Info size={14} /> : <X size={14} />} {reason}
                            </li>
                        ))}
                    </ul>
                )}
                {eligibility.status === "REFERRED" && <p className="small subtle">The placement coordinator referred you, so you can apply anyway.</p>}
                {eligibility.needsProfile && (
                    <Link to="/placements?tab=profile" className="btn btn-secondary btn-block">
                        Open your academic profile
                    </Link>
                )}
                {drive.canApply && (
                    <Button size="lg" block onClick={onApply}>
                        <Send size={17} /> Apply now
                    </Button>
                )}
                {drive.canRequestReferral && (
                    <>
                        <p className="small subtle">This drive takes referrals. Tell the coordinator why you should be considered.</p>
                        <Button variant="secondary" block onClick={onReferral}>
                            <UserRoundCheck size={16} /> Ask for a referral
                        </Button>
                    </>
                )}
                {referral && referral.status !== "APPROVED" && (
                    <div className="pl-panel stack-sm">
                        <div className="row-between">
                            <strong className="small">Your referral request</strong>
                            <ReferralBadge status={referral.status} />
                        </div>
                        {referral.reason && <p className="small pre-line">{referral.reason}</p>}
                        {referral.status === "PENDING" && <span className="subtle small">You&apos;ll be notified when the coordinator decides.</span>}
                        {referral.status === "DECLINED" && <span className="subtle small">The coordinator&apos;s decision is final for this drive.</span>}
                        {referral.status === "CLOSED" && <span className="subtle small">Referrals were turned off before it was decided.</span>}
                    </div>
                )}
            </div>
        </Card>
    );
};

const OfferCard = ({ drive, onSaved }) => {
    const toast = useToast();
    const { application } = drive;
    const [letter, setLetter] = useState(null);
    const [dialog, setDialog] = useState(null);
    const { offer } = application;
    return (
        <Card className="pl-offer" title={<h2 className="row"><Gift size={18} /> You&apos;ve been selected!</h2>}>
            <div className="stack">
                <p className="pl-offer-line">
                    <strong>{offer.role}</strong> at {drive.company.name} · <strong>{offer.payLabel}</strong>
                </p>
                <span className="recruit-next is-good">
                    <CalendarClock size={14} /> Answer by {formatDateTime(offer.respondBy)}
                </span>
                <PdfUpload label="Offer letter (optional)" hint="You can also add it after accepting" value={letter} onChange={setLetter} ticket={{ purpose: "OFFER_LETTER", application: application._id }} />
                <div className="row">
                    <Button variant="success" onClick={() => setDialog("accept")}>
                        <Check size={16} /> Accept offer
                    </Button>
                    <Button variant="secondary" onClick={() => setDialog("decline")}>
                        Decline
                    </Button>
                </div>
            </div>
            <ConfirmDialog
                open={dialog !== null}
                onClose={() => setDialog(null)}
                onConfirm={async () => {
                    const accepted = dialog === "accept";
                    const response = accepted ? await placementApi.acceptOffer(application._id, letter) : await placementApi.declineOffer(application._id);
                    toast.success(accepted ? "Offer accepted — congratulations!" : "Offer declined");
                    onSaved(response.data);
                }}
                title={dialog === "accept" ? `Accept the offer from ${drive.company.name}?` : `Decline the offer from ${drive.company.name}?`}
                description={
                    dialog === "accept"
                        ? drive.type === "PLACEMENT"
                            ? "This is final. After this, your department's CTC rule decides which placement drives you can still apply to."
                            : "This is final. An internship doesn't stop you from applying to placement drives."
                        : "This is final — the offer can't be taken back afterwards."
                }
                confirmLabel={dialog === "accept" ? "Accept offer" : "Decline offer"}
                variant={dialog === "accept" ? "success" : "danger"}
            />
        </Card>
    );
};

const ApplicationCard = ({ drive, onEdit, onSaved }) => {
    const toast = useToast();
    const { application } = drive;
    const [withdrawing, setWithdrawing] = useState(false);
    const flagged = application.flag && !application.flag.resolvedAt;
    const outcome = outcomeText(application);
    const answered = drive.questions
        .map((question) => ({ question, answer: application.answers?.find((item) => String(item.question) === String(question._id)) }))
        .filter(({ answer }) => answer && (answer.text || answer.choices?.length));

    return (
        <Card
            title="Your application"
            actions={
                <>
                    {application.referral && <ReferredTag />}
                    <ApplicationStatusBadge status={application.status} />
                </>
            }
        >
            <div className="stack">
                {flagged && (
                    <Alert type="warning" title="The coordinator asked for a correction">
                        <span className="pre-line">{application.flag.note}</span>
                        <span className="pl-block small">Fix it by {formatDateTime(application.flag.fixBy)}.</span>
                    </Alert>
                )}
                {application.flag?.resolvedAt && application.status === "APPLIED" && (
                    <span className="recruit-next is-good">
                        <CheckCircle2 size={14} /> You answered the coordinator&apos;s correction request
                    </span>
                )}
                {application.status === "ACCEPTED" && (
                    <div className="recruit-celebrate">
                        <Gift size={24} />
                        <div>
                            <strong>
                                {application.offer.role} at {drive.company.name}
                            </strong>
                            <span>
                                {application.offer.payLabel} · {outcome}
                            </span>
                        </div>
                    </div>
                )}
                {outcome && application.status !== "ACCEPTED" && <p className="subtle">{outcome}.</p>}
                <div className="stack-sm">
                    <span className="subtle small">Resume sent</span>
                    <FileLink file={application.resume.file} label={application.resume.label} />
                </div>
                {answered.length > 0 && (
                    <dl className="pl-answers">
                        {answered.map(({ question, answer }) => (
                            <div key={question._id}>
                                <dt>{question.label}</dt>
                                <dd className="pre-line">{answer.choices?.length ? answer.choices.join(", ") : answer.text}</dd>
                            </div>
                        ))}
                    </dl>
                )}
                {application.status === "ACCEPTED" && (
                    <PdfUpload
                        label="Offer letter"
                        hint="Only you and your placement coordinators can see it"
                        value={application.offerLetter}
                        removable={false}
                        ticket={{ purpose: "OFFER_LETTER", application: application._id }}
                        onChange={async (media) => {
                            try {
                                const response = await placementApi.saveOfferLetter(application._id, media);
                                toast.success("Offer letter saved");
                                onSaved(response.data);
                            } catch (error) {
                                toast.error(error);
                            }
                        }}
                    />
                )}
                {application.canEdit ? (
                    <div className="row-between">
                        <span className="subtle small">You can change it until {formatDateTime(drive.applyDeadline)}</span>
                        <span className="row">
                            <Button variant={flagged ? "primary" : "secondary"} size="sm" onClick={onEdit}>
                                <Pencil size={14} /> {flagged ? "Correct it" : "Edit"}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setWithdrawing(true)}>
                                <Trash2 size={14} /> Withdraw
                            </Button>
                        </span>
                    </div>
                ) : (
                    application.status === "APPLIED" && <span className="subtle small">Applications are closed and yours is locked. You&apos;ll be notified about the shortlist.</span>
                )}
            </div>
            <ConfirmDialog
                open={withdrawing}
                onClose={() => setWithdrawing(false)}
                onConfirm={async () => {
                    const response = await placementApi.withdraw(drive._id);
                    toast.success("Application withdrawn");
                    onSaved(response.data);
                }}
                title="Withdraw your application?"
                description="You can apply again until the deadline."
                confirmLabel="Withdraw"
                variant="danger"
            />
        </Card>
    );
};

const Rounds = ({ rounds, applied }) =>
    rounds.length ? (
        <Card title="Rounds">
            <ol className="recruit-timeline">
                {rounds.map((round) => {
                    const mine = round.result === "SHORTLISTED";
                    const state = round.result === "NOT_SHORTLISTED" ? "is-out" : mine && round.finished ? "is-done" : mine ? "is-current" : "is-next";
                    return (
                        <li key={round._id} className={state}>
                            <span className="recruit-timeline-dot">{state === "is-done" ? <Check size={13} strokeWidth={3} /> : state === "is-out" ? <X size={13} strokeWidth={3} /> : null}</span>
                            <div className="stack-sm grow">
                                <div className="row">
                                    <strong>{round.name}</strong>
                                    {mine && <Badge tone="success">You&apos;re shortlisted</Badge>}
                                    {round.result === "NOT_SHORTLISTED" && <Badge>Not shortlisted</Badge>}
                                </div>
                                <span className="subtle small">
                                    {formatEventDates(round.startAt, round.endAt)} · {formatEventTimes(round.startAt, round.endAt)}
                                </span>
                                {mine && !round.finished && (
                                    <>
                                        {round.mode === "OFFLINE" ? (
                                            <span className="small pl-inline">
                                                <MapPin size={14} /> {[round.venue?.name, round.venue?.location].filter(Boolean).join(", ")}
                                            </span>
                                        ) : (
                                            <a href={round.meetingLink} target="_blank" rel="noreferrer" className="small pl-inline">
                                                <Video size={14} /> Join online <ExternalLink size={12} />
                                            </a>
                                        )}
                                        {round.instructions && <p className="small pre-line pl-panel">{round.instructions}</p>}
                                    </>
                                )}
                            </div>
                        </li>
                    );
                })}
            </ol>
            {!applied && <p className="subtle small pl-top">Only applicants see where a round is held.</p>}
        </Card>
    ) : null;

const ReferralDialog = ({ open, drive, onClose, onDone }) => {
    const toast = useToast();
    return (
        <ConfirmDialog
            open={open}
            onClose={onClose}
            onConfirm={async (reason) => {
                await placementApi.requestReferral(drive._id, reason);
                toast.success("Referral requested");
                onDone();
            }}
            title="Ask for a referral"
            description={`You don't meet ${plural(drive.eligibility.reasons.length, "requirement", "requirements")} of this drive. If the coordinator agrees, you can still apply. Their decision is final.`}
            confirmLabel="Send request"
            reasonLabel="Why should you be referred?"
            reasonPlaceholder="Projects, internships or skills that fit this role"
            reasonRequired
            minReasonLength={10}
        />
    );
};

/** A drive as a student sees it. `onChange(drive)` replaces it; `reload` fetches it again. */
export const StudentDrive = ({ drive, onChange, reload }) => {
    const [dialog, setDialog] = useState(null); // "apply" | "referral"
    const { application } = drive;
    return (
        <div className="stack-lg">
            <DriveHead drive={drive} />
            <div className={`detail-layout pl-drive ${application ? "" : "is-action-first"}`}>
                <div className="stack">
                    {application?.status === "OFFERED" && <OfferCard drive={drive} onSaved={onChange} />}
                    {application && <ApplicationCard drive={drive} onEdit={() => setDialog("apply")} onSaved={onChange} />}
                    <Rounds rounds={drive.rounds} applied={Boolean(application)} />
                    <DriveAbout drive={drive} />
                </div>
                <aside className="stack">
                    <Standing drive={drive} onApply={() => setDialog("apply")} onReferral={() => setDialog("referral")} />
                    <DriveCriteria drive={drive} />
                </aside>
            </div>
            <ApplyDialog open={dialog === "apply"} drive={drive} onClose={() => setDialog(null)} onSaved={onChange} />
            <ReferralDialog open={dialog === "referral"} drive={drive} onClose={() => setDialog(null)} onDone={() => reload({ silent: true })} />
        </div>
    );
};
