import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Copy, History } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useDebounce } from "../../hooks/useDebounce";
import { useToast } from "../../context/ToastContext";
import { AsyncContent, Avatar, Button, EmptyState, Modal, SearchInput } from "../ui";
import { typeLabel } from "../../lib/placement";
import { batchLabel } from "../../lib/format";

/** Start a new draft from a past drive: the department's own, or another department's for the same company. */
export const CopyDriveDialog = ({ open, onClose, departmentCode }) => {
    const navigate = useNavigate();
    const toast = useToast();
    const [search, setSearch] = useState("");
    const [busy, setBusy] = useState(null);
    const company = useDebounce(search.trim(), 300);
    const { data, loading, error, reload } = useApi(() => placementApi.templates({ department: departmentCode, company }), [open, departmentCode, company], { enabled: open });
    useEffect(() => {
        if (open) setSearch("");
    }, [open]);

    const copy = async (drive) => {
        setBusy(drive._id);
        try {
            const response = await placementApi.copyDrive(drive._id, { departmentCode, company: drive.company.name });
            toast.success("Copied as a draft. Check each section before publishing.");
            navigate(`/placements/drives/${response.data._id}`);
        } catch (err) {
            toast.error(err);
        } finally {
            setBusy(null);
        }
    };

    const group = (title, drives) =>
        drives?.length > 0 && (
            <div>
                <h3 className="form-group-title">{title}</h3>
                <ul className="list-rows">
                    {drives.map((drive) => (
                        <li key={drive._id} className="list-row">
                            <Avatar name={drive.company.name} src={drive.company.logo} size="sm" square />
                            <span className="grow">
                                <span className="title">{drive.company.name}</span>
                                <span className="subtle small pl-block">
                                    {[typeLabel(drive.type), drive.roles.join(", "), drive.payLabel, drive.batch && `Batch ${batchLabel(drive.batch)}`, drive.academicYear, drive.departmentCode].filter(Boolean).join(" · ")}
                                </span>
                            </span>
                            <Button size="sm" variant="secondary" onClick={() => copy(drive)} loading={busy === drive._id} disabled={Boolean(busy)}>
                                <Copy size={14} /> Use
                            </Button>
                        </li>
                    ))}
                </ul>
            </div>
        );

    return (
        <Modal open={open} onClose={busy ? undefined : onClose} title="Reuse a past drive" size="lg">
            <div className="stack">
                <SearchInput value={search} onChange={setSearch} placeholder="Company name" />
                <AsyncContent
                    loading={loading && !data}
                    error={error}
                    onRetry={reload}
                    isEmpty={data && !data.own.length && !data.others.length}
                    empty={<EmptyState icon={History} title={company ? "No past drives for this company" : "No past drives yet"} description={company ? "Type the company's full name to find another department's drive." : "Drives appear here once they've been published."} />}
                >
                    {group(`${departmentCode} drives`, data?.own)}
                    {group("Other departments, same company", data?.others)}
                </AsyncContent>
            </div>
        </Modal>
    );
};
