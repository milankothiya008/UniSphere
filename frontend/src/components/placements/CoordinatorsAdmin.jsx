import { useState } from "react";
import { UserMinus, UserRoundCog } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { AsyncContent, Avatar, Badge, Button, Card, ConfirmDialog, EmptyState, UserPicker } from "../ui";
import { formatDate } from "../../lib/format";

/** The admin chooses which faculty run placements for each department. */
export const CoordinatorsAdmin = () => {
    const toast = useToast();
    const { data, loading, error, reload, setData } = useApi(() => placementApi.coordinators(), []);
    const [removing, setRemoving] = useState(null);

    const assign = async (department, user) => {
        try {
            const response = await placementApi.assignCoordinators(department.code, [user._id]);
            setData(response.data);
            toast.success(`${user.name} now coordinates ${department.code} placements`);
        } catch (err) {
            toast.error(err);
        }
    };

    return (
        <AsyncContent loading={loading && !data} error={error} onRetry={reload} isEmpty={data && !data.length} empty={<EmptyState icon={UserRoundCog} title="No departments yet" description="Add departments under Admin first." />}>
            <div className="pl-coordinators">
                {data?.map((department) => (
                    <Card key={department.code} title={`${department.name} (${department.code})`} actions={!department.isActive ? <Badge>Inactive</Badge> : !department.coordinators.length && <Badge tone="warning">No coordinator</Badge>}>
                        <div className="stack">
                            {department.coordinators.length > 0 && (
                                <ul className="pl-people">
                                    {department.coordinators.map((coordinator) => (
                                        <li key={coordinator._id}>
                                            <Avatar name={coordinator.user.name} src={coordinator.user.avatar} size="sm" />
                                            <span className="grow">
                                                <strong>{coordinator.user.name}</strong>
                                                <span className="subtle small pl-block">
                                                    {coordinator.user.email} · since {formatDate(coordinator.assignedAt)}
                                                </span>
                                            </span>
                                            <Button variant="ghost" size="sm" onClick={() => setRemoving({ ...coordinator, department })} aria-label={`Remove ${coordinator.user.name} from ${department.code}`}>
                                                <UserMinus size={15} />
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {department.isActive && (
                                <UserPicker accountType="FACULTY" exclude={department.coordinators.map((coordinator) => coordinator.user._id)} placeholder={`Add a faculty member to ${department.code}`} onSelect={(user) => assign(department, user)} />
                            )}
                        </div>
                    </Card>
                ))}
            </div>
            <ConfirmDialog
                open={Boolean(removing)}
                onClose={() => setRemoving(null)}
                onConfirm={async () => {
                    const response = await placementApi.removeCoordinator(removing._id);
                    setData(response.data);
                    toast.success("Coordinator removed");
                }}
                title={`Remove ${removing?.user.name}?`}
                description={removing?.department.coordinators.length === 1 ? `${removing.department.code} will have no placement coordinator until you add another.` : `They won't be able to run ${removing?.department.code} drives any more.`}
                confirmLabel="Remove"
                variant="danger"
            />
        </AsyncContent>
    );
};
