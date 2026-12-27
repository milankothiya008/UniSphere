import { useId, useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Card } from "../ui";

// Small charts for the placement report. One series each, so one colour and no legend; every number is also in
// the table view.

/** Round numbers for the axis: [0, half, top] where top is at or above the largest value. */
export const niceTicks = (max, whole = true) => {
    if (!max || max <= 0) return [0, 1];
    if (whole && max <= 4) return Array.from({ length: Math.ceil(max) + 1 }, (_, index) => index);
    const unit = 10 ** Math.floor(Math.log10(max));
    const top = [1, 2, 4, 5, 6, 8, 10].map((step) => step * unit).find((value) => value >= max);
    return [0, top / 2, top];
};

const Tooltip = ({ title, details }) => (
    <span className="chart-tooltip" role="presentation">
        <strong>{title}</strong>
        {details.map(([label, value]) => (
            <span key={label}>
                {label}: {value}
            </span>
        ))}
    </span>
);

/** Horizontal bars, longest first. rows: [{ key, label, value, text, details }]. */
export const BarChart = ({ rows, whole = true, label }) => {
    const [active, setActive] = useState(null);
    const ticks = niceTicks(Math.max(...rows.map((row) => row.value || 0)), whole);
    const top = ticks[ticks.length - 1];
    return (
        <ul className="pl-bars" aria-label={label}>
            {rows.map((row) => (
                <li key={row.key} tabIndex={0} className={active === row.key ? "is-active" : ""} onMouseEnter={() => setActive(row.key)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(row.key)} onBlur={() => setActive(null)} aria-label={`${row.label}: ${row.text}. ${row.details.map(([name, value]) => `${name} ${value}`).join(", ")}`}>
                    <span className="pl-bar-label" title={row.label}>
                        {row.label}
                    </span>
                    <span className="pl-bar-plot">
                        {ticks.map((tick) => (
                            <i key={tick} style={{ left: `${(tick / top) * 100}%` }} />
                        ))}
                        {row.value > 0 && <span className="pl-bar" style={{ width: `${(row.value / top) * 100}%` }} />}
                        <b style={{ left: `${((row.value || 0) / top) * 100}%` }}>{row.text}</b>
                    </span>
                    {active === row.key && <Tooltip title={row.label} details={row.details} />}
                </li>
            ))}
        </ul>
    );
};

/** Columns for a few points in time. */
export const ColumnChart = ({ rows, whole = true, label, format = String }) => {
    const [active, setActive] = useState(null);
    const ticks = niceTicks(Math.max(...rows.map((row) => row.value || 0)), whole);
    const top = ticks[ticks.length - 1];
    return (
        <div className="pl-columns" role="group" aria-label={label}>
            <div className="pl-columns-axis" aria-hidden="true">
                {ticks.map((tick) => (
                    <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>
                        {format(tick)}
                    </span>
                ))}
            </div>
            <ul>
                {ticks.map((tick) => (
                    <i key={tick} aria-hidden="true" style={{ bottom: `${(tick / top) * 100}%` }} />
                ))}
                {rows.map((row) => (
                    <li key={row.key} tabIndex={0} className={active === row.key ? "is-active" : ""} onMouseEnter={() => setActive(row.key)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(row.key)} onBlur={() => setActive(null)} aria-label={`${row.label}: ${row.text}. ${row.details.map(([name, value]) => `${name} ${value}`).join(", ")}`}>
                        <span className="pl-column-plot">
                            <b style={{ bottom: `${((row.value || 0) / top) * 100}%` }}>{row.text}</b>
                            {row.value > 0 && <span className="pl-column" style={{ height: `${(row.value / top) * 100}%` }} />}
                        </span>
                        <span className="pl-column-label">{row.label}</span>
                        {active === row.key && <Tooltip title={row.label} details={row.details} />}
                    </li>
                ))}
            </ul>
        </div>
    );
};

export const DataTable = ({ head, rows, numeric = [], className = "" }) => (
    <div className="table-wrap">
        <table className={`table ${className}`}>
            <thead>
                <tr>
                    {head.map((label, index) => (
                        <th key={label} className={numeric.includes(index) ? "num" : undefined}>
                            {label}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                        {row.map((cell, index) => (
                            <td key={index} className={numeric.includes(index) ? "num" : undefined}>
                                {cell ?? "—"}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

/** A chart with the same numbers one click away as a table. */
export const ChartCard = ({ title, subtitle, children, table }) => {
    const [asTable, setAsTable] = useState(false);
    const id = useId();
    return (
        <Card
            className="pl-chart-card"
            title={
                <div>
                    <h2 id={id}>{title}</h2>
                    <span className="subtle small">{subtitle}</span>
                </div>
            }
            actions={
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsTable(!asTable)} aria-pressed={asTable} aria-describedby={id}>
                    {asTable ? <BarChart3 size={15} /> : <Table2 size={15} />} {asTable ? "Chart" : "Table"}
                </button>
            }
            padded={false}
        >
            {asTable ? <DataTable {...table} /> : <div className="pl-chart">{children}</div>}
        </Card>
    );
};
