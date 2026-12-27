const mongoose = require("mongoose");
const { env } = require("../config/env");
const { createMediaStore, KINDS } = require("./MediaStore");
const logger = require("../utils/Logger");

// Placement PDFs: resumes, job descriptions and offer letters. A scope says what an upload is for:
// "resume-<user>", "jd-<department>" or "offer-<application>".

const media = createMediaStore({
    name: "Placement",
    scopeLabel: "purpose",
    folder: (scope) => `${env.cloudinary.folder}/placement/${scope}`,
    localDir: "placement",
    macPurpose: "placement-media",
    localPurpose: "placement-local",
    tag: "campusconnect-placement",
    kinds: [KINDS.DOCUMENT],
    limits: () => env.placement,
    transforms: { video: () => "", videoPoster: "", image: "", thumb: "" },
    localUploadUrl: (scope) => `/placement/media/${scope}`
});

const scopes = {
    resume: (userId) => `resume-${userId}`,
    jd: (departmentCode) => `jd-${departmentCode}`,
    offer: (applicationId) => `offer-${applicationId}`
};

/** The stored description of an upload the browser has finished, with the name people see. */
const attach = (upload, scope, userId, fallbackName) => ({
    ...media.verifyUpload(upload, scope, String(userId)),
    name: String(upload?.name || fallbackName || "").trim().slice(0, 200) || null
});

const fileView = (file) => (file?.key ? { name: file.name, format: file.format, bytes: file.bytes, url: media.mediaUrls(file).url } : null);

/**
 * Deletes a file from storage once nothing points at it. The same PDF can be shared: a resume by the library and
 * every application that uses it, a job description by a drive and its copies.
 */
const releaseFile = async (file) => {
    if (!file?.key) return false;
    const model = (name) => mongoose.model(name);
    const used = await Promise.all([
        model("PlacementResume").exists({ "file.key": file.key }),
        model("PlacementApplication").exists({ $or: [{ "resume.file.key": file.key }, { "offerLetter.key": file.key }] }),
        model("PlacementDrive").exists({ "jd.key": file.key })
    ]);
    if (used.some(Boolean)) return false;
    return media.deleteMediaQuietly(file);
};

const releaseQuietly = (file) =>
    releaseFile(file).catch((error) => {
        logger.warn("Placement file cleanup failed", { message: error.message });
        return false;
    });

module.exports = { media, scopes, attach, fileView, releaseFile: releaseQuietly };

// The models releaseFile looks through.
require("../models/PlacementResume");
require("../models/PlacementApplication");
require("../models/PlacementDrive");
