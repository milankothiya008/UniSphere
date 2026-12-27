import { useRef, useState } from "react";
import { CheckCircle2, Copy, Download, FileSpreadsheet, HelpCircle, RefreshCw, XCircle } from "lucide-react";
import { ApiErrorAlert, Badge, Pagination, Tabs } from "../ui";
import { downloadCsv } from "../../lib/placement";
import { ReferredTag } from "./PlacementParts";

// A company's or the exam cell's sheet: choose it, see what every row matched, then go on.

const MAX_SHEET = 2 * 1024 * 1024;

/** The file chooser. `onFile(file)` returns a promise; its error shows here. `sample` is [filename, rows]. */
export const SheetPicker = ({ onFile, fileName, columns, sample }) => {
    const inputRef = useRef(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    const pick = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (!/\.(csv|xlsx)$/i.test(file.name)) {
            setError({ message: "Choose a CSV or Excel (.xlsx) file" });
            return;
        }
        if (file.size > MAX_SHEET) {
            setError({ message: "The sheet must be 2 MB or smaller" });
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await onFile(file);
        } catch (err) {
            setError(err);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="stack-sm">
            <input ref={inputRef} type="file" accept=".csv,.xlsx,text/csv" onChange={pick} hidden aria-label="Choose the sheet" />
            <button type="button" className="recruit-file-drop pl-drop" onClick={() => inputRef.current?.click()} disabled={busy}>
                {fileName ? <RefreshCw size={20} /> : <FileSpreadsheet size={20} />}
                <span>{busy ? "Checking the sheet…" : fileName ? `${fileName} — choose another sheet` : "Choose a CSV or Excel file"}</span>
            </button>
            <div className="row-between">
                <span className="subtle small">{columns}</span>
                {sample && (
                    <button type="button" className="link-button small pl-inline" onClick={() => downloadCsv(...sample)}>
                        <Download size={13} /> Sample sheet
                    </button>
                )}
            </div>
            <ApiErrorAlert error={error} />
        </div>
    );
};

const VIEWS = [
    { value: "MATCHED", label: "Matched", key: "matched", icon: CheckCircle2 },
    { value: "UNMATCHED", label: "Not matched", key: "unmatched", icon: XCircle },
    { value: "DUPLICATE", label: "Duplicates", key: "duplicates", icon: Copy },
    { value: "INVALID", label: "Can't be read", key: "invalid", icon: HelpCircle }
];
const PAGE = 50;

/** Every row of the sheet and what it matched. `details(row)` fills the last column of matched rows. */
export const SheetPreview = ({ preview, details, detailsHead = "Details" }) => {
    const shown = VIEWS.filter((view) => view.value === "MATCHED" || preview.counts[view.key] > 0);
    const [view, setView] = useState(() => (preview.counts.matched ? "MATCHED" : shown[1]?.value || "MATCHED"));
    const [page, setPage] = useState(1);
    const current = shown.some((item) => item.value === view) ? view : "MATCHED";
    const rows = preview.rows.filter((row) => row.status === current);
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE));
    const matched = current === "MATCHED";

    return (
        <div className="pl-preview">
            <Tabs
                tabs={shown.map((item) => ({ value: item.value, label: item.label, icon: item.icon, count: preview.counts[item.key] }))}
                value={current}
                onChange={(value) => {
                    setView(value);
                    setPage(1);
                }}
            />
            {rows.length ? (
                <div className="table-wrap">
                    <table className="table">
                        <thead>
                            <tr>
                                <th className="num">Row</th>
                                <th>In the sheet</th>
                                <th>Student</th>
                                <th>{matched ? detailsHead : "Why"}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.slice((page - 1) * PAGE, page * PAGE).map((row) => (
                                <tr key={row.line}>
                                    <td className="num">{row.line}</td>
                                    <td>{row.value || "—"}</td>
                                    <td>
                                        {row.application?.name || row.name || "—"} {row.application?.referral && <ReferredTag />}
                                    </td>
                                    <td>{matched ? details?.(row) || <Badge tone="success">Matched</Badge> : row.reason}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p className="subtle card-body">No rows matched a student. Check that the sheet has the right roll numbers or emails.</p>
            )}
            <Pagination meta={{ page, totalPages, total: rows.length }} onPage={setPage} />
        </div>
    );
};
