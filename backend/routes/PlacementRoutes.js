const express = require("express");
const { body, param, query } = require("express-validator");
const c = require("../controllers/PlacementController");
const { protect, requireVerified } = require("../middleware/Auth");
const validate = require("../middleware/Validate");
const { singlePlacementFile, singleSheet } = require("../middleware/Upload");
const { uploadLimiter } = require("../middleware/RateLimiter");
const { mongoIdParam } = require("../validators/RequestValidators");
const { PLACEMENT_TYPES, REVIEW_SECTIONS, THRESHOLD_TYPES } = require("../constants/Statuses");

// Placement and internship drives. Who may do what is decided in the services: a department's coordinators run
// its drives, the admin appoints coordinators and can read everything, students see their own department.
const router = express.Router();
router.use(protect, requireVerified);

const id = mongoIdParam("id");
const roundId = mongoIdParam("roundId");
const department = (from) => from("department").optional({ values: "falsy" }).matches(/^[A-Za-z]{2,4}$/).withMessage("Invalid department");
const departmentCode = body("departmentCode").matches(/^[A-Za-z]{2,4}$/).withMessage("Choose a department");
const type = Object.values(PLACEMENT_TYPES);
const search = query("search").optional().isString().isLength({ max: 100 });

router.get("/me", c.me);
router.get("/attention", c.attention);

// Coordinators, appointed by the admin
router.get("/coordinators", c.listCoordinators);
router.post(
    "/coordinators",
    departmentCode,
    body("users").isArray({ min: 1, max: 20 }).withMessage("Choose at least one faculty member"),
    body("users.*").isMongoId().withMessage("Choose faculty members from the list"),
    validate,
    c.assignCoordinators
);
router.delete("/coordinators/:id", id, validate, c.removeCoordinator);

// CTC policy
router.get("/policy", department(query), validate, c.getPolicy);
router.post(
    "/policy",
    departmentCode,
    body("academicYear").isString().withMessage("Choose the academic year"),
    body("thresholdType").isIn(Object.values(THRESHOLD_TYPES)).withMessage("Choose a fixed amount or a percentage"),
    body("thresholdValue").isNumeric().withMessage("Enter the threshold"),
    validate,
    c.savePolicy
);

// Academic profiles
router.get("/profile", c.myProfile);
router.put("/profile", c.saveProfile);
router.get("/profiles", department(query), search, query("batch").optional({ values: "falsy" }).matches(/^\d{2}$/), validate, c.listProfiles);
router.post(
    "/profiles/verify",
    departmentCode,
    body("semester").isString().withMessage("Choose the semester"),
    body("items").isArray({ min: 1, max: 1000 }).withMessage("Choose the profiles to verify"),
    body("items.*.id").isMongoId().withMessage("Choose profiles from the list"),
    body("items.*.revision").isInt({ min: 1 }).withMessage("Refresh the list and try again"),
    validate,
    c.verifyProfiles
);
router.post("/profiles/import", uploadLimiter, singleSheet, departmentCode, body("semester").isString().withMessage("Choose the semester"), validate, c.importProfiles);

// Resume library
router.get("/resumes", c.listResumes);
router.post("/resumes", body("label").isString().withMessage("Give the resume a label"), body("media").isObject().withMessage("Upload the PDF first"), validate, c.addResume);
router.patch("/resumes/:id", id, body("label").isString().withMessage("Give the resume a label"), validate, c.renameResume);
router.delete("/resumes/:id", id, validate, c.removeResume);

// Uploads: a signed ticket, then the file goes straight to storage (or here, in development)
router.post(
    "/uploads",
    uploadLimiter,
    body("purpose").isIn(["RESUME", "JD", "OFFER_LETTER"]).withMessage("Say what the file is for"),
    department(body),
    body("application").optional().isMongoId(),
    validate,
    c.uploadTicket
);
router.post("/media/:scope", uploadLimiter, param("scope").matches(/^(resume|jd|offer)-[A-Za-z0-9]+$/), validate, singlePlacementFile, c.uploadLocal);

// Students
router.get("/board", c.board);
router.get("/applications/mine", c.myApplications);
router.post("/applications/:id/accept", id, body("offerLetter").optional({ values: "null" }).isObject(), validate, c.accept);
router.post("/applications/:id/decline", id, validate, c.decline);
router.put("/applications/:id/offer-letter", id, body("media").isObject().withMessage("Upload the PDF first"), validate, c.saveOfferLetter);

// Coordinators: one application, one referral request
router.post("/applications/:id/flag", id, body("note").isString().withMessage("Say what needs fixing"), body("fixBy").isISO8601().withMessage("Choose a fix-by time"), validate, c.flag);
router.delete("/applications/:id/flag", id, validate, c.clearFlag);
router.post("/referrals/:id/approve", id, validate, c.approveReferral);
router.post("/referrals/:id/decline", id, validate, c.declineReferral);

// Analytics
const filters = [
    query("type").optional().isIn(type),
    query("year").optional().matches(/^(ALL|20\d{2}-\d{2})$/).withMessage("Invalid year"),
    query("batch").optional({ values: "falsy" }).matches(/^\d{2}$/),
    query("company").optional().isString().isLength({ max: 120 }),
    query("role").optional().isString().isLength({ max: 80 }),
    department(query)
];
router.get("/analytics", filters, validate, c.analytics);
router.get("/analytics/export/:format", filters, validate, c.exportAnalytics);

// Drives
const driveRules = [
    body("company").optional().isObject(),
    body("offer").optional().isObject(),
    body("offer.roles").optional().isArray({ max: 20 }),
    body("criteria").optional().isObject(),
    body("plannedRounds").optional().isArray({ max: 20 }),
    body("questions").optional().isArray({ max: 25 }).withMessage("Up to 25 questions"),
    body("jd").optional({ values: "null" }).isObject()
];
router.get("/drives", department(query), search, validate, c.listDrives);
router.post("/drives", departmentCode, body("type").isIn(type).withMessage("Choose placement or internship"), driveRules, validate, c.createDrive);
router.get("/drives/templates", department(query), query("company").optional().isString().isLength({ max: 120 }), validate, c.templates);
router.get("/drives/:id", id, validate, c.getDrive);
router.put("/drives/:id", id, driveRules, validate, c.updateDrive);
router.delete("/drives/:id", id, validate, c.deleteDrive);
router.patch("/drives/:id/live", id, body("referralsAllowed").optional().isBoolean({ strict: true }), validate, c.updateLive);
router.post("/drives/:id/copy", id, departmentCode, body("company").optional({ values: "null" }).isString().isLength({ max: 120 }), validate, c.copyDrive);
router.post("/drives/:id/confirm", id, body("section").isIn(REVIEW_SECTIONS).withMessage("Choose what you've reviewed"), validate, c.confirmSection);
router.post("/drives/:id/publish", id, validate, c.publishDrive);
router.post("/drives/:id/complete", id, validate, c.completeDrive);

router.get("/drives/:id/referrals", id, validate, c.listReferrals);
router.post("/drives/:id/referrals", id, body("reason").isString().withMessage("Explain why you should be referred"), validate, c.requestReferral);
router.get("/drives/:id/students", id, search, validate, c.findStudents);
router.post("/drives/:id/refer", id, body("student").isMongoId().withMessage("Choose a student"), body("reason").optional().isString().isLength({ max: 1000 }), validate, c.referStudent);

const application = [body("answers").optional().isArray({ max: 25 })];
router.post("/drives/:id/application", id, body("resumeId").isMongoId().withMessage("Choose a resume"), application, validate, c.apply);
router.put("/drives/:id/application", id, body("resumeId").optional().isMongoId().withMessage("Choose a resume"), application, validate, c.updateApplication);
router.delete("/drives/:id/application", id, validate, c.withdraw);
router.get("/drives/:id/applications", id, search, validate, c.listApplications);
router.get("/drives/:id/export", id, query("format").optional().isIn(["csv", "xlsx"]).withMessage("Choose CSV or Excel"), validate, c.exportSheet);
router.get("/drives/:id/resumes.zip", id, validate, c.exportResumes);

const roundRules = [
    body("name").isString().trim().isLength({ min: 1, max: 80 }).withMessage("Name the round"),
    body("mode").isIn(["ONLINE", "OFFLINE"]).withMessage("Choose online or on campus"),
    body("startAt").isISO8601().withMessage("Set the start time"),
    body("endAt").isISO8601().withMessage("Set the end time")
];
router.post("/drives/:id/shortlist/preview", uploadLimiter, id, validate, singleSheet, c.previewShortlist);
router.post("/drives/:id/rounds", id, roundRules, body("applicationIds").isArray({ min: 1, max: 2000 }).withMessage("Shortlist at least one student"), body("applicationIds.*").isMongoId(), validate, c.publishRound);
router.put("/drives/:id/rounds/:roundId", id, roundId, roundRules, validate, c.updateRound);
router.post("/drives/:id/rounds/:roundId/finish", id, roundId, validate, c.finishRound);
router.post("/drives/:id/selection/preview", uploadLimiter, id, validate, singleSheet, c.previewSelection);
router.post(
    "/drives/:id/selection",
    id,
    body("items").isArray({ min: 1, max: 2000 }).withMessage("Select at least one student"),
    body("items.*.applicationId").isMongoId(),
    body("respondBy").isISO8601().withMessage("Choose the response deadline"),
    validate,
    c.sendSelection
);

module.exports = router;
