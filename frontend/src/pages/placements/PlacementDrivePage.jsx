import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { placementApi } from "../../api/endpoints";
import { useApi } from "../../hooks/useApi";
import { AsyncContent, PageHeader } from "../../components/ui";
import { StaffDrive } from "../../components/placements/StaffDrive";
import { StudentDrive } from "../../components/placements/StudentDrive";
import { typeLabel } from "../../lib/placement";

/** One drive: what a student needs to apply and follow it, or what the coordinator needs to run it. */
const PlacementDrivePage = () => {
    const { id } = useParams();
    const { data: drive, loading, error, reload, setData } = useApi(() => placementApi.drive(id), [id]);

    // Deadlines and rounds move while the page is open: look again when it comes back into view.
    useEffect(() => {
        const onVisible = () => document.visibilityState === "visible" && reload({ silent: true });
        document.addEventListener("visibilitychange", onVisible);
        return () => document.removeEventListener("visibilitychange", onVisible);
    }, [reload]);

    const View = drive?.viewer === "STUDENT" ? StudentDrive : StaffDrive;
    return (
        <>
            <PageHeader back={{ to: "/placements", label: "Placements" }} title={drive?._id === id ? `${typeLabel(drive.type)} drive` : "Drive"} />
            <AsyncContent loading={loading && drive?._id !== id} error={drive?._id === id ? null : error} onRetry={reload}>
                {drive?._id === id && <View key={id} drive={drive} onChange={setData} reload={reload} />}
            </AsyncContent>
        </>
    );
};

export default PlacementDrivePage;
