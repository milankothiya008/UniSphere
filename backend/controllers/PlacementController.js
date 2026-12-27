const { pipeline } = require("stream/promises");
const { Readable } = require("stream");
const access = require("../services/PlacementAccessService");
const analytics = require("../services/PlacementAnalyticsService");
const applications = require("../services/PlacementApplicationService");
const board = require("../services/PlacementBoardService");
const drives = require("../services/PlacementDriveService");
const exporter = require("../services/PlacementExportService");
const policy = require("../services/PlacementPolicyService");
const profiles = require("../services/PlacementProfileService");
const referrals = require("../services/PlacementReferralService");
const resumes = require("../services/PlacementResumeService");
const rounds = require("../services/PlacementRoundService");
const asyncHandler = require("../utils/AsyncHandler");
const logger = require("../utils/Logger");
const { sendSuccess } = require("../utils/ApiResponse");

const ok = (message, work, status = 200) =>
    asyncHandler(async (req, res) => {
        const data = await work(req);
        sendSuccess(res, status, typeof message === "function" ? message(data, req) : message, data);
    });

const attachment = (res, { type, filename }) => res.set({ "Content-Type": type, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" });

const file = (work) =>
    asyncHandler(async (req, res) => {
        const result = await work(req);
        attachment(res, result).send(result.body);
    });

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const isTrue = (value) => value === true || value === "true";

module.exports = {
    me: ok("Placement access fetched", (req) => access.me(req.user)),
    attention: ok("Placement tasks fetched", (req) => board.attention(req.user)),

    // Coordinators (admin)
    listCoordinators: ok("Placement coordinators fetched", (req) => access.listCoordinators(req.user)),
    assignCoordinators: ok("Placement coordinators assigned", (req) => access.assignCoordinators(req.user, req.body), 201),
    removeCoordinator: ok("Placement coordinator removed", (req) => access.removeCoordinator(req.user, req.params.id)),

    // CTC policy
    getPolicy: ok("Policy fetched", (req) => policy.getPolicy(req.user, req.query)),
    savePolicy: ok("Policy saved", (req) => policy.savePolicy(req.user, req.body)),

    // Academic profiles
    myProfile: ok("Academic profile fetched", async (req) => ({ profile: await profiles.getMine(req.user) })),
    saveProfile: ok("Academic profile saved — your placement coordinator will verify it", async (req) => ({ profile: await profiles.saveMine(req.user, req.body) })),
    listProfiles: ok("Academic profiles fetched", (req) => profiles.listProfiles(req.user, req.query)),
    verifyProfiles: ok(
        (data) => (data.changed ? `${plural(data.verified, "profile")} verified. ${data.changed} changed since you opened the list — check them again.` : `${plural(data.verified, "profile")} verified`),
        (req) => profiles.verifyProfiles(req.user, req.body)
    ),
    importProfiles: ok(
        (data) => (data.applied ? `${plural(data.saved, "profile")} imported and verified` : "Sheet checked"),
        (req) => profiles.importProfiles(req.user, { ...req.body, apply: isTrue(req.body.apply) }, req.file)
    ),

    // Resume library
    listResumes: ok("Resumes fetched", async (req) => ({ items: await resumes.listMine(req.user), usage: await resumes.usage(req.user) })),
    addResume: ok("Resume added", (req) => resumes.addResume(req.user, req.body), 201),
    renameResume: ok("Resume renamed", (req) => resumes.renameResume(req.user, req.params.id, req.body)),
    removeResume: ok("Resume removed", (req) => resumes.removeResume(req.user, req.params.id)),

    // Uploads
    uploadTicket: ok("Upload ready", (req) => applications.createUploadTicket(req.user, req.body), 201),
    uploadLocal: ok("File uploaded", (req) => applications.uploadLocalFile(req.user, req.params.scope, req.file), 201),

    // Drives
    board: ok("Placement board fetched", (req) => board.getBoard(req.user)),
    listDrives: ok("Drives fetched", (req) => drives.listDrives(req.user, req.query)),
    templates: ok("Past drives fetched", (req) => drives.listTemplates(req.user, req.query)),
    createDrive: ok("Drive saved as a draft", (req) => drives.createDrive(req.user, req.body), 201),
    copyDrive: ok("Draft created — review the marked sections before publishing", (req) => drives.copyDrive(req.user, req.params.id, req.body), 201),
    getDrive: ok("Drive fetched", (req) => applications.getDrive(req.user, req.params.id)),
    updateDrive: ok("Drive saved", (req) => drives.updateDrive(req.user, req.params.id, req.body)),
    deleteDrive: ok("Draft deleted", async (req) => {
        await drives.deleteDraft(req.user, req.params.id);
        return null;
    }),
    confirmSection: ok("Marked as reviewed", (req) => drives.confirmSection(req.user, req.params.id, req.body.section)),
    publishDrive: ok((data) => `Drive published — ${plural(data.notified, "student")} notified`, (req) => drives.publishDrive(req.user, req.params.id)),
    updateLive: ok("Drive updated", (req) => drives.updateLive(req.user, req.params.id, req.body)),

    // Referrals
    requestReferral: ok("Referral requested — the placement coordinator will decide", (req) => referrals.requestReferral(req.user, req.params.id, req.body), 201),
    listReferrals: ok("Referrals fetched", (req) => referrals.listReferrals(req.user, req.params.id)),
    referStudent: ok("Student referred", (req) => referrals.referDirectly(req.user, req.params.id, req.body), 201),
    findStudents: ok("Students fetched", (req) => referrals.findStudents(req.user, req.params.id, req.query.search)),
    approveReferral: ok("Referral approved", (req) => referrals.decideReferral(req.user, req.params.id, true)),
    declineReferral: ok("Referral declined", (req) => referrals.decideReferral(req.user, req.params.id, false)),

    // Applications
    myApplications: ok("Your applications fetched", (req) => applications.listMine(req.user)),
    apply: ok("Application submitted", (req) => applications.apply(req.user, req.params.id, req.body), 201),
    updateApplication: ok("Application updated", (req) => applications.updateApplication(req.user, req.params.id, req.body)),
    withdraw: ok("Application withdrawn", (req) => applications.withdraw(req.user, req.params.id)),
    listApplications: ok("Applications fetched", (req) => applications.listApplications(req.user, req.params.id, req.query)),
    flag: ok("The student has been asked to fix this", (req) => applications.flagApplication(req.user, req.params.id, req.body)),
    clearFlag: ok("Flag removed", (req) => applications.clearFlag(req.user, req.params.id)),
    accept: ok("Offer accepted — congratulations!", (req) => applications.respondToOffer(req.user, req.params.id, true, req.body)),
    decline: ok("Offer declined", (req) => applications.respondToOffer(req.user, req.params.id, false)),
    saveOfferLetter: ok("Offer letter saved", (req) => applications.saveOfferLetter(req.user, req.params.id, req.body)),
    exportSheet: file((req) => exporter.exportSheet(req.user, req.params.id, req.query)),
    exportResumes: asyncHandler(async (req, res) => {
        const { stream, filename } = await exporter.exportResumes(req.user, req.params.id, req.query);
        attachment(res, { type: "application/zip", filename });
        try {
            await pipeline(Readable.from(stream), res);
        } catch (error) {
            // The download was cancelled or storage failed halfway: the response has already started.
            logger.warn("Resume export stopped", { message: error.message });
            res.destroy();
        }
    }),

    // Rounds and selection
    previewShortlist: ok("Shortlist checked", (req) => rounds.previewShortlist(req.user, req.params.id, req.file)),
    publishRound: ok("Round published — every applicant is being notified", (req) => rounds.publishRound(req.user, req.params.id, req.body), 201),
    updateRound: ok("Round updated — shortlisted students are being told", (req) => rounds.updateRound(req.user, req.params.id, req.params.roundId, req.body)),
    finishRound: ok("Round finished", (req) => rounds.finishRound(req.user, req.params.id, req.params.roundId)),
    previewSelection: ok("Selection checked", (req) => rounds.previewSelection(req.user, req.params.id, req.file)),
    sendSelection: ok((data) => `${plural(data.offersSent, "offer")} sent${data.offersSkipped ? `. ${data.offersSkipped} changed meanwhile and need another look.` : ""}`, (req) => rounds.sendSelection(req.user, req.params.id, req.body)),
    completeDrive: ok("Drive completed", (req) => rounds.completeDrive(req.user, req.params.id)),

    // Analytics
    analytics: ok("Placement analytics fetched", (req) => analytics.getAnalytics(req.user, req.query)),
    exportAnalytics: file((req) => analytics.exportAnalytics(req.user, req.query, req.params.format))
};
