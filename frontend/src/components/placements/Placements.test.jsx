import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authValue, renderWithRouter } from "../../test/renderWithProviders";
import { useAuth } from "../../context/AuthContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { placementApi, referenceApi } from "../../api/endpoints";
import PlacementsPage from "../../pages/placements/PlacementsPage";
import PlacementDriveFormPage from "../../pages/placements/PlacementDriveFormPage";
import { StudentDrive } from "./StudentDrive";
import { SelectionPanel } from "./SelectionPanel";
import { BarChart, ChartCard, niceTicks } from "./PlacementCharts";

vi.mock("../../context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("../../context/WorkspaceContext", () => ({ useWorkspace: vi.fn() }));
vi.mock("../../api/endpoints", () => ({
    placementApi: {
        board: vi.fn(),
        myApplications: vi.fn(),
        attention: vi.fn(),
        drives: vi.fn(),
        createDrive: vi.fn(),
        resumes: vi.fn(),
        apply: vi.fn(),
        withdraw: vi.fn(),
        acceptOffer: vi.fn(),
        declineOffer: vi.fn(),
        requestReferral: vi.fn(),
        previewShortlist: vi.fn(),
        previewSelection: vi.fn(),
        publishRound: vi.fn(),
        sendSelection: vi.fn()
    },
    referenceApi: { venues: vi.fn(), availableVenues: vi.fn() },
    uploadApi: { image: vi.fn() },
    userApi: { search: vi.fn() }
}));

const future = (days) => new Date(Date.now() + days * 86400000).toISOString();

const drive = (overrides = {}) => ({
    _id: "d1",
    type: "PLACEMENT",
    status: "PUBLISHED",
    departmentCode: "CE",
    academicYear: "2026-27",
    company: { name: "Infosys", sector: "IT services", logo: null },
    description: "Build products",
    jd: null,
    offer: { roles: ["Engineer"], pay: 950000, payLabel: "₹9.5 LPA", location: "Pune", bond: "", joiningDate: null, ppoPossible: false },
    criteria: { batch: "23", minCgpa: 7, maxBacklogs: 0, minTenth: null, minTwelfth: null },
    applyDeadline: future(3),
    referralsAllowed: true,
    plannedRounds: ["Aptitude test"],
    rounds: [],
    questions: [],
    counts: {},
    open: true,
    eligibility: { status: "ELIGIBLE", reasons: [] },
    referral: null,
    application: null,
    canApply: true,
    canRequestReferral: false,
    ...overrides
});

const renderStudent = (value, handlers = {}) => renderWithRouter(<StudentDrive drive={drive(value)} onChange={handlers.onChange || vi.fn()} reload={handlers.reload || vi.fn()} />);

beforeEach(() => {
    vi.clearAllMocks();
    useAuth.mockReturnValue(authValue());
    useWorkspace.mockReturnValue({ reference: { batches: [{ code: "23" }], departments: [] }, placement: null, reloadPlacement: vi.fn() });
});

describe("the student's side", () => {
    test("the board shows each open drive with where the student stands, and why they can't apply", async () => {
        placementApi.board.mockResolvedValue({
            data: {
                offers: [],
                open: [
                    { ...drive(), application: null, referral: null },
                    { ...drive({ _id: "d2" }), company: { name: "Google" }, eligibility: { status: "NOT_ELIGIBLE", reasons: ["CGPA 6.8 is below 9", "1 active backlog"] }, application: null, referral: null }
                ],
                profile: null,
                resumes: 0,
                upcoming: [],
                results: [],
                records: [],
                hasCoordinator: true
            }
        });
        renderWithRouter(<PlacementsPage />, { route: "/placements" });

        expect(await screen.findByRole("link", { name: /infosys/i })).toHaveAttribute("href", "/placements/drives/d1");
        expect(screen.getByText("Eligible")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /google/i })).toHaveTextContent("CGPA 6.8 is below 9 (+1 more)");
        // Nothing can be sent without a verified profile and a resume, so both are asked for.
        expect(screen.getAllByText("Not added")).toHaveLength(2);
    });

    test("applying needs a resume, sends it once, and shows the new state", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        const applied = drive({ application: { _id: "a1" } });
        placementApi.resumes.mockResolvedValue({ data: { items: [{ _id: "r1", label: "SDE", file: { url: "/f" } }] } });
        placementApi.apply.mockResolvedValue({ data: applied });
        renderStudent({}, { onChange });

        await user.click(screen.getByRole("button", { name: /apply now/i }));
        const dialog = await screen.findByRole("dialog");
        await within(dialog).findByRole("radio", { name: /sde/i });
        await user.click(within(dialog).getByRole("button", { name: /submit application/i }));
        expect(within(dialog).getByText("Choose a resume")).toBeInTheDocument();
        expect(placementApi.apply).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole("radio", { name: /sde/i }));
        await user.click(within(dialog).getByRole("button", { name: /submit application/i }));
        await waitFor(() => expect(placementApi.apply).toHaveBeenCalledWith("d1", { answers: [], resumeId: "r1" }));
        expect(placementApi.apply).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(applied);
    });

    test("a student who isn't eligible sees the reasons and can only ask for a referral", async () => {
        const user = userEvent.setup();
        const reload = vi.fn();
        placementApi.requestReferral.mockResolvedValue({});
        renderStudent({ eligibility: { status: "NOT_ELIGIBLE", reasons: ["CGPA 6.2 is below 7"] }, canApply: false, canRequestReferral: true }, { reload });

        expect(screen.getByText("CGPA 6.2 is below 7")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /apply now/i })).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: /ask for a referral/i }));
        const dialog = await screen.findByRole("dialog");
        await user.type(within(dialog).getByRole("textbox"), "Built three production apps");
        await user.click(within(dialog).getByRole("button", { name: /send request/i }));
        await waitFor(() => expect(placementApi.requestReferral).toHaveBeenCalledWith("d1", "Built three production apps"));
        expect(reload).toHaveBeenCalled();
    });

    test("an offer is accepted only after confirming that it's final", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        const application = { _id: "a1", status: "OFFERED", answers: [], resume: { label: "SDE", file: null }, offer: { role: "Engineer", pay: 1100000, payLabel: "₹11 LPA", respondBy: future(2) }, flag: null, canEdit: false };
        placementApi.acceptOffer.mockResolvedValue({ data: drive() });
        renderStudent({ open: false, application, canApply: false }, { onChange });

        await user.click(screen.getByRole("button", { name: /accept offer/i }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText(/this is final/i)).toBeInTheDocument();
        expect(placementApi.acceptOffer).not.toHaveBeenCalled();
        await user.click(within(dialog).getByRole("button", { name: /accept offer/i }));
        await waitFor(() => expect(placementApi.acceptOffer).toHaveBeenCalledWith("a1", null));
        expect(onChange).toHaveBeenCalled();
    });

    test("only a shortlisted student sees where the round is", () => {
        const round = { _id: "r1", name: "Aptitude test", mode: "ONLINE", startAt: future(1), endAt: future(1.1), finished: false };
        const { unmount } = renderStudent({ open: false, rounds: [{ ...round, result: "SHORTLISTED", meetingLink: "https://meet.example.com/a" }] });
        expect(screen.getByRole("link", { name: /join online/i })).toHaveAttribute("href", "https://meet.example.com/a");
        unmount();
        renderStudent({ open: false, rounds: [{ ...round, result: "NOT_SHORTLISTED" }] });
        expect(screen.queryByRole("link", { name: /join online/i })).not.toBeInTheDocument();
        expect(screen.getByText("Not shortlisted")).toBeInTheDocument();
    });
});

describe("the coordinator's side", () => {
    test("faculty who coordinate no department don't get the desk", async () => {
        useAuth.mockReturnValue(authValue({ isStudent: false, isFaculty: true }));
        useWorkspace.mockReturnValue({ reference: {}, placement: { isCoordinator: false }, reloadPlacement: vi.fn().mockResolvedValue({}) });
        renderWithRouter(<PlacementsPage />, { route: "/placements" });
        expect(await screen.findByText(/you aren't a placement coordinator/i)).toBeInTheDocument();
        expect(placementApi.drives).not.toHaveBeenCalled();
    });

    test("the drive form stops at what's missing and saves the CTC in rupees", async () => {
        const user = userEvent.setup();
        useWorkspace.mockReturnValue({ reference: { batches: [{ code: "23" }], departments: [] }, reloadPlacement: vi.fn().mockResolvedValue({ data: { departments: [{ code: "CE", name: "Computer" }] } }) });
        placementApi.createDrive.mockResolvedValue({ data: { _id: "new1" } });
        renderWithRouter(<PlacementDriveFormPage />, { route: "/placements/drives/new", path: "/placements/drives/new" });
        const next = () => user.click(screen.getByRole("button", { name: /continue/i }));

        await screen.findByLabelText(/company name/i);
        await next();
        expect(screen.getByText("Enter the company name")).toBeInTheDocument();
        await user.type(screen.getByLabelText(/company name/i), "Infosys");
        await next();

        await user.type(screen.getByLabelText(/^roles/i), "Engineer, Analyst{Enter}");
        await next();
        expect(screen.getByText("Enter the CTC")).toBeInTheDocument();
        await user.type(screen.getByLabelText(/^ctc/i), "12.5");
        await next();

        await user.selectOptions(screen.getByLabelText(/^batch/i), "23");
        await next();
        expect(screen.getByText("Set the apply deadline")).toBeInTheDocument();
        await user.type(screen.getByLabelText(/apply deadline/i), "2090-01-05T18:00");
        await user.type(screen.getByLabelText(/active backlogs/i), "0");
        await next();
        await next();

        expect(screen.getByText("₹12.5 LPA")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: /create draft/i }));
        await waitFor(() => expect(placementApi.createDrive).toHaveBeenCalled());
        expect(placementApi.createDrive.mock.calls[0][0]).toMatchObject({
            type: "PLACEMENT",
            departmentCode: "CE",
            company: { name: "Infosys" },
            offer: { roles: ["Engineer", "Analyst"], pay: 1250000 },
            criteria: { batch: "23", maxBacklogs: 0, minCgpa: null }
        });
    });

    test("a shortlist is previewed first, and only the matched students are published", async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        referenceApi.venues.mockResolvedValue({ data: [] });
        placementApi.previewShortlist.mockResolvedValue({
            data: {
                candidates: 3,
                counts: { matched: 1, unmatched: 1, duplicates: 0, invalid: 0 },
                rows: [
                    { line: 2, value: "23CEUOS001", status: "MATCHED", application: { _id: "a1", name: "Asha Patel", referral: false } },
                    { line: 3, value: "99", status: "UNMATCHED", reason: "No candidate with this roll number" }
                ]
            }
        });
        placementApi.publishRound.mockResolvedValue({ data: drive() });
        const { container } = renderWithRouter(<SelectionPanel drive={drive({ status: "CLOSED", open: false, applyDeadline: future(-1), counts: { APPLIED: 3, total: 3 }, canManage: true, canPublishRound: true })} onChange={onChange} />);

        await user.click(screen.getByRole("button", { name: /upload shortlist/i }));
        await user.click(screen.getByRole("button", { name: /continue/i }));
        expect(screen.getByText(/upload the company's shortlist first/i)).toBeInTheDocument();
        await user.upload(container.querySelector("input[type=file]"), new File(["Roll\n23CEUOS001"], "list.csv", { type: "text/csv" }));
        expect(await screen.findByText(/1 student will be shortlisted and 2 others will be told/i)).toBeInTheDocument();
        expect(placementApi.publishRound).not.toHaveBeenCalled();

        await user.click(screen.getByRole("button", { name: /continue/i }));
        await user.click(screen.getByRole("button", { name: "Online" }));
        await user.type(screen.getByLabelText(/^starts/i), "2090-01-10T10:00");
        await user.type(screen.getByLabelText(/meeting link/i), "https://meet.example.com/a");
        await user.click(screen.getByRole("button", { name: /continue/i }));
        await user.click(screen.getByRole("button", { name: /publish round/i }));
        await waitFor(() => expect(placementApi.publishRound).toHaveBeenCalledWith("d1", expect.objectContaining({ name: "Aptitude test", mode: "ONLINE", applicationIds: ["a1"] })));
        expect(onChange).toHaveBeenCalled();
    });
});

describe("the report's charts", () => {
    test("the axis ends on a round number at or above the largest value", () => {
        expect(niceTicks(0)).toEqual([0, 1]);
        expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
        expect(niceTicks(18)).toEqual([0, 10, 20]);
        expect(niceTicks(100, false)).toEqual([0, 50, 100]);
    });

    test("every chart has the same numbers as a table", async () => {
        const user = userEvent.setup();
        const rows = [{ key: "i", label: "Infosys", value: 3, text: "3", details: [["Offers", 4]] }];
        renderWithRouter(
            <ChartCard title="Companies" subtitle="Students placed" table={{ head: ["Company", "Placed"], rows: [["Infosys", 3]], numeric: [1] }}>
                <BarChart rows={rows} label="Companies" />
            </ChartCard>
        );
        expect(screen.getByRole("listitem", { name: /infosys: 3\. offers 4/i })).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: /table/i }));
        expect(screen.getByRole("cell", { name: "3" })).toBeInTheDocument();
    });
});
