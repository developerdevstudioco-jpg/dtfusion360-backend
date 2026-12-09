const crypto = require("crypto")
const fs = require("fs")
const Project = require("../models/Project")
const Mom = require("../models/Mom")
const storage = require("../services/repositoryStorageService")
const { recordActivity } = require("../services/activityLogService")
const { assignmentBelongsToUser } = require("../utils/userIdentity")

const text = (value) => String(value || "").trim()
const key = (value) => text(value).toLowerCase()
const list = (value) => Array.isArray(value) ? value : []
const split = (value) => text(value).split(",").map((item) => item.trim()).filter(Boolean)
const sameIdentity = (id, name, user) => {
  const ids = new Set([text(user.id), text(user.employeeCode)].filter(Boolean))
  const names = new Set([key(user.name)].filter(Boolean))
  return ids.has(text(id)) || names.has(key(name))
}
const taskBelongsTo = (task, user) => split(task?.assigneeId).some((id) => sameIdentity(id, "", user)) ||
  split(task?.assignedTo).some((name) => sameIdentity("", name, user))
const actionBelongsTo = (action, user) => assignmentBelongsToUser(action?.responsibilityId, action?.responsibilityName, user)
const momVisibleTo = (mom, user) => text(mom.employeeCode) === text(user.employeeCode) ||
  list(mom.dtplUsers).some((name) => key(name) === key(user.name)) ||
  list(mom.actionItems).some((action) => actionBelongsTo(action, user))
const isComplete = (status) => ["completed", "approved", "verified"].includes(key(status))
const isInProgress = (status) => ["in progress", "submitted for verification"].includes(key(status))
const taskDueDate = (task) => text(task?.dueDate || task?.plannedEndDate || task?.planDate)
const isOverdue = (task) => Boolean(taskDueDate(task) && taskDueDate(task) < new Date().toISOString().slice(0, 10) && !isComplete(task.status))
const statusForProgress = (progress) => progress >= 100 ? "Completed" : progress > 0 ? "In Progress" : "Not Started"
const escapeRegex = (value) => text(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const tokenRegex = (value) => new RegExp(`(^|,\\s*)${escapeRegex(value)}(\\s*,|$)`, "i")

const safeProject = (project, user) => {
  const tasks = list(project.workflowTasks).filter((task) => taskBelongsTo(task, user))
  return {
    id: project.id, name: project.name || "", code: project.apqpNo || project.rfqNo || project.partCode || project.id,
    customer: project.customer || "", partCode: project.partCode || "", plant: project.plant || "",
    projectLead: project.projectLead || "", projectLeadId: project.projectLeadId || "", endDate: project.endDate || "",
    sopDate: project.sopDate || "", status: project.status || "Active", progress: Number(project.progress || 0), tasks,
    summary: {
      total: tasks.length,
      completed: tasks.filter((task) => isComplete(task.status)).length,
      inProgress: tasks.filter((task) => isInProgress(task.status)).length,
      overdue: tasks.filter(isOverdue).length,
    },
  }
}

const safeMom = (mom, user) => ({
  id: String(mom._id),
  referenceNumber: mom.referenceNumber || `MOM-${String(mom._id).slice(-6).toUpperCase()}`,
  meetingName: mom.meetingName || "", date: mom.date || "", venue: mom.venue || "", agenda: mom.agenda || "", projectLink: mom.projectLink || "",
  actionItems: list(mom.actionItems).map((action, actionIndex) => ({ ...action, actionIndex, canEdit: actionBelongsTo(action, user) })),
})

exports.listMyWorks = async (req, res) => {
  try {
    const ids = [text(req.user.id), text(req.user.employeeCode)].filter(Boolean)
    const names = [text(req.user.name)].filter(Boolean)
    const taskIdentity = [
      ...ids.map((value) => ({ assigneeId: tokenRegex(value) })),
      ...names.map((value) => ({ assignedTo: tokenRegex(value) })),
    ]
    const momIdentity = [
      ...(req.user.employeeCode ? [{ employeeCode: req.user.employeeCode }, { "actionItems.responsibilityId": req.user.employeeCode }] : []),
      ...(req.user.id ? [{ "actionItems.responsibilityId": req.user.id }] : []),
      ...(req.user.name ? [{ dtplUsers: req.user.name }, { "actionItems.responsibilityName": new RegExp(`^${escapeRegex(req.user.name)}$`, "i") }] : []),
    ]
    const [projects, moms] = await Promise.all([
      Project.find({ archived: { $ne: true }, workflowTasks: { $elemMatch: { $or: taskIdentity } } }).select("id name apqpNo rfqNo partCode customer plant projectLead projectLeadId endDate sopDate status progress workflowTasks").lean(),
      Mom.find({ $or: momIdentity }).lean(),
    ])
    res.json({
      projects: projects.map((project) => safeProject(project, req.user)).filter((project) => project.tasks.length > 0),
      moms: moms.filter((mom) => momVisibleTo(mom, req.user)).map((mom) => safeMom(mom, req.user)),
    })
  } catch (error) {
    console.error("My Works list failed:", error)
    res.status(500).json({ message: "Failed to load assigned work" })
  }
}

exports.updateTask = async (req, res) => {
  let stored = null
  const reject = async (status, message) => {
    if (req.file?.path) await fs.promises.unlink(req.file.path).catch(() => null)
    return res.status(status).json({ message })
  }
  try {
    const project = await Project.findOne({ id: text(req.params.projectId), archived: { $ne: true } })
    if (!project) return reject(404, "Project not found")
    const task = list(project.workflowTasks).find((item) => text(item?.id) === text(req.params.taskId))
    if (!task) return reject(404, "Task not found")
    if (!taskBelongsTo(task, req.user)) return reject(403, "Only an assigned user can update this task")
    const progress = Number(req.body?.progress)
    const requestedStatus = text(req.body?.status)
    const remarks = text(req.body?.remarks)
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) return reject(400, "Progress must be between 0 and 100")
    if (!remarks) return reject(400, "Completion remarks are required")
    if (!["Not Started", "In Progress", "Completed"].includes(requestedStatus)) return reject(400, "Invalid task status")
    if ((requestedStatus === "Completed") !== (progress === 100) || (requestedStatus === "Not Started") !== (progress === 0)) {
      return reject(400, "Task status and progress do not form a valid transition")
    }
    if (isComplete(task.status) && task.verificationStatus !== "Returned for Correction") return reject(409, "A completed task cannot be moved backward")
    if (progress < Number(task.progress || 0)) return reject(409, "Task progress cannot be reduced")
    if (list(task.updates).some((update) => update.reviewStatus === "pending" && sameIdentity(update.updatedById, update.updatedBy, req.user))) {
      return reject(409, "This task already has an update awaiting verification")
    }
    const updateId = crypto.randomUUID()
    const timestamp = new Date().toISOString()
    const evidence = []
    if (req.file) {
      const uploaderFolder = storage.safeFolderSegment(req.user.name)
      stored = await storage.persistUpload(req.file.path, `project-${project._id}/${uploaderFolder}`, updateId, req.file.originalname)
      const fileId = crypto.randomUUID()
      project.projectFiles.push({
        id: fileId, name: req.file.originalname, storageKey: stored.storageKey, checksum: stored.checksum,
        taskId: task.id, taskName: task.name, phase: task.phase, department: task.department,
        uploadedBy: req.user.name, uploadedAt: timestamp, fileType: req.file.mimetype, fileSize: req.file.size,
        securityScanStatus: req.file.securityScan?.status === "clean" ? "CLEAN" : "BASIC_CHECK_ONLY", source: "my-works-evidence",
      })
      evidence.push({ id: fileId, name: req.file.originalname })
    }
    const submittedStatus = statusForProgress(progress)
    task.updates = [...list(task.updates), {
      id: updateId, updatedBy: req.user.name, updatedById: req.user.id, description: remarks, progress,
      status: submittedStatus, attachments: evidence.map((file) => file.name), attachmentIds: evidence.map((file) => file.id),
      date: timestamp, reviewStatus: "pending",
    }]
    task.verificationStatus = "Submitted for Verification"
    task.submittedAt = timestamp
    project.markModified("workflowTasks")
    project.markModified("projectFiles")
    project.updatedAt = new Date()
    await project.save()
    await recordActivity({ type: "project", category: "My Works", action: "TASK_UPDATE_SUBMITTED", actorId: req.user.id,
      actorName: req.user.name, employeeCode: req.user.employeeCode, actorRole: req.user.role,
      target: `${project.name} / ${task.name}`, details: `Submitted ${progress}% progress for verification`, projectId: project.id })
    res.json({ project: safeProject(project.toObject(), req.user), message: "Task update submitted for verification" })
  } catch (error) {
    if (req.file?.path && !stored) await fs.promises.unlink(req.file.path).catch(() => null)
    if (stored?.storageKey) await storage.remove(stored.storageKey).catch(() => null)
    console.error("My Works task update failed:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to update task" })
  }
}

exports.updateMomAction = async (req, res) => {
  let stored = null
  const reject = async (status, message) => {
    if (req.file?.path) await fs.promises.unlink(req.file.path).catch(() => null)
    return res.status(status).json({ message })
  }
  try {
    const mom = await Mom.findById(req.params.momId)
    const index = Number(req.params.actionIndex)
    const action = Number.isInteger(index) ? mom?.actionItems?.[index] : null
    if (!mom || !action) return reject(404, "MOM action point not found")
    if (!actionBelongsTo(action, req.user)) return reject(403, "Only the responsible user can update this action point")
    const status = text(req.body?.status)
    const progress = Number(req.body?.progress)
    const remark = text(req.body?.remark)
    if (!["Open", "In Progress", "Completed", "Blocked"].includes(status)) return reject(400, "Invalid action-point status")
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) return reject(400, "Progress must be between 0 and 100")
    if (!remark) return reject(400, "Remarks are required")
    if ((status === "Completed") !== (progress === 100)) return reject(400, "Completed actions must be 100%; 100% actions must be Completed")
    const timestamp = new Date().toISOString()
    const evidence = []
    if (req.file) {
      stored = await storage.persistUpload(req.file.path, `mom-${mom._id}`, crypto.randomUUID(), req.file.originalname)
      evidence.push({ id: crypto.randomUUID(), name: req.file.originalname, storageKey: stored.storageKey, checksum: stored.checksum, fileType: req.file.mimetype, fileSize: req.file.size, uploadedAt: timestamp, securityScanStatus: req.file.securityScan?.status === "clean" ? "CLEAN" : "BASIC_CHECK_ONLY" })
    }
    action.status = status
    action.progress = progress
    action.remark = remark
    action.evidence = [...list(action.evidence), ...evidence]
    action.history = [...list(action.history), { status, progress, remark, evidence: evidence.map((file) => ({ id: file.id, name: file.name })), updatedById: req.user.id, updatedBy: req.user.name, updatedAt: timestamp }]
    mom.markModified("actionItems")
    await mom.save()
    await recordActivity({ type: "project", category: "My Works", action: "MOM_ACTION_UPDATED", actorId: req.user.id,
      actorName: req.user.name, employeeCode: req.user.employeeCode, actorRole: req.user.role,
      target: `${mom.meetingName} / action ${index + 1}`, details: `Updated to ${status} at ${progress}%` })
    res.json({ mom: safeMom(mom.toObject(), req.user), message: "MOM action point updated" })
  } catch (error) {
    if (req.file?.path && !stored) await fs.promises.unlink(req.file.path).catch(() => null)
    if (stored?.storageKey) await storage.remove(stored.storageKey).catch(() => null)
    console.error("My Works MOM update failed:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to update MOM action" })
  }
}

exports._test = { taskBelongsTo, actionBelongsTo, safeProject, safeMom, statusForProgress, isOverdue, tokenRegex }
