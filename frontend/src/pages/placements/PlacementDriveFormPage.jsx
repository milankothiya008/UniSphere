import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowDown, BriefcaseBusiness, GraduationCap, Plus, Save, X } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useAction } from "../../hooks/useApi";
import { useToast } from "../../context/ToastContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { ApiErrorAlert, AsyncContent, Button, EmptyState, Field, ImageUpload, Input, PageHeader, Segmented, Select, Switch, Textarea } from "../../components/ui";
import { FormSection, Stepper, WizardHeader, WizardNav } from "../../components/forms/Wizard";
import { QuestionBuilder, questionProblem, toQuestionPayload, withKeys } from "../../components/forms/QuestionBuilder";
import { PdfUpload } from "../../components/placements/PlacementParts";
import { batchLabel, formatDate, formatDateTime, fromDateTimeInput, plural, toDateInput, toDateTimeInput } from "../../lib/format";
import { criteriaParts, formatPay, fromPayInput, isInternship, payWord, toPayInput, typeLabel } from "../../lib/placement";

const STEPS = [
    { key: "company", label: "Company" },
    { key: "offer", label: "Offer" },
    { key: "eligibility", label: "Who can apply" },
    { key: "process", label: "Rounds & questions" },
    { key: "review", label: "Review" }
];
const MAX_ITEMS = 10;

const blank = {
    type: "PLACEMENT",
    departmentCode: "",
    company: "",
    logo: null,
    sector: "",
    description: "",
    jd: null,
    roles: [],
    pay: "",
    location: "",
    bond: "",
    joiningDate: "",
    ppoPossible: false,
    batch: "",
    minCgpa: "",
    maxBacklogs: "",
    minTenth: "",
    minTwelfth: "",
    referralsAllowed: false,
    applyDeadline: "",
    plannedRounds: [],
    questions: []
};
const shown = (value) => (value === null || value === undefined ? "" : String(value));

const fromDrive = (drive) => ({
    type: drive.type,
    departmentCode: drive.departmentCode,
    company: drive.company.name,
    logo: drive.company.logo,
    sector: drive.company.sector || "",
    description: drive.description || "",
    jd: drive.jd,
    roles: drive.offer.roles,
    pay: toPayInput(drive.offer.pay, drive.type),
    location: drive.offer.location || "",
    bond: drive.offer.bond || "",
    joiningDate: drive.offer.joiningDate ? toDateInput(drive.offer.joiningDate) : "",
    ppoPossible: Boolean(drive.offer.ppoPossible),
    batch: drive.criteria.batch || "",
    minCgpa: shown(drive.criteria.minCgpa),
    maxBacklogs: shown(drive.criteria.maxBacklogs),
    minTenth: shown(drive.criteria.minTenth),
    minTwelfth: shown(drive.criteria.minTwelfth),
    referralsAllowed: drive.referralsAllowed,
    applyDeadline: drive.applyDeadline ? toDateTimeInput(drive.applyDeadline) : "",
    plannedRounds: drive.plannedRounds,
    questions: withKeys(drive.questions)
});

const numberOrNull = (value) => (String(value).trim() === "" ? null : Number(value));

const toPayload = (form, savedJd) => ({
    type: form.type,
    departmentCode: form.departmentCode,
    company: { name: form.company.trim(), logo: form.logo || null, sector: form.sector.trim() },
    description: form.description.trim(),
    // The saved PDF isn't sent again: leaving it out keeps it, null removes it, a new upload replaces it.
    ...(form.jd === savedJd && savedJd ? {} : { jd: form.jd }),
    offer: {
        roles: form.roles,
        pay: fromPayInput(form.pay, form.type),
        location: form.location.trim(),
        bond: form.bond.trim(),
        joiningDate: form.joiningDate ? fromDateTimeInput(`${form.joiningDate}T00:00`) : null,
        ppoPossible: isInternship(form.type) && form.ppoPossible
    },
    criteria: {
        batch: form.batch || null,
        minCgpa: numberOrNull(form.minCgpa),
        maxBacklogs: numberOrNull(form.maxBacklogs),
        minTenth: numberOrNull(form.minTenth),
        minTwelfth: numberOrNull(form.minTwelfth)
    },
    referralsAllowed: form.referralsAllowed,
    applyDeadline: form.applyDeadline ? fromDateTimeInput(form.applyDeadline) : null,
    plannedRounds: form.plannedRounds,
    questions: toQuestionPayload(form.questions)
});

const outside = (value, max, whole) => {
    if (String(value).trim() === "") return false;
    const number = Number(value);
    return !Number.isFinite(number) || number < 0 || number > max || (whole && !Number.isInteger(number));
};

/** What stops each step from being saved. A draft may still miss things that publishing needs. */
const problemsOf = (form) => {
    const deadline = form.applyDeadline ? new Date(fromDateTimeInput(form.applyDeadline)) : null;
    const joining = form.joiningDate ? new Date(fromDateTimeInput(`${form.joiningDate}T00:00`)) : null;
    const problems = {
        company: !form.departmentCode ? "Choose the department" : form.company.trim().length < 2 ? "Enter the company name" : null,
        offer: !form.roles.length
            ? "Add at least one role"
            : String(form.pay).trim() === ""
              ? isInternship(form.type)
                  ? "Enter the stipend (0 if unpaid)"
                  : "Enter the CTC"
              : outside(form.pay, 1e9) || (!isInternship(form.type) && Number(form.pay) <= 0)
                ? `Enter a valid ${payWord(form.type) === "CTC" ? "CTC" : "stipend"}`
                : null,
        eligibility: !form.batch
            ? "Choose the batch"
            : outside(form.minCgpa, 10)
              ? "The minimum CGPA must be from 0 to 10"
              : outside(form.maxBacklogs, 60, true)
                ? "Backlogs must be a whole number"
                : outside(form.minTenth, 100) || outside(form.minTwelfth, 100)
                  ? "Percentages must be from 0 to 100"
                  : !deadline
                    ? "Set the apply deadline"
                    : deadline <= new Date()
                      ? "The apply deadline must be in the future"
                      : joining && joining <= deadline
                        ? "The joining date must be after the apply deadline"
                        : null,
        process: questionProblem(form.questions)
    };
    return Object.fromEntries(Object.entries(problems).filter(([, value]) => value));
};

/** A short list built one entry at a time: roles, or the planned rounds in order. */
const ListInput = ({ label, hint, placeholder, values, onChange, required, ordered, max = MAX_ITEMS }) => {
    const [text, setText] = useState("");
    const add = () => {
        const next = text
            .split(",")
            .map((value) => value.trim().replace(/\s+/g, " "))
            .filter(Boolean);
        const known = new Set(values.map((value) => value.toLowerCase()));
        const fresh = next.filter((value) => !known.has(value.toLowerCase()) && known.add(value.toLowerCase()));
        if (fresh.length) onChange([...values, ...fresh].slice(0, max));
        setText("");
    };
    return (
        <div className="stack-sm">
            <div className="pl-list-input">
                <Input
                    label={label}
                    hint={values.length >= max ? `Up to ${max}` : hint}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    // What's typed but not added yet still counts when leaving the field.
                    onBlur={add}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            add();
                        }
                    }}
                    maxLength={80}
                    placeholder={placeholder}
                    disabled={values.length >= max}
                    required={required}
                />
                <Button variant="secondary" onClick={add} disabled={!text.trim() || values.length >= max} aria-label={`Add to ${label.toLowerCase()}`}>
                    <Plus size={16} /> Add
                </Button>
            </div>
            {values.length > 0 && (
                <ul className="recruit-chips">
                    {values.map((value, index) => (
                        <li key={value} className="recruit-chip">
                            {ordered && <small>{index + 1}</small>}
                            {value}
                            {ordered && index < values.length - 1 && (
                                <button type="button" className="pl-chip-x" aria-label={`Move ${value} later`} onClick={() => onChange(values.map((item, i) => (i === index ? values[index + 1] : i === index + 1 ? value : item)))}>
                                    <ArrowDown size={13} />
                                </button>
                            )}
                            <button type="button" className="pl-chip-x" aria-label={`Remove ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}>
                                <X size={13} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

const PlacementDriveFormPage = () => {
    const { id } = useParams();
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const toast = useToast();
    const { reference, reloadPlacement } = useWorkspace();
    const [departments, setDepartments] = useState([]);
    const [drive, setDrive] = useState(null);
    const [form, setForm] = useState(blank);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [step, setStep] = useState(() => Math.max(0, STEPS.findIndex((item) => item.key === params.get("step"))));
    const [reached, setReached] = useState(id ? STEPS.length - 1 : 0);
    const { pending, error, setError, run } = useAction();
    const set = (patch) => setForm((current) => ({ ...current, ...patch }));
    const input = (name) => ({ value: form[name], onChange: (event) => set({ [name]: event.target.value }) });
    const wantedDepartment = params.get("department");

    useEffect(() => {
        let active = true;
        setLoading(true);
        Promise.all([reloadPlacement(), id ? placementApi.drive(id) : null])
            .then(([me, existing]) => {
                if (!active) return;
                const mine = me.data.departments;
                setDepartments(mine);
                if (existing) {
                    setDrive(existing.data);
                    setForm(fromDrive(existing.data));
                } else {
                    setForm({ ...blank, departmentCode: mine.some((item) => item.code === wantedDepartment) ? wantedDepartment : mine[0]?.code || "" });
                }
            })
            .catch((err) => active && setLoadError(err))
            .finally(() => active && setLoading(false));
        return () => {
            active = false;
        };
        // Loaded once per drive.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const problems = useMemo(() => problemsOf(form), [form]);
    const internship = isInternship(form.type);
    const stepKey = STEPS[step].key;
    const back = id ? `/placements/drives/${id}` : "/placements";

    const goTo = (index) => {
        setError(null);
        setStep(index);
        setReached((current) => Math.max(current, index));
        window.scrollTo({ top: 0 });
    };
    const next = () => {
        if (problems[stepKey]) {
            setError({ message: problems[stepKey] });
            return;
        }
        goTo(step + 1);
    };

    const save = async () => {
        // Only what the server needs to keep a draft; the drive's page lists what's left before publishing.
        const blocking = ["company", "process"].find((key) => problems[key]);
        if (blocking) {
            goTo(STEPS.findIndex((item) => item.key === blocking));
            setError({ message: problems[blocking] });
            return;
        }
        const body = toPayload(form, drive?.jd || null);
        const response = await run(() => (id ? placementApi.updateDrive(id, { ...body, revision: drive.revision }) : placementApi.createDrive(body)));
        if (response) {
            toast.success(id ? "Draft saved" : "Draft created — check it, then publish");
            navigate(`/placements/drives/${response.data._id}`, { replace: true });
        }
    };

    if (!loading && !loadError && (id ? !drive?.canManage || drive.status !== "DRAFT" : !departments.length)) {
        return (
            <>
                <PageHeader back={{ to: back, label: "Placements" }} title={id ? "Edit drive" : "New drive"} />
                <EmptyState icon={BriefcaseBusiness} title={id ? "This drive can't be edited any more" : "You aren't a placement coordinator"} description={id ? "Only drafts can be edited in full." : "The admin assigns coordinators for each department."} />
            </>
        );
    }

    const batches = reference.batches.map((batch) => ({ value: batch.code, label: batchLabel(batch.code) }));
    if (form.batch && !batches.some((batch) => batch.value === form.batch)) batches.unshift({ value: form.batch, label: batchLabel(form.batch) });
    const review = [
        ["Type", typeLabel(form.type), "company"],
        ["Company", [form.company.trim(), form.sector.trim()].filter(Boolean).join(" · "), "company"],
        ["Job description", [form.jd && "PDF", form.description.trim() && "Text"].filter(Boolean).join(" and "), "company"],
        [form.roles.length === 1 ? "Role" : "Roles", form.roles.join(", "), "offer"],
        [payWord(form.type), String(form.pay).trim() === "" ? "" : formatPay(fromPayInput(form.pay, form.type), form.type), "offer"],
        ["Location and joining", [form.location.trim(), form.joiningDate && formatDate(fromDateTimeInput(`${form.joiningDate}T00:00`)), form.bond.trim() && `Bond: ${form.bond.trim()}`].filter(Boolean).join(" · "), "offer"],
        ["Who can apply", criteriaParts({ batch: form.batch, minCgpa: numberOrNull(form.minCgpa), maxBacklogs: numberOrNull(form.maxBacklogs), minTenth: numberOrNull(form.minTenth), minTwelfth: numberOrNull(form.minTwelfth) }).join(" · "), "eligibility"],
        ["Apply by", form.applyDeadline ? formatDateTime(fromDateTimeInput(form.applyDeadline)) : "", "eligibility"],
        ["Referrals", form.referralsAllowed ? "Accepted" : "Off", "eligibility"],
        ["Planned rounds", form.plannedRounds.join(" → "), "process"],
        ["Questions", form.questions.length ? plural(form.questions.length, "question") : "None", "process"]
    ];

    return (
        <AsyncContent loading={loading} error={loadError}>
            <WizardHeader eyebrow={departments.length === 1 || id ? `${form.departmentCode} placements` : "Placements"} title={id ? `Edit ${drive?.company.name}` : "New drive"} back={<PageHeader back={{ to: back, label: "Placements" }} title="" />} />
            <form
                className="wiz stack-lg"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (step === STEPS.length - 1) save();
                    else next();
                }}
                noValidate
            >
                <Stepper steps={STEPS} current={step} reached={reached} onStep={goTo} problems={id || step === STEPS.length - 1 ? problems : {}} />
                <ApiErrorAlert error={error} />

                {stepKey === "company" && (
                    <FormSection title="Company" description="Who is coming, and whether it's for jobs or internships.">
                        <div className="stack">
                            {!id && (
                                <Field label="What is it for?" required>
                                    <div className="choice-list pl-types" role="radiogroup" aria-label="What is it for?">
                                        {[
                                            ["PLACEMENT", BriefcaseBusiness, "Placement", "A full-time job, with a CTC"],
                                            ["INTERNSHIP", GraduationCap, "Internship", "With a monthly stipend"]
                                        ].map(([value, Icon, label, text]) => (
                                            <label key={value} className={`choice ${form.type === value ? "is-on" : ""}`}>
                                                <input type="radio" name="type" checked={form.type === value} onChange={() => set({ type: value, pay: form.type === value ? form.pay : "" })} />
                                                <Icon size={18} />
                                                <span className="grow">
                                                    <strong>{label}</strong>
                                                    <span className="subtle small pl-block">{text}</span>
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                </Field>
                            )}
                            {!id && departments.length > 1 && (
                                <Segmented label="Department" value={form.departmentCode} onChange={(departmentCode) => set({ departmentCode })} options={departments.map((item) => ({ value: item.code, label: item.code }))} />
                            )}
                            <div className="form-grid">
                                <Input label="Company name" {...input("company")} maxLength={120} placeholder="e.g. Infosys" required />
                                <Input label="Sector" {...input("sector")} maxLength={80} placeholder="e.g. IT services" />
                                <div className="span-2">
                                    <ImageUpload label="Logo" value={form.logo} onChange={(logo) => set({ logo })} folder="company-logos" />
                                </div>
                                <Textarea className="span-2" label="Job description" {...input("description")} rows={6} maxLength={6000} placeholder="What the job is, the skills needed, how the selection works" hint="Write it here, attach the company's PDF, or both" />
                                <div className="span-2">
                                    <PdfUpload label="Job description PDF" value={form.jd} onChange={(jd) => set({ jd })} ticket={{ purpose: "JD", department: form.departmentCode }} />
                                </div>
                            </div>
                        </div>
                    </FormSection>
                )}

                {stepKey === "offer" && (
                    <FormSection title="Offer" description={internship ? "The internship and its stipend." : "The job and what it pays."}>
                        <div className="stack">
                            <ListInput label="Roles" hint="Press Enter after each one" placeholder="e.g. Software Engineer" values={form.roles} onChange={(roles) => set({ roles })} required />
                            <div className="form-grid">
                                <Input
                                    label={internship ? "Stipend (₹ a month)" : "CTC (₹ lakh a year)"}
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step={internship ? "500" : "0.1"}
                                    {...input("pay")}
                                    placeholder={internship ? "e.g. 25000" : "e.g. 12.5"}
                                    hint={String(form.pay).trim() !== "" && !outside(form.pay, 1e9) ? formatPay(fromPayInput(form.pay, form.type), form.type) : internship ? "0 if unpaid" : "12.5 means ₹12,50,000 a year"}
                                    required
                                />
                                <Input label="Location" {...input("location")} maxLength={200} placeholder="e.g. Pune, hybrid" />
                                <Input label="Joining date" type="date" {...input("joiningDate")} />
                                <Input label="Bond" {...input("bond")} maxLength={300} placeholder="Leave empty if there is none" />
                            </div>
                            {internship && <Switch label="Pre-placement offer possible" description="A good internship can turn into a job" checked={form.ppoPossible} onChange={(ppoPossible) => set({ ppoPossible })} />}
                        </div>
                    </FormSection>
                )}

                {stepKey === "eligibility" && (
                    <FormSection title="Who can apply" description="Checked against each student's verified academic profile. Leave a limit empty if the company has none.">
                        <div className="stack">
                            <div className="form-grid">
                                <Select label="Batch" {...input("batch")} placeholder="Choose the batch" options={batches} hint={`${form.departmentCode} students who joined that year`} required />
                                <Input label="Apply deadline" type="datetime-local" min={toDateTimeInput(new Date())} {...input("applyDeadline")} required />
                                <Input label="Minimum CGPA" type="number" inputMode="decimal" min="0" max="10" step="0.1" {...input("minCgpa")} placeholder="e.g. 7" />
                                <Input label="Most active backlogs" type="number" inputMode="numeric" min="0" max="60" step="1" {...input("maxBacklogs")} placeholder="0 for none allowed" />
                                <Input label="Minimum 10th %" type="number" inputMode="decimal" min="0" max="100" step="1" {...input("minTenth")} placeholder="e.g. 60" />
                                <Input label="Minimum 12th or diploma %" type="number" inputMode="decimal" min="0" max="100" step="1" {...input("minTwelfth")} placeholder="e.g. 60" />
                            </div>
                            <Switch label="Accept referrals" description="Students who miss a requirement can ask you to consider them" checked={form.referralsAllowed} onChange={(referralsAllowed) => set({ referralsAllowed })} />
                        </div>
                    </FormSection>
                )}

                {stepKey === "process" && (
                    <>
                        <FormSection title="Planned rounds" description="So students know what to prepare for. You publish each round with its shortlist later.">
                            <ListInput label="Rounds in order" hint="Press Enter after each one" placeholder="e.g. Aptitude test" values={form.plannedRounds} onChange={(plannedRounds) => set({ plannedRounds })} ordered />
                        </FormSection>
                        <FormSection title="Questions for applicants" description="Name, roll number, contact and verified marks are always included.">
                            <QuestionBuilder questions={form.questions} onChange={(questions) => set({ questions })} emptyHint="Add a question only if the company needs something more." />
                        </FormSection>
                    </>
                )}

                {stepKey === "review" && (
                    <FormSection title="Review" description="It's saved as a draft. Students see it only after you publish it.">
                        <dl className="review-list">
                            {review.map(([label, value, target]) => (
                                <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>{value || "—"}</dd>
                                    <Button variant="ghost" size="sm" onClick={() => goTo(STEPS.findIndex((item) => item.key === target))} aria-label={`Change ${label.toLowerCase()}`}>
                                        Change
                                    </Button>
                                </div>
                            ))}
                        </dl>
                    </FormSection>
                )}

                <WizardNav
                    current={step}
                    total={STEPS.length}
                    onBack={() => goTo(step - 1)}
                    onNext={next}
                    final={
                        <Button onClick={save} loading={pending}>
                            <Save size={16} /> {id ? "Save draft" : "Create draft"}
                        </Button>
                    }
                />
            </form>
        </AsyncContent>
    );
};

export default PlacementDriveFormPage;
