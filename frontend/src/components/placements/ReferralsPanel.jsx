import { useState } from "react";
import { Check, UserRoundCheck, UserRoundPlus } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { AsyncContent, Avatar, Badge, Button, Card, ConfirmDialog, EmptyState, UserPicker } from "../ui";
import { batchLabel, timeAgo } from "../../lib/format";
import { ReferralBadge } from "./PlacementParts";

/** Referral requests for a drive, and referring a student directly. */
export const ReferralsPanel = ({ drive, onChanged }) => {
    const toast = useToast();
    const { data, loading, error, reload, setData } = useApi(() => placementApi.referrals(drive._id), [drive._id, drive.status, drive.referralsAllowed]);
    const [busy, setBusy] = useState(null);
    const [declining, setDeclining] = useState(null);
    const [chosen, setChosen] = useState(null);
    const deciding = drive.canManage && drive.status === "PUBLISHED" && drive.referralsAllowed;

    const saved = (response, message) => {
        setData(response.data);
        toast.success(message);
        onChanged?.();
    };
    const approve = async (referral) => {
        setBusy(referral._id);
        try {
            saved(await placementApi.approveReferral(referral._id), `${referral.student.name} can now apply`);
        } catch (err) {
            toast.error(err);
            reload({ silent: true });
        } finally {
            setBusy(null);
        }
    };

    return (
        <div className="stack">
            {deciding && (
                <Card title={<h2 className="row"><UserRoundPlus size={18} /> Refer a student yourself</h2>}>
                    <UserPicker
                        label="Student"
                        hint="They can apply even though they don't meet every requirement"
                        placeholder="Search by name or roll number"
                        source={(term) =>
                            placementApi.findStudents(drive._id, term).then((response) => response.data.map((student) => ({ ...student, email: `${student.rollNumber}${student.problem ? ` · ${student.problem}` : ""}` })))
                        }
                        onSelect={(student) => (student.problem ? toast.error(`${student.name} ${student.problem}`) : setChosen(student))}
                    />
                </Card>
            )}
            <Card title="Referral requests" padded={false}>
                <AsyncContent
                    loading={loading && !data}
                    error={error}
                    onRetry={reload}
                    isEmpty={!data?.length}
                    empty={<EmptyState icon={UserRoundCheck} title="No referral requests" description={drive.referralsAllowed ? "Students who miss a requirement can ask for one from the drive's page." : "Referrals are off for this drive."} />}
                >
                    <ul className="recruit-open-list">
                        {data?.map((referral) => (
                            <li key={referral._id} className="pl-referral">
                                <Avatar name={referral.student.name} src={referral.student.avatar} size="sm" />
                                <div className="grow stack-sm">
                                    <div>
                                        <strong>{referral.student.name}</strong>
                                        <span className="subtle small pl-block">
                                            {referral.student.rollNumber} · Batch {batchLabel(referral.student.batchCode)} · {referral.direct ? "referred" : "asked"} {timeAgo(referral.requestedAt)}
                                        </span>
                                    </div>
                                    {referral.reason && <p className="small pre-line">{referral.reason}</p>}
                                    {referral.problems.length > 0 && (
                                        <span className="row pl-tags">
                                            {referral.problems.map((problem) => (
                                                <Badge key={problem} tone="warning">
                                                    {problem}
                                                </Badge>
                                            ))}
                                        </span>
                                    )}
                                    {referral.status !== "PENDING" && (
                                        <span className="subtle small">
                                            {referral.status === "CLOSED" ? "Closed before a decision" : `${referral.status === "APPROVED" ? "Approved" : "Declined"}${referral.decidedBy ? ` by ${referral.decidedBy}` : ""}`}
                                            {referral.status === "APPROVED" && (referral.applied ? " · has applied" : " · hasn't applied yet")}
                                        </span>
                                    )}
                                </div>
                                {referral.status === "PENDING" && deciding ? (
                                    <span className="row">
                                        <Button size="sm" variant="success" onClick={() => approve(referral)} loading={busy === referral._id} disabled={Boolean(busy)}>
                                            <Check size={14} /> Approve
                                        </Button>
                                        <Button size="sm" variant="secondary" onClick={() => setDeclining(referral)} disabled={Boolean(busy)}>
                                            Decline
                                        </Button>
                                    </span>
                                ) : (
                                    <ReferralBadge status={referral.status} />
                                )}
                            </li>
                        ))}
                    </ul>
                </AsyncContent>
            </Card>
            <ConfirmDialog
                open={Boolean(declining)}
                onClose={() => setDeclining(null)}
                onConfirm={async () => saved(await placementApi.declineReferral(declining._id), "Referral declined")}
                title={`Decline ${declining?.student.name}'s referral?`}
                description="This is final: they can't ask again for this drive."
                confirmLabel="Decline"
                variant="danger"
            />
            <ConfirmDialog
                open={Boolean(chosen)}
                onClose={() => setChosen(null)}
                onConfirm={async () => saved(await placementApi.refer(drive._id, chosen._id), `${chosen.name} can now apply`)}
                title={`Refer ${chosen?.name}?`}
                description={chosen?.reasons?.length ? `Requirements they miss: ${chosen.reasons.join(" · ")}` : undefined}
                confirmLabel="Refer student"
            />
        </div>
    );
};
