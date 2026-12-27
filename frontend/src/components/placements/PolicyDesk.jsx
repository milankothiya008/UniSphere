import { useEffect, useState } from "react";
import { Scale } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction, useApi } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { ApiErrorAlert, AsyncContent, Button, Card, Input, Segmented } from "../ui";
import { formatDateTime } from "../../lib/format";
import { formatPay, fromPayInput, nextAllowedPay, policyLabel, toPayInput } from "../../lib/placement";

const EXAMPLE = 600000;

/** When a placed student may still apply elsewhere: the CTC must beat theirs by a fixed amount or a percentage. */
export const PolicyDesk = ({ department, years }) => {
    const toast = useToast();
    const { data, loading, error, reload, setData } = useApi(() => placementApi.policy(department), [department]);
    const [year, setYear] = useState(years[0]);
    const [type, setType] = useState("PERCENT");
    const [value, setValue] = useState("");
    const { pending, error: saveError, setError, run } = useAction();

    // The newest version for the chosen year (the history is newest first).
    const saved = data?.history.find((version) => version.academicYear === year);
    // The form starts from that year's rule, or from the one in use when the year has none yet.
    useEffect(() => {
        if (!data) return;
        const start = data.history.find((version) => version.academicYear === year) || data.effective;
        setType(start?.thresholdType || "PERCENT");
        setValue(start ? (start.thresholdType === "PERCENT" ? String(start.thresholdValue) : toPayInput(start.thresholdValue, "PLACEMENT")) : "");
        setError(null);
    }, [data, year, setError]);

    const thresholdValue = type === "PERCENT" ? (value === "" ? null : Number(value)) : fromPayInput(value, "PLACEMENT");
    const valid = thresholdValue !== null && Number.isFinite(thresholdValue) && thresholdValue >= 0 && (type !== "PERCENT" || thresholdValue <= 500);
    const effective = data?.effective;
    const same = saved?.thresholdType === type && saved.thresholdValue === thresholdValue;

    const save = async (event) => {
        event.preventDefault();
        const response = await run(() => placementApi.savePolicy({ departmentCode: department, academicYear: year, thresholdType: type, thresholdValue }));
        if (response) {
            toast.success(`CTC rule for ${year} saved`);
            setData(response.data);
        }
    };

    return (
        <AsyncContent loading={loading && !data} error={error} onRetry={reload}>
            {data && (
                <div className="detail-layout">
                    <Card title={<h2 className="row"><Scale size={18} /> CTC rule</h2>}>
                        <form className="stack" onSubmit={save}>
                            <p className="subtle small">After a student accepts a placement, they can apply only to drives that pay this much more. Internships aren&apos;t limited.</p>
                            <Segmented label="Academic year" value={year} onChange={setYear} options={years.map((value) => ({ value, label: value }))} />
                            <Segmented
                                label="Kind of rule"
                                value={type}
                                onChange={(next) => {
                                    setType(next);
                                    setValue("");
                                    setError(null);
                                }}
                                options={[
                                    { value: "PERCENT", label: "Percentage" },
                                    { value: "FIXED", label: "Fixed amount" }
                                ]}
                            />
                            <Input
                                label={type === "PERCENT" ? "More than their current CTC by (%)" : "More than their current CTC by (₹ lakh)"}
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step={type === "PERCENT" ? "1" : "0.1"}
                                value={value}
                                onChange={(event) => setValue(event.target.value)}
                                placeholder={type === "PERCENT" ? "e.g. 20" : "e.g. 2"}
                                hint={valid ? `Placed at ${formatPay(EXAMPLE)}: can apply to ${formatPay(nextAllowedPay({ thresholdType: type, thresholdValue }, EXAMPLE))} or more` : undefined}
                                required
                            />
                            <ApiErrorAlert error={saveError} />
                            <div className="row pl-form-actions">
                                <Button type="submit" loading={pending} disabled={!valid || same}>
                                    Save rule
                                </Button>
                            </div>
                        </form>
                    </Card>
                    <div className="stack">
                        <Card title="In use now">
                            {effective ? (
                                <div className="stack-sm">
                                    <strong>{policyLabel(effective)}</strong>
                                    {effective.academicYear !== data.academicYear && <span className="subtle small">Carried over from {effective.academicYear}. Save it to confirm it for this year.</span>}
                                </div>
                            ) : (
                                <span className="subtle small">No rule yet: placed students can apply to every drive.</span>
                            )}
                        </Card>
                        {data.history.length > 0 && (
                            <Card title="History" padded={false}>
                                <ul className="list-rows">
                                    {data.history.map((version) => (
                                        <li key={version._id} className="list-row">
                                            <span className="grow">
                                                <span className="title">{policyLabel(version)}</span>
                                                <span className="subtle small pl-block">
                                                    {[version.academicYear, `version ${version.version}`, version.setBy?.name || version.setBy, formatDateTime(version.createdAt)].filter(Boolean).join(" · ")}
                                                </span>
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </Card>
                        )}
                    </div>
                </div>
            )}
        </AsyncContent>
    );
};
