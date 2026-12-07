const Mom = require("../models/Mom")
const { MOM_MEETING_TYPE_VALUES, normalizeMoMMeetingType } = require("../constants/mom")

const TIMELINE_ROLES = new Set([
    "superadmin", "plantadmin", "admin", "departmentmanager", "assistantmanager", "asstmanager", "deputymanager", "manager",
    "seniormanager", "generalmanager", "head", "director", "agm", "dgm", "gm", "planthead",
    "assistantvp", "asstvp", "vp", "coo", "cto", "ceo", "cfo", "vicechairman", "chairman",
])
const roleKey = (value) => String(value || "").replace(/[^a-z0-9]/gi, "").toLowerCase()
const canViewTimeline = (user, mom) =>
    Boolean(user?.employeeCode && String(user.employeeCode) === String(mom?.employeeCode || "")) || TIMELINE_ROLES.has(roleKey(user?.role))

const cleanActionItem = (item, includeTimeline) => {
    const cleaned = typeof item?.toObject === "function" ? item.toObject() : { ...item }
    if (!includeTimeline) delete cleaned.history
    return cleaned
}

const cleanMom = (mom, includeTimeline = false) => ({
    id: mom._id.toString(),
    meetingName: mom.meetingName || "",
    date: mom.date || "",
    dtplUsers: Array.isArray(mom.dtplUsers) ? mom.dtplUsers : [],
    externalUsers: Array.isArray(mom.externalUsers) ? mom.externalUsers : [],
    meetingType: normalizeMoMMeetingType(mom.meetingType),
    agenda: mom.agenda || "",
    venue: mom.venue || "",
    meetingLink: mom.meetingLink || "",
    projectLink: mom.projectLink || "",
    discussionPoints: mom.discussionPoints || "",
    targetDate: mom.targetDate || "",
    status: mom.status || "Open",
    discussion: mom.discussion || "",
    actionItems: Array.isArray(mom.actionItems) ? mom.actionItems.map((item) => cleanActionItem(item, includeTimeline)) : [],
    employeeCode: mom.employeeCode || "",
    nextMeeting: mom.nextMeeting || "",
    history: includeTimeline && Array.isArray(mom.history) ? mom.history : [],
    canViewTimeline: includeTimeline,
})

//Get

exports.getMoms = async(req, res)=>{
    try{
        const employeeCode = req.user.employeeCode
        const employeeName = req.user.name
        const employeeCodes = []
        const employeeNames = []
        const codes = [...new Set([
            employeeCode,
            ...(Array.isArray(employeeCodes) ? employeeCodes : []),
        ].filter(Boolean))]
        const names = [...new Set([
            employeeName,
            ...(Array.isArray(employeeNames) ? employeeNames : []),
        ].filter(Boolean))]
        let query = {}
        if (codes.length > 0 || names.length > 0) {
            query = {
                $or: [
                    ...(codes.length > 0 ? [{ employeeCode: { $in: codes } }] : []),
                    ...(names.length > 0 ? [{ dtplUsers: { $in: names } }] : []),
                    ...(codes.length > 0 ? [{ "actionItems.responsibilityId": { $in: codes } }] : []),
                    ...(names.length > 0 ? [{ "actionItems.responsibilityName": { $in: names } }] : []),
                ],
            }
        }
        const moms = await Mom.find(query)
        res.json(moms.map((mom) => cleanMom(mom, canViewTimeline(req.user, mom))))
    }
    catch(err)
    {
        console.error(err)
        res.status(200).json([])
    }
}

//Post 

exports.createMom = async(req,res)=>{
    try{
        const requestedStatus = req.body.status === "Draft" ? "Draft" : "Finalized"
        if (!req.user.employeeCode || (requestedStatus !== "Draft" && (!req.body.meetingName || !req.body.date || !req.body.agenda))) {
            return res.status(400).json({message:"Missing required fields"})
        }

        const meetingType = normalizeMoMMeetingType(req.body.meetingType)
        if (!MOM_MEETING_TYPE_VALUES.includes(meetingType)) {
            return res.status(400).json({message:"Invalid meeting type"})
        }

        const actionItems = Array.isArray(req.body.actionItems) ? req.body.actionItems : []
        const effectiveStatus = requestedStatus !== "Draft" && actionItems.length > 0 && actionItems.every((item) => item.status === "Completed")
            ? "Completed"
            : requestedStatus
        const mom = await Mom.create({
            ...req.body,
            employeeCode: req.user.employeeCode,
            meetingType,
            status: effectiveStatus,
            history: [{ action: "CREATED", status: effectiveStatus, updatedBy: req.user.name, updatedAt: new Date().toISOString() }],
        })
        res.status(201).json(cleanMom(mom, canViewTimeline(req.user, mom)))
    }
    catch(err)
    {
        res.status(500).json({message:err.message})
    }
}

exports.updateMom = async(req,res)=>{
    try {
        const { id } = req.params;
        const { employeeCode: _ignoredEmployeeCode, ...updateData } = req.body;
        const employeeCode = req.user.employeeCode;

        if (!id || !employeeCode) {
            return res.status(400).json({ message: "Missing required fields" });
        }

        if ("meetingType" in updateData) {
            updateData.meetingType = normalizeMoMMeetingType(updateData.meetingType);
        }

        const existing = await Mom.findOne({ _id: id, employeeCode })
        if (!existing) return res.status(404).json({ message: "MoM not found or not editable by this user" })
        if (existing.status !== "Draft") return res.status(409).json({ message: "Submitted meeting records cannot be edited" })
        updateData.status = updateData.status === "Draft" ? "Draft" : "Finalized"
        const mom = await Mom.findOneAndUpdate({ _id: id, employeeCode, status: "Draft" }, updateData, { new: true });
        if (!mom) {
            return res.status(404).json({ message: "MoM not found or not editable by this user" });
        }

        res.json(cleanMom(mom, canViewTimeline(req.user, mom)));
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.updateMomAction = async (req, res) => {
    try {
        const { id, actionIndex } = req.params
        const { status, remark } = req.body || {}
        const allowedStatuses = ["Open", "In Progress", "Completed", "Blocked"]
        const index = Number(actionIndex)

        if (!id || !Number.isInteger(index) || !allowedStatuses.includes(status)) {
            return res.status(400).json({ message: "Invalid MoM action update" })
        }

        const mom = await Mom.findById(id)
        const actionItem = mom?.actionItems?.[index]
        if (!mom || !actionItem) {
            return res.status(404).json({ message: "MoM action item not found" })
        }

        const responsibilityId = String(actionItem.responsibilityId || "")
        const responsibilityName = String(actionItem.responsibilityName || "").trim().toLowerCase()
        const authorized = [req.user.employeeCode, req.user.id].filter(Boolean).map(String).includes(responsibilityId) ||
            responsibilityName === String(req.user.name || "").trim().toLowerCase()

        if (!authorized) {
            return res.status(403).json({ message: "Only the responsible user can update this MoM action" })
        }

        const previousStatus = actionItem.status || "Open"
        const previousRemark = actionItem.remark || ""
        const nextRemark = typeof remark === "string" ? remark.trim() : previousRemark
        const updatedAt = new Date().toISOString()
        actionItem.history.push({
            previousStatus,
            status,
            previousRemark,
            remark: nextRemark,
            updatedBy: req.user.name,
            updatedById: req.user.id,
            updatedAt,
        })
        actionItem.status = status
        actionItem.remark = nextRemark
        const allActionsCompleted = mom.actionItems.length > 0 && mom.actionItems.every((item) => item.status === "Completed")
        const previousMomStatus = mom.status || "Finalized"
        mom.status = allActionsCompleted ? "Completed" : previousMomStatus === "Completed" ? "Finalized" : previousMomStatus
        mom.history.push({
            action: "ACTION_UPDATED",
            actionIndex: index,
            previousStatus: previousMomStatus,
            status: mom.status,
            previousValue: { status: previousStatus, remark: previousRemark },
            value: { status, remark: nextRemark },
            updatedBy: req.user.name,
            updatedById: req.user.id,
            updatedAt,
        })
        await mom.save()

        res.json(cleanMom(mom, canViewTimeline(req.user, mom)))
    } catch (err) {
        res.status(500).json({ message: err.message })
    }
}

exports.canViewTimeline = canViewTimeline
