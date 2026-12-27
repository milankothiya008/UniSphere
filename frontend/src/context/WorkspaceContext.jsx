import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { clubApi, placementApi, referenceApi } from "../api/endpoints";
import { useAuth } from "./AuthContext";
import { PERMISSIONS } from "../lib/constants";

const WorkspaceContext = createContext(null);

// Signed-in user's clubs, the departments they coordinate placements for, and shared reference data
// (departments, batches, venues), loaded once per session.
export const WorkspaceProvider = ({ children }) => {
    const { user, isAuthenticated, isFaculty } = useAuth();
    const [myClubs, setMyClubs] = useState({ memberships: [], mentored: [] });
    const [reference, setReference] = useState({ departments: [], batches: [], venues: [] });
    const [placement, setPlacement] = useState(null);

    const reloadClubs = useCallback(async () => {
        if (!isAuthenticated) {
            return;
        }
        try {
            const response = await clubApi.mine();
            setMyClubs(response.data);
        } catch {
            setMyClubs({ memberships: [], mentored: [] });
        }
    }, [isAuthenticated]);

    const reloadReference = useCallback(async () => {
        const [departments, batches, venues] = await Promise.all([
            referenceApi.departments({ active: "true" }).catch(() => ({ data: [] })),
            referenceApi.batches({ active: "true" }).catch(() => ({ data: [] })),
            referenceApi.venues({ status: "ACTIVE" }).catch(() => ({ data: [] }))
        ]);
        setReference({ departments: departments.data, batches: batches.data, venues: venues.data });
    }, []);

    /** Which departments a faculty member runs placements for. */
    const reloadPlacement = useCallback(async () => {
        const response = await placementApi.me();
        setPlacement(response.data);
        return response;
    }, []);

    useEffect(() => {
        if (isAuthenticated) {
            reloadClubs();
            reloadReference();
        }
    }, [isAuthenticated, user?._id, reloadClubs, reloadReference]);

    useEffect(() => {
        if (isAuthenticated && isFaculty) {
            reloadPlacement().catch(() => setPlacement(null));
        }
    }, [isAuthenticated, isFaculty, user?._id, reloadPlacement]);

    const value = useMemo(() => {
        const approved = myClubs.memberships.filter((m) => m.status === "APPROVED");
        const withPermission = (permission) => approved.filter((m) => m.permissions?.includes(permission) && m.club?.status === "ACTIVE");

        return {
            myClubs,
            approvedMemberships: approved,
            // Officers: any role that grants at least one authority (clubs name their own roles).
            officerClubs: approved.filter((m) => m.permissions?.length),
            eventClubs: withPermission(PERMISSIONS.MANAGE_EVENTS),
            postingClubs: withPermission(PERMISSIONS.POST_UPDATES),
            mentoredClubs: myClubs.mentored,
            reference,
            placement,
            reloadClubs,
            reloadReference,
            reloadPlacement
        };
    }, [myClubs, reference, placement, reloadClubs, reloadReference, reloadPlacement]);

    return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};

// For components that also render outside the signed-in shell (and in isolated tests).
export const useOptionalWorkspace = () => useContext(WorkspaceContext);

export const useWorkspace = () => {
    const context = useContext(WorkspaceContext);
    if (!context) {
        throw new Error("useWorkspace must be used inside WorkspaceProvider");
    }
    return context;
};
