import { Link } from "react-router-dom";
import { ChevronRight, ClipboardCheck, FilePen, Send, Trophy, UserRoundCheck } from "lucide-react";
import { Card } from "../ui";
import { plural } from "../../lib/format";

const WAITING = {
    SHORTLIST: ["Upload the shortlist", Send],
    NEXT_ROUND: ["Publish the next round or the final selection", Send],
    OFFERS: ["Follow the offers, then complete the drive", Trophy]
};

/** What a coordinator has to do, one line each. Nothing at all when everything is done. */
export const attentionItems = (rows = []) =>
    rows.flatMap((row) => {
        const several = rows.length > 1;
        const where = (text) => (several ? `${row.departmentCode}: ${text}` : text);
        return [
            row.profilesToVerify > 0 && { key: `${row.departmentCode}-profiles`, icon: ClipboardCheck, title: where(`${plural(row.profilesToVerify, "academic profile")} to verify`), to: `/placements?tab=profiles&department=${row.departmentCode}` },
            row.pendingReferrals > 0 && { key: `${row.departmentCode}-referrals`, icon: UserRoundCheck, title: where(`${plural(row.pendingReferrals, "referral request")} to decide`), to: `/placements?department=${row.departmentCode}&status=OPEN` },
            ...row.waiting.map((drive) => ({ key: drive._id, icon: WAITING[drive.step][1], title: where(drive.company), text: WAITING[drive.step][0], to: `/placements/drives/${drive._id}?tab=selection` })),
            row.drafts > 0 && { key: `${row.departmentCode}-drafts`, icon: FilePen, title: where(`${plural(row.drafts, "draft drive")} not published`), to: `/placements?department=${row.departmentCode}&status=DRAFT` }
        ].filter(Boolean);
    });

export const PlacementAttention = ({ rows, title = "Placements: needs your attention" }) => {
    const items = attentionItems(rows);
    if (!items.length) return null;
    return (
        <Card title={title} padded={false}>
            <div className="list-rows">
                {items.map((item) => (
                    <Link key={item.key} to={item.to} className="list-row">
                        <span className="pl-tick">
                            <item.icon size={15} />
                        </span>
                        <span className="grow">
                            <span className="title">{item.title}</span>
                            {item.text && <span className="subtle small pl-block">{item.text}</span>}
                        </span>
                        <ChevronRight size={16} className="subtle" />
                    </Link>
                ))}
            </div>
        </Card>
    );
};
