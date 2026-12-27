import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { BarChart3, BriefcaseBusiness, FileText, GraduationCap, Inbox, LayoutGrid, Scale, UserRoundCog } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { useAuth } from "../../context/AuthContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { AsyncContent, EmptyState, PageHeader, Segmented, Select, Tabs } from "../../components/ui";
import { PlacementApplications, StudentBoard } from "../../components/placements/StudentBoard";
import { AcademicProfileCard, ResumeLibrary } from "../../components/placements/StudentRecords";
import { DriveDesk } from "../../components/placements/DriveDesk";
import { PlacementAttention } from "../../components/placements/PlacementAttention";
import { ProfilesDesk } from "../../components/placements/ProfilesDesk";
import { PolicyDesk } from "../../components/placements/PolicyDesk";
import { CoordinatorsAdmin } from "../../components/placements/CoordinatorsAdmin";
import { PlacementAnalytics } from "../../components/placements/PlacementAnalytics";

/** The tab lives in the URL. Opening another tab drops the filters of the one before; the department stays. */
const useTab = (tabs) => {
    const [params, setParams] = useSearchParams();
    const asked = params.get("tab");
    const tab = tabs.some((item) => item.value === asked) ? asked : tabs[0].value;
    const department = params.get("department") || "";
    const setTab = (value, code = department) => setParams({ ...(value === tabs[0].value ? {} : { tab: value }), ...(code ? { department: code } : {}) }, { replace: true });
    return { tab, setTab, department, setDepartment: (code) => setTab(tab, code) };
};

const STUDENT_TABS = [
    { value: "board", label: "Board", icon: LayoutGrid },
    { value: "applications", label: "Applications", icon: Inbox },
    { value: "profile", label: "Profile & resumes", icon: GraduationCap },
    { value: "report", label: "Summary", icon: BarChart3 }
];

const StudentPlacements = () => {
    const { tab, setTab } = useTab(STUDENT_TABS);
    const board = useApi(() => placementApi.board(), [tab], { enabled: tab === "board" });
    const applications = useApi(() => placementApi.myApplications(), [tab], { enabled: tab === "applications" });
    return (
        <>
            <Tabs tabs={STUDENT_TABS} value={tab} onChange={setTab} />
            {tab === "board" && <StudentBoard board={board} />}
            {tab === "applications" && <PlacementApplications applications={applications} />}
            {tab === "profile" && (
                <div className="grid-2 pl-two">
                    <AcademicProfileCard />
                    <ResumeLibrary />
                </div>
            )}
            {tab === "report" && <PlacementAnalytics />}
        </>
    );
};

const COORDINATOR_TABS = [
    { value: "drives", label: "Drives", icon: BriefcaseBusiness },
    { value: "profiles", label: "Academic profiles", icon: GraduationCap },
    { value: "policy", label: "CTC rule", icon: Scale },
    { value: "report", label: "Report", icon: BarChart3 }
];

const CoordinatorPlacements = ({ me }) => {
    const { tab, setTab, department: asked, setDepartment } = useTab(COORDINATOR_TABS);
    const attention = useApi(() => placementApi.attention(), [tab], { enabled: tab === "drives" });
    const mine = me.departments;
    const department = mine.some((item) => item.code === asked) ? asked : mine[0].code;
    return (
        <>
            <Tabs tabs={COORDINATOR_TABS} value={tab} onChange={(value) => setTab(value)} />
            {mine.length > 1 && <Segmented label="Department" value={department} onChange={setDepartment} options={mine.map((item) => ({ value: item.code, label: item.code }))} />}
            {tab === "drives" && (
                <>
                    <PlacementAttention rows={attention.data?.filter((row) => row.departmentCode === department)} title="Needs your attention" />
                    <DriveDesk key={department} department={department} canManage />
                </>
            )}
            {tab === "profiles" && <ProfilesDesk key={department} department={department} semesters={me.semesters} />}
            {tab === "policy" && <PolicyDesk key={department} department={department} years={me.academicYears} />}
            {tab === "report" && <PlacementAnalytics key={department} department={department} />}
        </>
    );
};

const ADMIN_TABS = [
    { value: "coordinators", label: "Coordinators", icon: UserRoundCog },
    { value: "drives", label: "Drives", icon: BriefcaseBusiness },
    { value: "report", label: "Report", icon: BarChart3 }
];

const AdminPlacements = () => {
    const { reference } = useWorkspace();
    const { tab, setTab, department, setDepartment } = useTab(ADMIN_TABS);
    const picker = (
        <Select aria-label="Department" value={department} onChange={(event) => setDepartment(event.target.value)} options={[{ value: "", label: "Every department" }, ...reference.departments.map((item) => ({ value: item.code, label: item.name }))]} />
    );
    return (
        <>
            <Tabs tabs={ADMIN_TABS} value={tab} onChange={(value) => setTab(value)} />
            {tab === "coordinators" && <CoordinatorsAdmin />}
            {tab === "drives" && <DriveDesk key={department} department={department} departments={picker} />}
            {tab === "report" && <PlacementAnalytics key={department} department={department} departments={picker} />}
        </>
    );
};

/** Faculty see the desk only while they coordinate a department; checked again on every visit. */
const FacultyPlacements = () => {
    const { placement, reloadPlacement } = useWorkspace();
    const [state, setState] = useState({ loading: true, error: null });
    const load = () => {
        setState({ loading: true, error: null });
        reloadPlacement()
            .then(() => setState({ loading: false, error: null }))
            .catch((error) => setState({ loading: false, error }));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, []);
    return (
        <AsyncContent loading={state.loading && !placement?.isCoordinator} error={state.error} onRetry={load}>
            {placement?.isCoordinator ? <CoordinatorPlacements me={placement} /> : <EmptyState icon={FileText} title="You aren't a placement coordinator" description="The admin assigns coordinators for each department." />}
        </AsyncContent>
    );
};

const PlacementsPage = () => {
    const { isStudent, isAdmin } = useAuth();
    return (
        <>
            <PageHeader title="Placements" />
            <div className="stack">{isStudent ? <StudentPlacements /> : isAdmin ? <AdminPlacements /> : <FacultyPlacements />}</div>
        </>
    );
};

export default PlacementsPage;
