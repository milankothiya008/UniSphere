const PlacementApplication = require("../models/PlacementApplication");
const PlacementResume = require("../models/PlacementResume");
const AppError = require("../utils/AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { assertStudent } = require("./AuthorizationService");
const { attach, fileView, releaseFile, scopes } = require("./PlacementMediaService");

// The student's own labelled resumes. Removing one from the library never affects an application that uses it:
// the PDF stays in storage until the last application using it lets go.

const MAX_RESUMES = 10;
const invalid = (message) => new AppError(message, 400, ERROR_CODES.VALIDATION_ERROR);
const notFound = () => new AppError("Resume not found", 404, ERROR_CODES.NOT_FOUND);
const sameLabel = (label) => new AppError(`You already have a resume called "${label}"`, 409, ERROR_CODES.CONFLICT);

const resumeView = (resume) => ({ _id: resume._id, label: resume.label, file: fileView(resume.file), createdAt: resume.createdAt });

const readLabel = (value) => {
    const label = String(value || "").trim().replace(/\s+/g, " ");
    if (!label || label.length > 40) throw invalid('Give the resume a short label, e.g. "SDE" or "Data"');
    return { label, labelKey: label.toLowerCase() };
};

const listMine = async (actor) => {
    assertStudent(actor, "Only students have a resume library");
    return (await PlacementResume.find({ user: actor._id }).sort({ createdAt: -1 }).lean()).map(resumeView);
};

const addResume = async (actor, { label: rawLabel, media }) => {
    assertStudent(actor, "Only students have a resume library");
    const label = readLabel(rawLabel);
    const file = attach(media, scopes.resume(actor._id), actor._id, `${label.label}.pdf`);
    try {
        if ((await PlacementResume.countDocuments({ user: actor._id })) >= MAX_RESUMES) throw invalid(`You can keep up to ${MAX_RESUMES} resumes. Remove one first.`);
        await PlacementResume.create({ user: actor._id, ...label, file });
    } catch (error) {
        // The same upload sent twice is already in the library; anything else leaves nothing behind.
        if (error.code === 11000 && error.keyPattern?.["file.key"]) return listMine(actor);
        await releaseFile(file);
        throw error.code === 11000 ? sameLabel(label.label) : error;
    }
    return listMine(actor);
};

const renameResume = async (actor, id, { label: rawLabel }) => {
    assertStudent(actor, "Only students have a resume library");
    const label = readLabel(rawLabel);
    try {
        if (!(await PlacementResume.findOneAndUpdate({ _id: id, user: actor._id }, { $set: label }))) throw notFound();
    } catch (error) {
        throw error.code === 11000 ? sameLabel(label.label) : error;
    }
    return listMine(actor);
};

const removeResume = async (actor, id) => {
    assertStudent(actor, "Only students have a resume library");
    const resume = await PlacementResume.findOneAndDelete({ _id: id, user: actor._id }).lean();
    if (!resume) throw notFound();
    await releaseFile(resume.file);
    return listMine(actor);
};

/** How many applications use each resume (shown before removing one). */
const usage = async (actor) => {
    const rows = await PlacementApplication.aggregate([{ $match: { applicant: actor._id, "resume.resume": { $ne: null } } }, { $group: { _id: "$resume.resume", count: { $sum: 1 } } }]);
    return Object.fromEntries(rows.map((row) => [String(row._id), row.count]));
};

module.exports = { listMine, addResume, renameResume, removeResume, usage };
