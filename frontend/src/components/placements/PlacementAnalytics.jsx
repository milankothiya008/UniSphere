import { useState } from "react";
import { BarChart3, Download, FileSpreadsheet, FileText } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useQueryState } from "../../hooks/useQueryState";
import { useToast } from "../../context/ToastContext";
import { ActionMenu, AsyncContent, Button, Card, EmptyState, Pagination, Segmented, Select, StatTile } from "../ui";
import { batchLabel, formatDate, plural } from "../../lib/format";
import { formatPay, isInternship } from "../../lib/placement";
import { BarChart, ChartCard, ColumnChart, DataTable } from "./PlacementCharts";
import { ReferredTag } from "./PlacementParts";

const TOP = 10;
const PAGE = 25;
const percent = (value) => (value === null || value === undefined ? "—" : `${value}%`);

/** Who got which job: staff only, a page at a time. */
const Students = ({ rows, pay, showDepartment }) => {
    const [page, setPage] = useState(1);
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE));
    const current = Math.min(page, totalPages);
    return (
        <Card title="Accepted offers" padded={false}>
            <DataTable
                head={["Student", "Roll number", ...(showDepartment ? ["Department"] : []), "Batch", "Company", "Role", "Pay", "Accepted"]}
                numeric={[showDepartment ? 6 : 5]}
                rows={rows.slice((current - 1) * PAGE, current * PAGE).map((row) => [
                    <>
                        {row.name} {row.referral && <ReferredTag />}
                    </>,
                    row.rollNumber || "—",
                    ...(showDepartment ? [row.departmentCode] : []),
                    row.batch,
                    row.company,
                    row.role,
                    pay(row.pay),
                    formatDate(row.acceptedAt)
                ])}
            />
            <div className="pl-pages">
                <Pagination meta={{ page: current, totalPages, total: rows.length }} onPage={setPage} />
            </div>
        </Card>
    );
};

const Matrix = ({ data }) => (
    <Card title="Companies by department" padded={false}>
        <DataTable
            className={data.byDepartment.length <= 4 ? "pl-matrix" : ""}
            head={["Company", ...data.byDepartment.map((row) => row.code), "Total"]}
            numeric={data.byDepartment.map((_, index) => index + 1).concat(data.byDepartment.length + 1)}
            rows={data.companyMatrix.map((row) => [row.name, ...data.byDepartment.map(({ code }) => (row.departments[code] ? row.departments[code].placed : "·")), <b key="total">{row.placed}</b>])}
        />
        <p className="subtle small card-body">Students with an accepted offer. A dot means the company didn&apos;t hold a drive there.</p>
    </Card>
);

/** The numbers for a department (or the whole university for the admin), with the same filters in the exports. */
export const PlacementAnalytics = ({ department, departments }) => {
    const toast = useToast();
    const [filters, setFilters] = useQueryState({ type: "PLACEMENT", year: "", batch: "", company: "", role: "" });
    const [exporting, setExporting] = useState(false);
    const query = { department, ...filters };
    const { data, loading, error, reload } = useApi(() => placementApi.analytics(query), [department, ...Object.values(filters)]);
    const internship = isInternship(filters.type);
    const placedWord = internship ? "Interns" : "Placed";
    const payWord = internship ? "stipend" : "CTC";

    const save = async (format) => {
        setExporting(true);
        try {
            await placementApi.exportAnalytics(format, query);
        } catch (err) {
            toast.error(err);
        } finally {
            setExporting(false);
        }
    };

    const pay = (value) => formatPay(value, filters.type);
    const payHeads = [`Highest ${payWord}`, `Average ${payWord}`, `Median ${payWord}`];
    const pays = (row) => [pay(row.highest), pay(row.average), pay(row.median)];
    const payDetails = (row) => (row.highest === null || row.highest === undefined ? [] : payHeads.map((head, index) => [head, pays(row)[index]]));
    const { summary, options } = data || {};
    const staff = data && data.viewer !== "STUDENT";

    /** Bars of students per group; the table has every row. */
    const people = (rows, nameOf) =>
        rows.slice(0, TOP).map((row) => ({ key: row.key || row.name, label: nameOf(row), value: row.placed, text: String(row.placed), details: [[placedWord, row.placed], ...(row.offers !== undefined ? [["Offers", row.offers]] : []), ...payDetails(row)] }));
    const rates = (rows, nameOf) =>
        rows.map((row) => ({ key: row.batch || row.code || row.year, label: nameOf(row), value: row.percent || 0, text: percent(row.percent), details: [[placedWord, `${row.placed} of ${row.students}`], ["Offers", row.offers], ...payDetails(row)] }));
    const topNote = (rows) => (rows.length > TOP ? `Top ${TOP} of ${rows.length} — the table has them all` : internship ? "Students with an internship" : "Students placed");

    return (
        <div className="stack">
            <div className="pl-toolbar pl-report-bar">
                <Segmented
                    label="Report"
                    value={filters.type}
                    onChange={(type) => setFilters({ type, company: "", role: "", batch: "" })}
                    options={[
                        { value: "PLACEMENT", label: "Placements" },
                        { value: "INTERNSHIP", label: "Internships" }
                    ]}
                />
                {departments}
                <Select aria-label="Year" value={filters.year || data?.year || ""} onChange={(event) => setFilters({ year: event.target.value })} options={[...(options?.years || []).map((year) => ({ value: year, label: year })), { value: "ALL", label: "All years" }]} />
                <Select aria-label="Batch" value={filters.batch} onChange={(event) => setFilters({ batch: event.target.value })} options={[{ value: "", label: "Every batch" }, ...(options?.batches || []).map((code) => ({ value: code, label: `Batch ${batchLabel(code)}` }))]} />
                <Select aria-label="Company" value={filters.company} onChange={(event) => setFilters({ company: event.target.value })} options={[{ value: "", label: "Every company" }, ...(options?.companies || []).map((company) => ({ value: company.key, label: company.name }))]} />
                <Select aria-label="Role" value={filters.role} onChange={(event) => setFilters({ role: event.target.value })} options={[{ value: "", label: "Every role" }, ...(options?.roles || []).map((role) => ({ value: role, label: role }))]} />
                {staff && (
                    <ActionMenu
                        label="Export the report"
                        items={[
                            { label: "PDF", icon: FileText, onClick: () => save("pdf") },
                            { label: "Excel", icon: FileSpreadsheet, onClick: () => save("xlsx") }
                        ]}
                        trigger={({ open, toggle, menuId }) => (
                            <Button variant="secondary" onClick={toggle} loading={exporting} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}>
                                <Download size={16} /> Export
                            </Button>
                        )}
                    />
                )}
            </div>
            <AsyncContent loading={loading && !data} error={error} onRetry={reload}>
                {data && (
                    <div className={`stack pl-report ${loading ? "is-loading" : ""}`} aria-busy={loading}>
                        <div className="pl-tiles">
                            <StatTile label={internship ? "Students with an internship" : "Students placed"} value={summary.placed} hint={summary.students ? `${percent(summary.percent)} of ${plural(summary.students, "student")}` : "No drives in this view"} />
                            <StatTile label={payHeads[0]} value={pay(summary.highest)} />
                            <StatTile label={payHeads[1]} value={pay(summary.average)} />
                            <StatTile label={payHeads[2]} value={pay(summary.median)} />
                            <StatTile label="Offers" value={summary.offers} hint={`${summary.accepted} accepted`} />
                            <StatTile label="Companies" value={summary.companies} hint={plural(summary.drives, "drive")} />
                        </div>
                        {!staff && summary.placed > 0 && summary.highest === null && <p className="subtle small">Pay is hidden while fewer than 3 students are {internship ? "in this view" : "placed in this view"}, so nobody can be recognised.</p>}
                        {data.byCompany.length ? (
                            <div className="pl-charts">
                                <ChartCard
                                    title="Companies"
                                    subtitle={topNote(data.byCompany)}
                                    table={{ head: ["Company", "Sector", "Drives", "Offers", placedWord, ...payHeads], numeric: [2, 3, 4, 5, 6, 7], rows: data.byCompany.map((row) => [row.name, row.sector || "—", row.drives, row.offers, row.placed, ...pays(row)]) }}
                                >
                                    <BarChart label="Students per company" rows={people(data.byCompany, (row) => row.name)} />
                                </ChartCard>
                                {data.trend.length > 1 && (
                                    <ChartCard
                                        title="Year by year"
                                        subtitle={internship ? "Internship %" : "Placement %"}
                                        table={{ head: ["Year", "Students", placedWord, "%", "Offers", "Companies", ...payHeads], numeric: [1, 2, 3, 4, 5, 6, 7, 8], rows: data.trend.map((row) => [row.year, row.students, row.placed, percent(row.percent), row.offers, row.companies, ...pays(row)]) }}
                                    >
                                        <ColumnChart label="Percentage per year" whole={false} format={(tick) => `${tick}%`} rows={rates(data.trend, (row) => row.year)} />
                                    </ChartCard>
                                )}
                                {data.byDepartment?.length > 0 && (
                                    <ChartCard
                                        title="Departments"
                                        subtitle={internship ? "Internship %" : "Placement %"}
                                        table={{ head: ["Department", "Students", placedWord, "%", "Offers", "Companies", ...payHeads], numeric: [1, 2, 3, 4, 5, 6, 7, 8], rows: data.byDepartment.map((row) => [row.code, row.students, row.placed, percent(row.percent), row.offers, row.companies, ...pays(row)]) }}
                                    >
                                        <BarChart label="Percentage per department" whole={false} rows={rates(data.byDepartment, (row) => row.code)} />
                                    </ChartCard>
                                )}
                                {data.byBatch.length > 0 && (
                                    <ChartCard
                                        title="Batches"
                                        subtitle={internship ? "Internship %" : "Placement %"}
                                        table={{ head: ["Batch", "Students", placedWord, "%", "Offers", ...payHeads], numeric: [1, 2, 3, 4, 5, 6, 7], rows: data.byBatch.map((row) => [row.name, row.students, row.placed, percent(row.percent), row.offers, ...pays(row)]) }}
                                    >
                                        <BarChart label="Percentage per batch" whole={false} rows={rates(data.byBatch, (row) => row.name)} />
                                    </ChartCard>
                                )}
                                {data.byRole.length > 0 && (
                                    <ChartCard title="Roles" subtitle={topNote(data.byRole)} table={{ head: ["Role", "Offers", placedWord, ...payHeads], numeric: [1, 2, 3, 4, 5], rows: data.byRole.map((row) => [row.name, row.offers, row.placed, ...pays(row)]) }}>
                                        <BarChart label="Students per role" rows={people(data.byRole, (row) => row.name)} />
                                    </ChartCard>
                                )}
                                {data.bySector.length > 0 && (
                                    <ChartCard title="Sectors" subtitle={topNote(data.bySector)} table={{ head: ["Sector", placedWord, ...payHeads], numeric: [1, 2, 3, 4], rows: data.bySector.map((row) => [row.name, row.placed, ...pays(row)]) }}>
                                        <BarChart label="Students per sector" rows={people(data.bySector, (row) => row.name)} />
                                    </ChartCard>
                                )}
                            </div>
                        ) : (
                            <Card>
                                <EmptyState icon={BarChart3} title="Nothing to report yet" description="Numbers appear once a drive is published." />
                            </Card>
                        )}
                        {data.companyMatrix?.length > 0 && data.byDepartment.length > 1 && <Matrix data={data} />}
                        {data.students?.length > 0 && <Students rows={data.students} pay={pay} showDepartment={!data.departmentCode} />}
                    </div>
                )}
            </AsyncContent>
        </div>
    );
};
