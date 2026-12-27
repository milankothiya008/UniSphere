import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ExternalLink, FileText, FileUp, Hourglass, Clock, Trash2 } from "lucide-react";
import { placementApi } from "../../api/endpoints";
import { useToast } from "../../context/ToastContext";
import { megabytes, uploadWithTicket } from "../../lib/mediaUpload";
import { Avatar, Badge, Button, Field } from "../ui";
import { ACADEMIC_PROFILE_STATUSES, ELIGIBILITY_STATUSES, PLACEMENT_APPLICATION_STATUSES, PLACEMENT_DRIVE_STATUSES, REFERRAL_STATUSES } from "../../lib/constants";
import { formatDateTime, humanize } from "../../lib/format";
import { closesIn, typeLabel } from "../../lib/placement";

const badgeOf = (styles) =>
    function PlacementBadge({ status }) {
        const [label, tone] = styles[status] || [humanize(status), "neutral"];
        return (
            <Badge tone={tone} dot>
                {label}
            </Badge>
        );
    };

export const DriveStatusBadge = badgeOf(PLACEMENT_DRIVE_STATUSES);
export const ApplicationStatusBadge = badgeOf(PLACEMENT_APPLICATION_STATUSES);
export const EligibilityBadge = badgeOf(ELIGIBILITY_STATUSES);
export const ReferralBadge = badgeOf(REFERRAL_STATUSES);
export const ProfileStatusBadge = badgeOf(ACADEMIC_PROFILE_STATUSES);

export const TypeBadge = ({ type }) => <Badge tone={type === "INTERNSHIP" ? "info" : "gold"}>{typeLabel(type)}</Badge>;
export const ReferredTag = () => <Badge tone="violet">Referral</Badge>;

/** How long applications stay open, or when they closed. */
export const DriveDeadline = ({ drive }) => {
    const open = drive.status === "PUBLISHED" && new Date(drive.applyDeadline) > Date.now();
    if (!drive.applyDeadline) return null;
    return (
        <span className={`recruit-deadline ${open ? "is-open" : ""}`} title={formatDateTime(drive.applyDeadline)}>
            {open ? <Hourglass size={14} /> : <Clock size={14} />}
            {open ? closesIn(drive.applyDeadline) : `${drive.status === "DRAFT" ? "Deadline" : "Closed"} ${formatDateTime(drive.applyDeadline)}`}
        </span>
    );
};

/** A company's drive in a list. `children` sit under the first line; `right` on the far side. */
export const DriveRow = ({ to, drive, children, right }) => (
    <Link to={to} className="recruit-my-row pl-row">
        <Avatar name={drive.company.name} src={drive.company.logo} size="md" square />
        <span className="grow">
            <strong>{drive.company.name}</strong>
            {children}
        </span>
        {right}
        <ChevronRight size={16} className="subtle pl-row-chevron" />
    </Link>
);

/** A list of label / value facts; empty values are left out. */
export const Facts = ({ items }) => (
    <dl className="pl-facts">
        {items
            .filter(([, value]) => value !== null && value !== undefined && value !== "" && value !== false)
            .map(([label, value]) => (
                <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                </div>
            ))}
    </dl>
);

export const FileLink = ({ file, label }) =>
    file ? (
        <a className="recruit-file-chip is-link" href={file.url} target="_blank" rel="noreferrer">
            <FileText size={18} />
            <span className="grow">{label || file.name || "Open the PDF"}</span>
            <ExternalLink size={14} />
        </a>
    ) : null;

const MAX_PDF = 5 * 1024 * 1024;

/**
 * Picks a PDF and sends it to storage. `ticket` says what the file is for; `onChange` gets the media reference
 * to save it with (including the file's name), or null when it's removed.
 */
export const PdfUpload = ({ label, hint, required, value, onChange, ticket, disabled, removable = true }) => {
    const toast = useToast();
    const inputRef = useRef(null);
    const [progress, setProgress] = useState(null);
    const busy = progress !== null;

    const pick = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
            toast.error("Choose a PDF file");
            return;
        }
        if (file.size > MAX_PDF) {
            toast.error(`The PDF must be ${megabytes(MAX_PDF)} or smaller`);
            return;
        }
        setProgress(0);
        try {
            const response = await placementApi.uploadTicket(ticket);
            const media = await uploadWithTicket(file, response.data, { onProgress: setProgress });
            onChange({ ...media, name: file.name });
        } catch (error) {
            toast.error(error);
        } finally {
            setProgress(null);
        }
    };

    return (
        <Field label={label} hint={hint} required={required}>
            <input ref={inputRef} type="file" accept="application/pdf,.pdf" onChange={pick} hidden aria-label={label || "PDF"} />
            {value ? (
                <div className="recruit-file-chip">
                    <FileText size={18} />
                    <span className="grow">{value.name || "PDF attached"}</span>
                    <Button variant="ghost" size="sm" onClick={() => inputRef.current?.click()} disabled={disabled || busy}>
                        {busy ? `${Math.round(progress * 100)}%` : "Replace"}
                    </Button>
                    {removable && (
                        <Button variant="ghost" size="sm" onClick={() => onChange(null)} disabled={disabled || busy} aria-label="Remove the PDF">
                            <Trash2 size={14} />
                        </Button>
                    )}
                </div>
            ) : (
                <button type="button" className="recruit-file-drop pl-drop" onClick={() => inputRef.current?.click()} disabled={disabled || busy}>
                    <FileUp size={20} />
                    <span>{busy ? `Uploading ${Math.round(progress * 100)}%` : "Choose a PDF (up to 5 MB)"}</span>
                    {busy && <span className="recruit-file-bar" style={{ "--p": progress }} />}
                </button>
            )}
        </Field>
    );
};
