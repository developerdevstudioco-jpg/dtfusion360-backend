const Project = require("../models/Project")
const User = require("../models/Users")
const Task = require("../models/Task")
const Department = require("../models/Department")
const Conversation = require("../models/Conversation")
const MessageAuditLog = require("../models/MessageAuditLog")
const mongoose = require("mongoose")
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const { sendProjectCreationEmail } = require("../services/projectCreationEmailService")
const { recordActivity } = require("../services/activityLogService")
const projectFileStorage = require("../services/repositoryStorageService")

const PROJECT_NOTIFICATION_ROLE_KEYS = new Set(["manager", "deputymanager", "assistantmanager"])
const PROJECT_ARCHIVE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const PROJECT_APPROVER_ROLE_KEYS = new Set([
  "assistantmanager",
  "deputymanager",
  "manager",
  "agm",
  "dgm",
  "gm",
  "planthead",
  "admin",
  "plantadmin",
  "superadmin",
  "asstvp",
  "vp",
  "coo",
  "cto",
  "ceo",
  "cfo",
  "vicechairman",
  "chairman",
])
const PROJECT_EDITABLE_FIELDS = [
  "plantId",
  "plant",
  "customer",
  "name",
  "rfqNo",
  "apqpNo",
  "vehicleModel",
  "partCode",
  "sopDate",
  "sopVolume",
  "startDate",
  "endDate",
  "projectLeadId",
  "projectLead",
  "departmentId",
  "cftMemberIds",
  "cftMembers",
  "status",
  "description",
  "selectedTasks",
  "drs",
  "workflowTasks",
  "projectFiles",
  "notifiedUserIds",
  "notificationChannels",
  "phase",
  "progress",
  "monthlyForecast",
]

const DIRECT_APPROVAL_REQUIRED_FIELDS = [
  "plantId",
  "plant",
  "customer",
  "name",
  "rfqNo",
  "apqpNo",
  "vehicleModel",
  "partCode",
  "sopDate",
  "sopVolume",
  "startDate",
  "endDate",
  "projectLeadId",
  "projectLead",
  "departmentId",
  "cftMemberIds",
  "cftMembers",
  "description",
  "selectedTasks",
  "drs",
  "notifiedUserIds",
  "notificationChannels",
]

const normalizeString = (value) => (typeof value === "string" ? value.trim() : "")

const normalizeProjectName = (value) => normalizeString(value).replace(/\s+/g, " ")
const getProjectNameKey = (value) => normalizeProjectName(value).toLowerCase()

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const findProjectWithDuplicateName = async (name, excludeProjectId = "") => {
  const normalizedName = normalizeProjectName(name)
  if (!normalizedName) return null

  const namePattern = normalizedName
    .split(" ")
    .map(escapeRegExp)
    .join("\\s+")
  const query = { name: new RegExp(`^\\s*${namePattern}\\s*$`, "i") }
  if (excludeProjectId) query.id = { $ne: excludeProjectId }
  return Project.findOne(query).select("id name").lean()
}

const normalizeStringArray = (value) => {
  if (Array.isArray(value)) {
    return value
      .filter((entry) => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(Boolean)
  }

  if (typeof value === "string" && value.trim().length > 0) {
    return [value.trim()]
  }

  return []
}

const normalizeMonthlyForecast = (value) => {
  const source = value instanceof Map
    ? Object.fromEntries(value.entries())
    : value && typeof value === "object" && !Array.isArray(value) ? value : {}

  return Object.fromEntries(
    Object.entries(source)
      .filter(([month, quantity]) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && quantity !== "" && quantity !== null && quantity !== undefined)
      .map(([month, quantity]) => [month, String(quantity).trim()])
      .filter(([, quantity]) => quantity !== "" && Number.isFinite(Number(quantity)) && Number(quantity) >= 0)
  )
}

const normalizeArray = (value) => (Array.isArray(value) ? value : [])

const DATE_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

const normalizeDateKey = (value, fieldName) => {
  const raw = normalizeString(value)
  const normalized = /^\d{4}-\d{2}-\d{2}T/.test(raw) ? raw.slice(0, 10) : raw
  if (!normalized) return ""
  if (!DATE_KEY_PATTERN.test(normalized)) {
    throw Object.assign(new Error(`${fieldName} must use YYYY-MM-DD format`), { statusCode: 400 })
  }
  const [year, month, day] = normalized.split("-").map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw Object.assign(new Error(`${fieldName} is not a valid calendar date`), { statusCode: 400 })
  }
  return normalized
}

const normalizeWorkflowTasks = (value) => normalizeArray(value).map((task, index) => {
  if (!task || typeof task !== "object" || Array.isArray(task)) return task

  const plannedStartDate = normalizeDateKey(task.plannedStartDate || task.planDate, `workflowTasks[${index}].plannedStartDate`)
  const plannedEndDate = normalizeDateKey(task.plannedEndDate || task.dueDate, `workflowTasks[${index}].plannedEndDate`)
  const actualStartDate = normalizeDateKey(task.actualStartDate, `workflowTasks[${index}].actualStartDate`)
  const actualCompletionDate = normalizeDateKey(
    task.actualCompletionDate || task.actualEndDate || task.actualDate,
    `workflowTasks[${index}].actualCompletionDate`,
  )

  if (plannedStartDate && plannedEndDate && plannedStartDate > plannedEndDate) {
    throw Object.assign(new Error(`Planned start date cannot be later than planned end date for ${task.name || `task ${index + 1}`}`), { statusCode: 400 })
  }
  if (actualCompletionDate && !actualStartDate) {
    throw Object.assign(new Error(`Actual start date is required before actual completion date for ${task.name || `task ${index + 1}`}`), { statusCode: 400 })
  }
  if (actualStartDate && actualCompletionDate && actualStartDate > actualCompletionDate) {
    throw Object.assign(new Error(`Actual start date cannot be later than actual completion date for ${task.name || `task ${index + 1}`}`), { statusCode: 400 })
  }

  const executionStatus = actualCompletionDate ? "Completed" : actualStartDate ? "In Progress" : "Not Started"
  const approvalStatus = normalizeString(task.approvalStatus) || (["Approved", "Rejected"].includes(task.status) ? task.status : "")

  return {
    ...task,
    planDate: plannedStartDate,
    dueDate: plannedEndDate,
    plannedStartDate,
    plannedEndDate,
    actualStartDate,
    actualCompletionDate,
    actualEndDate: actualCompletionDate,
    executionStatus,
    approvalStatus,
    status: approvalStatus || executionStatus,
  }
})

const mergeProjectFiles = (existing, incoming) => {
  const existingById = new Map(normalizeArray(existing).map((file) => [normalizeString(file?.id), file]))
  return normalizeArray(incoming).map((file) => {
    const stored = existingById.get(normalizeString(file?.id))
    return stored?.storageKey && !file?.storageKey ? { ...file, storageKey: stored.storageKey } : file
  })
}

const formatProjectFile = (file = {}, projectId = "") => {
  const id = normalizeString(file.id)
  const durableUrl = id && projectId
    ? `/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(id)}/content`
    : normalizeString(file.url)
  const { storageKey: _storageKey, ...safeFile } = file
  return { ...safeFile, id, url: durableUrl }
}

const comparableProjectValue = (value) => {
  if (value == null) {
    return ""
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value).trim()
  }

  return JSON.stringify(value)
}

const normalizeRoleKey = (value) => (
  typeof value === "string"
    ? value.toLowerCase().replace(/[^a-z0-9]/g, "")
    : ""
)

const formatPendingApprovalRequest = (request) => {
  if (!request || typeof request !== "object") {
    return null
  }

  return {
    id: normalizeString(request.id),
    type: normalizeString(request.type),
    status: normalizeString(request.status) || "pending",
    requestedById: normalizeString(request.requestedById),
    requestedByName: normalizeString(request.requestedByName),
    requestedAt: request.requestedAt ? new Date(request.requestedAt).toISOString() : "",
    reason: normalizeString(request.reason),
    proposedChanges: request.proposedChanges && typeof request.proposedChanges === "object"
      ? request.proposedChanges
      : undefined,
    approvedById: normalizeString(request.approvedById),
    approvedByName: normalizeString(request.approvedByName),
    approvedAt: request.approvedAt ? new Date(request.approvedAt).toISOString() : "",
    rejectedById: normalizeString(request.rejectedById),
    rejectedByName: normalizeString(request.rejectedByName),
    rejectedAt: request.rejectedAt ? new Date(request.rejectedAt).toISOString() : "",
    rejectionReason: normalizeString(request.rejectionReason),
  }
}

const formatProject = (project, detailsLoaded = true) => ({
  id: project.id || project._id?.toString(),
  customer: project.customer || "",
  name: project.name || "",
  plantId: project.plantId || "",
  plant: project.plant || "",
  rfqNo: project.rfqNo || "",
  apqpNo: project.apqpNo || "",
  vehicleModel: project.vehicleModel || "",
  partCode: project.partCode || "",
  sopDate: project.sopDate || "",
  sopVolume: project.sopVolume || "",
  startDate: project.startDate || "",
  endDate: project.endDate || "",
  projectLeadId: project.projectLeadId || "",
  projectLead: project.projectLead || "",
  departmentId: project.departmentId || "",
  cftMemberIds: normalizeStringArray(project.cftMemberIds),
  cftMembers: normalizeStringArray(project.cftMembers),
  cftAssignments: normalizeArray(project.cftAssignments).map((assignment) => ({
    functionId: normalizeString(assignment?.functionId),
    functionName: normalizeString(assignment?.functionName),
    responsibility: normalizeString(assignment?.responsibility),
    memberId: normalizeString(assignment?.memberId),
    memberName: normalizeString(assignment?.memberName),
  })),
  cftFormation: {
    projectLeadId: normalizeString(project.cftFormation?.projectLeadId),
    projectLeadName: normalizeString(project.cftFormation?.projectLeadName),
    departments: normalizeArray(project.cftFormation?.departments).map((department) => ({
      departmentId: normalizeString(department?.departmentId),
      departmentName: normalizeString(department?.departmentName),
      managerId: normalizeString(department?.managerId),
      managerName: normalizeString(department?.managerName),
      engineers: normalizeArray(department?.engineers).map((engineer) => ({
        id: normalizeString(engineer?.id), name: normalizeString(engineer?.name), role: normalizeString(engineer?.role),
      })),
    })),
  },
  cftMemberHistory: normalizeArray(project.cftMemberHistory).map((entry) => ({
    ...entry,
    replacedAt: entry?.replacedAt ? new Date(entry.replacedAt).toISOString() : "",
  })),
  status: project.status || "Active",
  description: project.description || "",
  selectedTasks: normalizeStringArray(project.selectedTasks),
  drs: normalizeArray(project.drs),
  workflowTasks: normalizeArray(project.workflowTasks),
  tasksAssignedAt: project.tasksAssignedAt ? new Date(project.tasksAssignedAt).toISOString() : undefined,
  tasksAssignedById: project.tasksAssignedById || "",
  tasksAssignedByName: project.tasksAssignedByName || "",
  projectFiles: normalizeArray(project.projectFiles).map((file) => formatProjectFile(file, project.id || project._id?.toString())),
  notifiedUserIds: normalizeStringArray(project.notifiedUserIds),
  notificationChannels: normalizeStringArray(project.notificationChannels),
  phase: project.phase || "",
  progress: typeof project.progress === "number" ? project.progress : 0,
  monthlyForecast: normalizeMonthlyForecast(project.monthlyForecast),
  createdById: project.createdById || "",
  createdByName: project.createdByName || "",
  pendingApprovalRequest: formatPendingApprovalRequest(project.pendingApprovalRequest),
  archived: project.archived === true,
  archivedAt: project.archivedAt ? new Date(project.archivedAt).toISOString() : undefined,
  archivedById: project.archivedById || "",
  archivedByName: project.archivedByName || "",
  purgeAt: project.purgeAt ? new Date(project.purgeAt).toISOString() : undefined,
  createdAt: project.createdAt ? new Date(project.createdAt).toISOString() : new Date().toISOString(),
  detailsLoaded,
})

const isApproverRole = (role) => PROJECT_APPROVER_ROLE_KEYS.has(normalizeRoleKey(role))
const isDeputyManagerRole = (role) => normalizeRoleKey(role) === "deputymanager"
const isSuperAdminRole = (role) => normalizeRoleKey(role) === "superadmin"
const taskValues = (value) => normalizeString(value).split(",").map((item) => item.trim()).filter(Boolean)
const isTaskAssignee = (task, user) => {
  const ids = new Set([user?._id?.toString(), user?.id, user?.employeeCode].map(normalizeString).filter(Boolean))
  const names = new Set([normalizeString(user?.name).toLowerCase()].filter(Boolean))
  return taskValues(task?.assigneeId).some((value) => ids.has(value)) ||
    taskValues(task?.assignedTo).some((value) => names.has(value.toLowerCase()))
}

const getAccessiblePlantIds = (user) => normalizeStringArray(user?.plantIds ?? user?.plant)

const canAccessPlant = (user, plantId) => {
  if (isSuperAdminRole(user?.role)) {
    return true
  }

  return Boolean(plantId) && getAccessiblePlantIds(user).includes(plantId)
}

const getScopedPlantIds = (user, requestedPlantIds = []) => {
  const normalizedRequestedPlantIds = normalizeStringArray(requestedPlantIds)

  if (isSuperAdminRole(user?.role)) {
    return normalizedRequestedPlantIds
  }

  const accessiblePlantIds = getAccessiblePlantIds(user)

  if (normalizedRequestedPlantIds.length === 0) {
    return accessiblePlantIds
  }

  return normalizedRequestedPlantIds.filter((plantId) => accessiblePlantIds.includes(plantId))
}

const normalizeProjectEditChanges = (value) => {
  if (!value || typeof value !== "object") {
    return {}
  }

  const changes = {}

  for (const field of PROJECT_EDITABLE_FIELDS) {
    if (!(field in value)) {
      continue
    }

    if (["progress"].includes(field)) {
      if (typeof value[field] === "number" || typeof value[field] === "string") {
        changes[field] = Number(value[field]) || 0
      }
      continue
    }

    if (["cftMemberIds", "cftMembers", "selectedTasks", "notifiedUserIds", "notificationChannels"].includes(field)) {
      changes[field] = normalizeStringArray(value[field])
      continue
    }

    if (["drs", "workflowTasks", "projectFiles"].includes(field)) {
      changes[field] = field === "workflowTasks" ? normalizeWorkflowTasks(value[field]) : normalizeArray(value[field])
      continue
    }

    if (field === "monthlyForecast") {
      changes[field] = normalizeMonthlyForecast(value[field])
      continue
    }

    if (typeof value[field] === "string" || typeof value[field] === "number") {
      changes[field] = String(value[field]).trim()
    }
  }

  return changes
}

const applyProjectChanges = (project, updates) => {
  if (typeof updates.plantId === "string") project.plantId = updates.plantId.trim()
  if (typeof updates.plant === "string") project.plant = updates.plant.trim()
  if (typeof updates.customer === "string") project.customer = updates.customer.trim()
  if (typeof updates.name === "string") {
    project.name = normalizeProjectName(updates.name)
    project.nameKey = getProjectNameKey(updates.name)
  }
  if (typeof updates.rfqNo === "string") project.rfqNo = updates.rfqNo.trim()
  if (typeof updates.apqpNo === "string") project.apqpNo = updates.apqpNo.trim()
  if (typeof updates.vehicleModel === "string") project.vehicleModel = updates.vehicleModel.trim()
  if (typeof updates.partCode === "string") project.partCode = updates.partCode.trim()
  if (typeof updates.sopDate === "string") project.sopDate = updates.sopDate.trim()
  if (typeof updates.sopVolume === "string" || typeof updates.sopVolume === "number") project.sopVolume = String(updates.sopVolume).trim()
  if (typeof updates.startDate === "string") project.startDate = updates.startDate.trim()
  if (typeof updates.endDate === "string") project.endDate = updates.endDate.trim()
  if (typeof updates.projectLeadId === "string") project.projectLeadId = updates.projectLeadId.trim()
  if (typeof updates.projectLead === "string") project.projectLead = updates.projectLead.trim()
  if (typeof updates.departmentId === "string") project.departmentId = updates.departmentId.trim()
  if ("cftMemberIds" in updates) project.cftMemberIds = normalizeStringArray(updates.cftMemberIds)
  if ("cftMembers" in updates) project.cftMembers = normalizeStringArray(updates.cftMembers)
  if (typeof updates.status === "string") project.status = updates.status.trim()
  if (typeof updates.description === "string") project.description = updates.description.trim()
  if ("selectedTasks" in updates) project.selectedTasks = normalizeStringArray(updates.selectedTasks)
  if ("drs" in updates) project.drs = normalizeArray(updates.drs)
  if ("workflowTasks" in updates) project.workflowTasks = normalizeWorkflowTasks(updates.workflowTasks)
  if ("projectFiles" in updates) project.projectFiles = mergeProjectFiles(project.projectFiles, updates.projectFiles)
  if ("notifiedUserIds" in updates) project.notifiedUserIds = normalizeStringArray(updates.notifiedUserIds)
  if ("notificationChannels" in updates) project.notificationChannels = normalizeStringArray(updates.notificationChannels)
  if (typeof updates.phase === "string") project.phase = updates.phase.trim()
  if (typeof updates.progress === "number" || typeof updates.progress === "string") project.progress = Number(updates.progress) || 0
  if ("monthlyForecast" in updates) project.monthlyForecast = normalizeMonthlyForecast(updates.monthlyForecast)
}

const hasDirectProjectEditChanges = (project, updates) => DIRECT_APPROVAL_REQUIRED_FIELDS.some((field) => {
  if (!(field in updates)) {
    return false
  }

  const nextValue = comparableProjectValue(updates[field])
  const currentValue = comparableProjectValue(project[field])
  return nextValue !== currentValue
})

const hasWorkflowTaskDateChanges = (currentTasks, nextTasks) => {
  if (!Array.isArray(nextTasks)) return false
  const currentById = new Map(normalizeArray(currentTasks).map((task) => [normalizeString(task?.id), task]))
  return nextTasks.some((task) => {
    const current = currentById.get(normalizeString(task?.id))
    if (!current) return false
    return ["planDate", "dueDate", "plannedStartDate", "plannedEndDate"].some(
      (field) => normalizeString(task?.[field]) !== normalizeString(current?.[field])
    )
  })
}

const getCurrentUserFromRequest = async (req, { required = true } = {}) => {
  if (!req.user?.id) {
    if (required) {
      throw Object.assign(new Error("Authentication required"), { statusCode: 401 })
    }
    return null
  }
  const user = await User.findById(req.user.id)

  if (!user) {
    throw Object.assign(new Error("User not found"), { statusCode: 401 })
  }

  if (user.isActive === false) {
    throw Object.assign(new Error("User is inactive"), { statusCode: 403 })
  }

  return user
}

const isResearchDepartmentName = (value) => {
  const key = normalizeRoleKey(value)
  return ["rd", "npd", "researchdevelopment", "researchanddevelopment", "researchdevelopmentdepartment", "researchanddevelopmentdepartment"].includes(key)
}

const isResearchDepartmentUser = async (user) => {
  const directNames = [...normalizeStringArray(user?.department), ...normalizeStringArray(user?.departments)]
  if (directNames.some(isResearchDepartmentName)) return true
  const departmentIds = normalizeStringArray(user?.departmentIds)
  if (departmentIds.length === 0) return false
  const departments = await Department.find({ id: { $in: departmentIds } }).select("name").lean()
  return departments.some((department) => isResearchDepartmentName(department.name))
}

const hasProjectCftAuthority = (user, project) => isApproverRole(user?.role)
  || normalizeString(project.createdById) === String(user?._id)
  || normalizeString(project.projectLeadId) === String(user?._id)
  || normalizeString(project.projectLead) === normalizeString(user?.name)

const requireProjectCftAuthority = async (user, project) => {
  if (!canAccessPlant(user, project.plantId)) {
    throw Object.assign(new Error("This project is outside your plant access"), { statusCode: 403 })
  }
  const isAllowedDepartment = isSuperAdminRole(user?.role) || await isResearchDepartmentUser(user)
  if (!isAllowedDepartment || !hasProjectCftAuthority(user, project)) {
    throw Object.assign(new Error("Only authorized R&D or NPD project users can configure the CFT and assign tasks"), { statusCode: 403 })
  }
}

const notifyProjectCreationRecipients = async (project) => {
  const notificationChannels = normalizeStringArray(project.notificationChannels)

  if (!notificationChannels.includes("email")) {
    return
  }

  const recipients = await User.find({
    isActive: true,
    plantIds: project.plantId,
  }).select("name email role")

  const managerRecipients = recipients.filter((user) =>
    user.email && PROJECT_NOTIFICATION_ROLE_KEYS.has(normalizeRoleKey(user.role))
  )

  if (managerRecipients.length === 0) {
    return
  }

  const drNumbers = normalizeArray(project.drs)
    .map((dr) => dr?.number || dr?.fileName || "")
    .filter(Boolean)

  const cftMembers = normalizeStringArray(project.cftMembers)

  await Promise.allSettled(
    managerRecipients.map((recipient) =>
      sendProjectCreationEmail({
        to: recipient.email,
        recipientName: recipient.name,
        project: {
          name: project.name,
          plant: project.plant,
          customer: project.customer,
          projectLead: project.projectLead,
          sopDate: project.sopDate,
          partCode: project.partCode,
        },
        drNumbers,
        cftMembers,
      })
    )
  )
}

const createProjectCommunicationChannel = async (project, currentUser) => {
  const rawMemberIds = [project.projectLeadId, ...normalizeStringArray(project.cftMemberIds), String(currentUser._id), currentUser.employeeCode].filter(Boolean)
  const objectIds = rawMemberIds.filter((value) => mongoose.isValidObjectId(value))
  const linkedUsers = await User.find({
    isActive: true,
    $or: [
      { employeeCode: { $in: rawMemberIds } },
      ...(objectIds.length ? [{ _id: { $in: objectIds } }] : []),
    ],
  }).select("employeeCode").lean()
  const participants = [...new Set(linkedUsers.map((user) => user.employeeCode).filter(Boolean))]
  if (!participants.includes(currentUser.employeeCode)) participants.push(currentUser.employeeCode)
  const channel = await Conversation.create({
    name: `${project.id} · ${project.name}`,
    description: project.description || `Project communication channel for ${project.name}`,
    channelType: "PROJECT",
    participants,
    members: participants.map((userId) => ({ userId, role: userId === currentUser.employeeCode ? "OWNER" : "MEMBER" })),
    projectId: project.id,
    plantId: project.plantId,
    departmentId: project.departmentId || null,
    createdBy: currentUser.employeeCode,
  })
  await MessageAuditLog.create({ conversationId: String(channel._id), action: "CHANNEL_CREATED", performedBy: currentUser.employeeCode, newValue: { projectId: project.id, name: channel.name } })
  return channel
}

const ensureProjectExists = async (id) => {
  const project = await Project.findOne({ id })

  if (!project) {
    throw Object.assign(new Error("Project not found"), { statusCode: 404 })
  }

  return project
}

const archiveProjectForRestore = async (project, currentUser) => {
  const archivedAt = new Date()
  project.archived = true
  project.archivedAt = archivedAt
  project.archivedById = String(currentUser._id)
  project.archivedByName = currentUser.name
  project.purgeAt = new Date(archivedAt.getTime() + PROJECT_ARCHIVE_RETENTION_MS)
  project.pendingApprovalRequest = null
  project.updatedAt = archivedAt
  await project.save()

  const channel = await Conversation.findOneAndUpdate(
    { projectId: project.id, channelType: "PROJECT", status: { $ne: "ARCHIVED" } },
    { status: "ARCHIVED", updatedAt: archivedAt },
    { new: true },
  )
  if (channel) {
    await MessageAuditLog.create({
      conversationId: String(channel._id),
      action: "CHANNEL_ARCHIVED",
      performedBy: currentUser.employeeCode,
      newValue: { projectArchived: true, purgeAt: project.purgeAt },
    })
  }

  void recordActivity({
    type: "project", category: "Project Archive", action: "Project Archived",
    actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
    target: project.id, details: `${project.name} archived for 30 days`, status: "Success", severity: "Warning",
    plantId: project.plantId, projectId: project.id,
  })

  return project
}

exports.listProjects = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const plantIds = normalizeStringArray(req.body?.plantIds)
    const scopedPlantIds = getScopedPlantIds(currentUser, plantIds)
    const query = isSuperAdminRole(currentUser.role) && scopedPlantIds.length === 0
      ? {}
      : { plantId: { $in: scopedPlantIds } }
    if (req.body?.includeArchived !== true) query.archived = { $ne: true }

    // Lists only need project metadata. The embedded workflow/file/DR arrays can
    // make this response many megabytes and are loaded from the detail route.
    const projects = await Project.find(query)
      .select("-workflowTasks -projectFiles -drs")
      .sort({ createdAt: -1 })
      .lean()
    res.json(projects.map((project) => formatProject(project, false)))
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) {
      console.error("Error listing projects:", error)
    }
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to fetch projects" })
  }
}

const splitTaskAssignees = (value) => (
  typeof value === "string"
    ? value.split(",").map((entry) => entry.trim()).filter(Boolean)
    : []
)

const isCompletedTask = (task) => normalizeString(task?.executionStatus).toLowerCase() === "completed"
  || Boolean(normalizeString(task?.actualCompletionDate || task?.actualEndDate || task?.actualDate))

exports.getDashboardSummary = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const requestedPlantIds = normalizeStringArray(req.body?.plantIds)
    const scopedPlantIds = getScopedPlantIds(currentUser, requestedPlantIds)
    const projectQuery = isSuperAdminRole(currentUser.role) && scopedPlantIds.length === 0
      ? {}
      : { plantId: { $in: scopedPlantIds } }
    projectQuery.archived = { $ne: true }
    const projects = await Project.find(projectQuery).select("status phase workflowTasks").lean()

    const userTeams = normalizeStringArray(currentUser.teams)
    const userDepartmentIds = normalizeStringArray(currentUser.departmentIds)
    const peerQuery = { _id: { $ne: currentUser._id }, isActive: { $ne: false } }
    if (scopedPlantIds.length > 0) peerQuery.plantIds = { $in: scopedPlantIds }
    if (userTeams.length > 0) peerQuery.teams = { $in: userTeams }
    else if (userDepartmentIds.length > 0) peerQuery.departmentIds = { $in: userDepartmentIds }

    const peers = await User.find(peerQuery).select("_id name employeeCode").lean()
    const myAssignmentKeys = new Set([
      String(currentUser._id),
      normalizeString(currentUser.name),
      normalizeString(currentUser.employeeCode),
    ].filter(Boolean))
    const teamAssignmentKeys = new Set(peers.flatMap((peer) => [
      String(peer._id),
      normalizeString(peer.name),
      normalizeString(peer.employeeCode),
    ]).filter(Boolean))

    let myTasks = 0
    let teamTasks = 0
    let overdueItems = 0
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    for (const project of projects) {
      for (const task of normalizeArray(project.workflowTasks)) {
        const assignmentKeys = [
          ...splitTaskAssignees(task?.assigneeId),
          ...splitTaskAssignees(task?.assignedTo),
        ]
        const isMine = assignmentKeys.some((key) => myAssignmentKeys.has(key))
        const isTeamTask = !isMine && assignmentKeys.some((key) => teamAssignmentKeys.has(key))
        if (isMine) myTasks += 1
        if (isTeamTask) teamTasks += 1

        const dueDateValue = normalizeString(task?.dueDate) || normalizeString(task?.planDate)
        const dueDate = dueDateValue ? new Date(dueDateValue) : null
        if ((isMine || isTeamTask) && !isCompletedTask(task) && dueDate && !Number.isNaN(dueDate.getTime()) && dueDate < today) {
          overdueItems += 1
        }
      }
    }

    const projectsByPhase = projects.reduce((counts, project) => {
      const phase = normalizeString(project.phase) || "Unknown"
      counts[phase] = (counts[phase] || 0) + 1
      return counts
    }, {})

    res.json({
      totalProjects: projects.length,
      activeProjects: projects.filter((project) => normalizeString(project.status).toLowerCase() === "active").length,
      inProgressProjects: projects.filter((project) => normalizeString(project.status).toLowerCase() === "in progress").length,
      myTasks,
      teamTasks,
      overdueItems,
      projectsByPhase,
    })
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) console.error("Error loading dashboard summary:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to load dashboard summary" })
  }
}

exports.getProject = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await Project.findOne({ id: normalizeString(req.params.id) }).lean()

    if (!project) {
      return res.status(404).json({ message: "Project not found" })
    }

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "This project is outside your plant access" })
    }

    res.json(formatProject(project, true))
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) {
      console.error("Error loading project:", error)
    }
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to load project" })
  }
}

exports.uploadProjectFile = async (req, res) => {
  let stored = null
  const rejectUpload = async (status, message) => {
    if (req.file?.path) await fs.promises.unlink(req.file.path).catch(() => null)
    req.file = undefined
    return res.status(status).json({ message })
  }
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await Project.findOne({ id: normalizeString(req.params.id) })
    if (!project) return rejectUpload(404, "Project not found")
    if (!canAccessPlant(currentUser, project.plantId)) return rejectUpload(403, "This project is outside your plant access")
    if (!req.file) return rejectUpload(400, "A file is required")

    const taskId = normalizeString(req.body.taskId)
    const task = normalizeArray(project.workflowTasks).find((item) => normalizeString(item?.id) === taskId)
    if (!task) return rejectUpload(404, "Project task not found")
    if (!isTaskAssignee(task, currentUser) && !isApproverRole(currentUser.role)) {
      return rejectUpload(403, "Only the assigned user or a manager-level approver can attach files to this task")
    }

    const fileId = crypto.randomUUID()
    const uploaderFolder = projectFileStorage.safeFolderSegment(currentUser.name)
    stored = await projectFileStorage.persistUpload(req.file.path, `project-${project._id}/${uploaderFolder}`, fileId, req.file.originalname)
    const projectFile = {
      id: fileId,
      name: req.file.originalname,
      storageKey: stored.storageKey,
      taskId,
      taskName: normalizeString(task.name),
      phase: normalizeString(task.phase),
      department: normalizeString(task.department),
      uploadedBy: currentUser.name,
      uploadedById: currentUser._id.toString(),
      uploadedAt: new Date().toISOString(),
      source: "project-task",
      fileType: req.file.mimetype,
      fileSize: req.file.size,
      securityScanStatus: req.file.securityScan?.status === "clean" ? "CLEAN" : "BASIC_CHECK_ONLY",
    }
    project.projectFiles = [...normalizeArray(project.projectFiles), projectFile]
    project.updatedAt = new Date()
    await project.save()
    stored = null
    res.status(201).json(formatProjectFile(projectFile, project.id))
  } catch (error) {
    if (req.file?.path && !stored) await fs.promises.unlink(req.file.path).catch(() => null)
    if (stored) await projectFileStorage.remove(stored.storageKey).catch(() => null)
    console.error("Error uploading project file:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to upload project file" })
  }
}

exports.submitTaskUpdate = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await Project.findOne({ id: normalizeString(req.params.id) })
    if (!project) return res.status(404).json({ message: "Project not found" })
    if (!canAccessPlant(currentUser, project.plantId)) return res.status(403).json({ message: "This project is outside your plant access" })

    const taskId = normalizeString(req.params.taskId)
    const task = normalizeArray(project.workflowTasks).find((item) => normalizeString(item?.id) === taskId)
    if (!task) return res.status(404).json({ message: "Project task not found" })
    if (!isTaskAssignee(task, currentUser) && !isApproverRole(currentUser.role)) {
      return res.status(403).json({ message: "Only the assigned user or a manager-level approver can submit this task update" })
    }

    const description = normalizeString(req.body.description)
    const progress = Number(req.body.progress)
    if (!description) return res.status(400).json({ message: "Work description is required" })
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) return res.status(400).json({ message: "Progress must be between 0 and 100" })
    const hasPendingUpdate = normalizeArray(task.updates).some((update) =>
      normalizeString(update?.reviewStatus).toLowerCase() === "pending" &&
      (normalizeString(update?.updatedById) === currentUser._id.toString() || normalizeString(update?.updatedBy).toLowerCase() === normalizeString(currentUser.name).toLowerCase())
    )
    if (hasPendingUpdate) return res.status(409).json({ message: "This task already has your update awaiting manager verification" })

    const requestedAttachmentIds = normalizeStringArray(req.body.attachmentIds)
    const ownedFiles = normalizeArray(project.projectFiles).filter((file) =>
      requestedAttachmentIds.includes(normalizeString(file?.id)) &&
      normalizeString(file?.taskId) === taskId &&
      (normalizeString(file?.uploadedById) === currentUser._id.toString() || normalizeString(file?.uploadedBy).toLowerCase() === normalizeString(currentUser.name).toLowerCase())
    )
    if (ownedFiles.length !== requestedAttachmentIds.length) {
      return res.status(400).json({ message: "One or more task attachments are invalid or belong to another user" })
    }

    const requestedDate = normalizeString(req.body.date)
    const parsedDate = requestedDate ? new Date(requestedDate) : new Date()
    const updateDate = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
    const status = progress >= 100 ? "Completed" : progress > 0 ? "In Progress" : "Pending"
    task.updates = [...normalizeArray(task.updates), {
      id: crypto.randomUUID(),
      updatedBy: currentUser.name,
      updatedById: currentUser._id.toString(),
      description,
      progress,
      status,
      attachments: ownedFiles.map((file) => normalizeString(file.name)),
      attachmentIds: ownedFiles.map((file) => normalizeString(file.id)),
      date: updateDate,
      reviewStatus: "pending",
    }]
    task.verificationStatus = "Submitted for Verification"
    task.submittedAt = new Date().toISOString()
    project.markModified("workflowTasks")
    project.updatedAt = new Date()
    await project.save()
    res.json(formatProject(project, true))
  } catch (error) {
    console.error("Error submitting project task update:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to submit task update" })
  }
}

exports.deleteProjectFile = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await Project.findOne({ id: normalizeString(req.params.id) })
    if (!project) return res.status(404).json({ message: "Project not found" })
    if (!canAccessPlant(currentUser, project.plantId)) return res.status(403).json({ message: "This project is outside your plant access" })

    const fileId = normalizeString(req.params.fileId)
    const file = normalizeArray(project.projectFiles).find((item) => normalizeString(item?.id) === fileId)
    if (!file) return res.status(404).json({ message: "Project file not found" })
    if (normalizeString(file.uploadedBy) !== normalizeString(currentUser.name) && !isApproverRole(currentUser.role)) {
      return res.status(403).json({ message: "Only the uploader or a manager-level approver can remove this file" })
    }

    project.projectFiles = normalizeArray(project.projectFiles).filter((item) => normalizeString(item?.id) !== fileId)
    project.updatedAt = new Date()
    await project.save()
    if (file.storageKey) await projectFileStorage.remove(file.storageKey).catch((error) => console.error("Failed to remove project file content:", error))
    res.status(204).end()
  } catch (error) {
    console.error("Error deleting project file:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to delete project file" })
  }
}

exports.getProjectFileContent = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await Project.findOne({ id: normalizeString(req.params.id) }).lean()
    if (!project) return res.status(404).json({ message: "Project not found" })
    if (!canAccessPlant(currentUser, project.plantId)) return res.status(403).json({ message: "This project is outside your plant access" })
    const file = normalizeArray(project.projectFiles).find((item) => normalizeString(item?.id) === normalizeString(req.params.fileId))
    if (!file) return res.status(404).json({ message: "Project file not found" })
    if (file.source === "my-works-evidence") {
      const evidenceTask = normalizeArray(project.workflowTasks).find((task) => normalizeString(task?.id) === normalizeString(file.taskId))
      const assignedIds = normalizeString(evidenceTask?.assigneeId).split(",").map((value) => value.trim()).filter(Boolean)
      const assignedNames = normalizeString(evidenceTask?.assignedTo).split(",").map((value) => value.trim().toLowerCase()).filter(Boolean)
      const canReadEvidence = assignedIds.includes(String(currentUser.id)) || assignedIds.includes(String(currentUser.employeeCode)) ||
        assignedNames.includes(normalizeString(currentUser.name).toLowerCase()) || isApproverRole(currentUser.role) ||
        normalizeString(project.createdById) === String(currentUser.id) || normalizeString(project.projectLeadId) === String(currentUser.id)
      if (!canReadEvidence) return res.status(403).json({ message: "You are not authorized to access this task evidence" })
    }
    if (!file.storageKey) return res.status(410).json({ message: "This legacy attachment was saved only in the original browser and must be uploaded again." })
    const location = await projectFileStorage.locate(file.storageKey)
    if (!location) return res.status(404).json({ message: "The stored project file is unavailable. Upload it again to restore this attachment." })

    const fileName = normalizeString(file.name) || "project-file"
    const mimeType = normalizeString(file.fileType) || (path.extname(fileName).toLowerCase() === ".pdf" ? "application/pdf" : "application/octet-stream")
    const download = req.query.disposition === "attachment"
    const fallbackName = fileName.replace(/["\\\r\n]/g, "_")
    res.setHeader("Content-Type", mimeType)
    res.setHeader("Content-Length", location.length)
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    projectFileStorage.openDownloadStream(file.storageKey, location).on("error", (error) => res.destroy(error)).pipe(res)
  } catch (error) {
    console.error("Error loading project file:", error)
    if (!res.headersSent) res.status(error.statusCode || 500).json({ message: error.message || "Failed to load project file" })
  }
}

exports.addProject = async (req, res) => {
  try {
    const payload = req.body || {}
    const currentUser = await getCurrentUserFromRequest(req)
    const customer = normalizeString(payload.customer)
    const name = normalizeString(payload.name)
    const plantId = normalizeString(payload.plantId)
    const partCode = normalizeString(payload.partCode)
    const sopDate = normalizeString(payload.sopDate)
    const projectLead = normalizeString(payload.projectLead)

    if (!customer || !name || !plantId || !partCode || !sopDate || !projectLead) {
      return res.status(400).json({
        message: "Customer, name, plantId, partCode, sopDate, and projectLead are required",
      })
    }

    if (!canAccessPlant(currentUser, plantId)) {
      return res.status(403).json({ message: "You can only create projects for your assigned plants" })
    }

    if (await findProjectWithDuplicateName(name)) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }

    const project = await Project.create({
      id: `PROJECT${Date.now()}`,
      customer,
      name: normalizeProjectName(name),
      nameKey: getProjectNameKey(name),
      plantId,
      plant: normalizeString(payload.plant),
      rfqNo: normalizeString(payload.rfqNo),
      apqpNo: normalizeString(payload.apqpNo),
      vehicleModel: normalizeString(payload.vehicleModel),
      partCode,
      sopDate,
      sopVolume: payload.sopVolume != null ? String(payload.sopVolume).trim() : "",
      startDate: normalizeString(payload.startDate),
      endDate: normalizeString(payload.endDate),
      projectLeadId: normalizeString(payload.projectLeadId),
      projectLead,
      departmentId: normalizeString(payload.departmentId),
      // Team formation happens after project creation on Project Detail.
      cftMemberIds: [],
      cftMembers: [],
      cftAssignments: [],
      cftFormation: { projectLeadId: "", projectLeadName: "", departments: [] },
      status: normalizeString(payload.status) || "Active",
      description: normalizeString(payload.description),
      selectedTasks: normalizeStringArray(payload.selectedTasks),
      drs: normalizeArray(payload.drs),
      workflowTasks: [],
      projectFiles: normalizeArray(payload.projectFiles),
      notifiedUserIds: normalizeStringArray(payload.notifiedUserIds),
      notificationChannels: normalizeStringArray(payload.notificationChannels),
      phase: normalizeString(payload.phase),
      progress: typeof payload.progress === "number" ? payload.progress : Number(payload.progress) || 0,
      monthlyForecast: normalizeMonthlyForecast(payload.monthlyForecast),
      createdById: currentUser?.id || normalizeString(payload.createdById),
      createdByName: currentUser?.name || normalizeString(payload.createdByName),
      pendingApprovalRequest: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    void notifyProjectCreationRecipients(project).catch((error) => {
      console.error("Project creation email notification failed:", error)
    })

    if (payload.createCommunicationChannel !== false) {
      void createProjectCommunicationChannel(project, currentUser).catch((error) => {
        console.error("Project communication channel creation failed:", error)
      })
    }

    res.status(201).json(formatProject(project))
  } catch (error) {
    console.error("Error creating project:", error)
    if (error?.code === 11000 && error?.keyPattern?.nameKey) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to create project" })
  }
}

exports.updateProject = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    const project = await ensureProjectExists(id)
    const updates = req.body || {}
    const isCreator = normalizeString(project.createdById) === String(currentUser.id)
    const isLegacyProjectLead = !normalizeString(project.createdById) && normalizeString(project.projectLeadId) === String(currentUser.id)

    if (project.archived) {
      return res.status(409).json({ message: "This project is already archived" })
    }
    const isApprover = isApproverRole(currentUser.role)

    if (typeof updates.name === "string" && await findProjectWithDuplicateName(updates.name, project.id)) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only update projects in your assigned plants" })
    }

    if (typeof updates.plantId === "string" && updates.plantId.trim() && !canAccessPlant(currentUser, updates.plantId.trim())) {
      return res.status(403).json({ message: "You cannot move projects to another plant" })
    }

    if (!isCreator && !isLegacyProjectLead && !isApprover) {
      return res.status(403).json({ message: "Only the project creator or a manager-level approver can update this project" })
    }

    if (!isApprover && hasWorkflowTaskDateChanges(project.workflowTasks, updates.workflowTasks)) {
      return res.status(403).json({ message: "Only Assistant Manager and above can edit APQP task dates" })
    }

    if (project.pendingApprovalRequest?.status === "pending" && !isApprover) {
      return res.status(409).json({ message: "A project approval request is already pending" })
    }

    if (hasDirectProjectEditChanges(project, updates)) {
      return res.status(409).json({ message: "Project edits must be submitted through the approval request flow" })
    }

    if (typeof updates.customer === "string") project.customer = updates.customer.trim()
    if (typeof updates.name === "string") {
      project.name = normalizeProjectName(updates.name)
      project.nameKey = getProjectNameKey(updates.name)
    }
    if (typeof updates.plantId === "string") project.plantId = updates.plantId.trim()
    if (typeof updates.plant === "string") project.plant = updates.plant.trim()
    if (typeof updates.rfqNo === "string") project.rfqNo = updates.rfqNo.trim()
    if (typeof updates.apqpNo === "string") project.apqpNo = updates.apqpNo.trim()
    if (typeof updates.vehicleModel === "string") project.vehicleModel = updates.vehicleModel.trim()
    if (typeof updates.partCode === "string") project.partCode = updates.partCode.trim()
    if (typeof updates.sopDate === "string") project.sopDate = updates.sopDate.trim()
    if (typeof updates.sopVolume === "string" || typeof updates.sopVolume === "number") project.sopVolume = String(updates.sopVolume).trim()
    if (typeof updates.startDate === "string") project.startDate = updates.startDate.trim()
    if (typeof updates.endDate === "string") project.endDate = updates.endDate.trim()
    if (typeof updates.projectLeadId === "string") project.projectLeadId = updates.projectLeadId.trim()
    if (typeof updates.projectLead === "string") project.projectLead = updates.projectLead.trim()
    if (typeof updates.departmentId === "string") project.departmentId = updates.departmentId.trim()
    if ("cftMemberIds" in updates) project.cftMemberIds = normalizeStringArray(updates.cftMemberIds)
    if ("cftMembers" in updates) project.cftMembers = normalizeStringArray(updates.cftMembers)
    if (typeof updates.status === "string") project.status = updates.status.trim()
    if (typeof updates.description === "string") project.description = updates.description
    if ("selectedTasks" in updates) project.selectedTasks = normalizeStringArray(updates.selectedTasks)
    if ("drs" in updates) project.drs = normalizeArray(updates.drs)
    if ("workflowTasks" in updates) project.workflowTasks = normalizeWorkflowTasks(updates.workflowTasks)
    if ("projectFiles" in updates) project.projectFiles = mergeProjectFiles(project.projectFiles, updates.projectFiles)
    if ("notifiedUserIds" in updates) project.notifiedUserIds = normalizeStringArray(updates.notifiedUserIds)
    if ("notificationChannels" in updates) project.notificationChannels = normalizeStringArray(updates.notificationChannels)
    if (typeof updates.phase === "string") project.phase = updates.phase.trim()
    if (typeof updates.progress === "number" || typeof updates.progress === "string") project.progress = Number(updates.progress) || 0
    if ("monthlyForecast" in updates) project.monthlyForecast = normalizeMonthlyForecast(updates.monthlyForecast)

    project.updatedAt = new Date()
    await project.save()

    if (["completed", "closed"].includes(normalizeRoleKey(project.status))) {
      const archived = await Conversation.findOneAndUpdate(
        { projectId: project.id, channelType: "PROJECT", status: "ACTIVE" },
        { status: "ARCHIVED", updatedAt: new Date() },
        { new: true },
      )
      if (archived) {
        await MessageAuditLog.create({ conversationId: String(archived._id), action: "CHANNEL_ARCHIVED", performedBy: currentUser.employeeCode, newValue: { projectStatus: project.status } })
      }
    }

    res.json(formatProject(project))
  } catch (error) {
    console.error("Error updating project:", error)
    if (error?.code === 11000 && error?.keyPattern?.nameKey) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to update project" })
  }
}

const replaceDelimitedMember = (value, oldKeys, replacement) => {
  const members = String(value || "").split(",").map((entry) => entry.trim()).filter(Boolean)
  let changed = false
  const next = members.map((member) => {
    if (!oldKeys.has(member)) return member
    changed = true
    return replacement
  })
  return { value: [...new Set(next)].join(", "), changed }
}

exports.replaceCftMember = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await ensureProjectExists(normalizeString(req.params.id))
    const oldMemberId = normalizeString(req.body?.oldMemberId)
    const newMemberId = normalizeString(req.body?.newMemberId)
    const reason = normalizeString(req.body?.reason)

    if (!oldMemberId || !newMemberId || oldMemberId === newMemberId) {
      return res.status(400).json({ message: "Select two different CFT members" })
    }
    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "This project is outside your plant access" })
    }
    const canReplace = isApproverRole(currentUser.role)
      || normalizeString(project.createdById) === String(currentUser._id)
      || normalizeString(project.projectLeadId) === String(currentUser._id)
      || normalizeString(project.projectLead) === normalizeString(currentUser.name)
    if (!canReplace) {
      return res.status(403).json({ message: "Only the project lead, creator, or manager can replace a CFT member" })
    }

    const cftMemberIds = normalizeStringArray(project.cftMemberIds)
    const cftMembers = normalizeStringArray(project.cftMembers)
    let memberIndex = cftMemberIds.findIndex((id) => id === oldMemberId)
    if (memberIndex < 0) memberIndex = cftMembers.findIndex((name) => name === oldMemberId)
    if (memberIndex < 0) return res.status(404).json({ message: "The selected member is not assigned to this project" })

    const oldIdentifier = cftMemberIds[memberIndex] || oldMemberId
    const oldObjectIds = mongoose.isValidObjectId(oldIdentifier) ? [oldIdentifier] : []
    const newObjectIds = mongoose.isValidObjectId(newMemberId) ? [newMemberId] : []
    const [oldMember, newMember] = await Promise.all([
      User.findOne({ $or: [
        ...(oldObjectIds.length ? [{ _id: { $in: oldObjectIds } }] : []),
        { employeeCode: oldIdentifier },
        { name: cftMembers[memberIndex] || oldMemberId },
      ] }).lean(),
      User.findOne({ isActive: { $ne: false }, $or: [
        ...(newObjectIds.length ? [{ _id: { $in: newObjectIds } }] : []),
        { employeeCode: newMemberId },
      ] }).lean(),
    ])
    if (!newMember) return res.status(404).json({ message: "The replacement user was not found or is inactive" })
    if (!isSuperAdminRole(currentUser.role) && !normalizeStringArray(newMember.plantIds).includes(project.plantId)) {
      return res.status(400).json({ message: "The replacement user must belong to the project plant" })
    }

    const replacementId = String(newMember._id)
    if (cftMemberIds.some((id, index) => index !== memberIndex && [replacementId, newMember.employeeCode].includes(id))) {
      return res.status(409).json({ message: "This user is already a CFT member" })
    }

    const oldName = oldMember?.name || cftMembers[memberIndex] || oldMemberId
    const oldKeys = new Set([oldIdentifier, oldMemberId, oldName, oldMember?.employeeCode, oldMember?._id?.toString()].filter(Boolean))
    const nextTasks = normalizeArray(project.workflowTasks).map((task) => {
      const ids = replaceDelimitedMember(task?.assigneeId, oldKeys, replacementId)
      const names = replaceDelimitedMember(task?.assignedTo, oldKeys, newMember.name)
      if (!ids.changed && !names.changed) return task
      return {
        ...task,
        assigneeId: ids.value,
        assignedTo: names.value,
        lastUpdated: new Date().toISOString(),
        updatedBy: currentUser.name,
        updates: [
          ...normalizeArray(task.updates),
          {
            id: `cft-replacement-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            updatedBy: currentUser.name,
            updatedById: String(currentUser._id),
            description: `CFT responsibility transferred from ${oldName} to ${newMember.name}. Previous activity history retained.`,
            progress: Number(task.progress) || 0,
            status: task.status || "Pending",
            attachments: [],
            date: new Date().toISOString(),
            reviewStatus: "accepted",
          },
        ],
      }
    })
    const affectedTasks = nextTasks.filter((task, index) => task !== normalizeArray(project.workflowTasks)[index])
    const inheritedActivityCount = affectedTasks.reduce((count, task) => count + Math.max(0, normalizeArray(task.updates).length - 1), 0)

    cftMemberIds[memberIndex] = replacementId
    cftMembers[memberIndex] = newMember.name
    const replacement = {
      id: `CFT-${Date.now()}`,
      previousMemberId: oldMember?._id?.toString() || oldIdentifier,
      previousMemberName: oldName,
      newMemberId: replacementId,
      newMemberName: newMember.name,
      replacedById: String(currentUser._id),
      replacedByName: currentUser.name,
      replacedAt: new Date(),
      reason,
      inheritedTaskCount: affectedTasks.length,
      inheritedActivityCount,
    }
    project.cftMemberIds = cftMemberIds
    project.cftMembers = cftMembers
    project.cftAssignments = normalizeArray(project.cftAssignments).map((assignment) => (
      oldKeys.has(normalizeString(assignment?.memberId)) || oldKeys.has(normalizeString(assignment?.memberName))
        ? { ...assignment, memberId: replacementId, memberName: newMember.name }
        : assignment
    ))
    project.cftFormation = project.cftFormation ? {
      ...project.cftFormation,
      projectLeadId: oldKeys.has(normalizeString(project.cftFormation.projectLeadId)) ? replacementId : project.cftFormation.projectLeadId,
      projectLeadName: oldKeys.has(normalizeString(project.cftFormation.projectLeadName)) ? newMember.name : project.cftFormation.projectLeadName,
      departments: normalizeArray(project.cftFormation.departments).map((branch) => ({
        ...branch,
        managerId: oldKeys.has(normalizeString(branch?.managerId)) ? replacementId : branch?.managerId,
        managerName: oldKeys.has(normalizeString(branch?.managerName)) ? newMember.name : branch?.managerName,
        engineers: normalizeArray(branch?.engineers).map((engineer) => oldKeys.has(normalizeString(engineer?.id)) || oldKeys.has(normalizeString(engineer?.name))
          ? { ...engineer, id: replacementId, name: newMember.name, role: newMember.role || engineer.role }
          : engineer),
      })),
    } : project.cftFormation
    project.workflowTasks = nextTasks
    project.cftMemberHistory = [...normalizeArray(project.cftMemberHistory), replacement]
    project.updatedAt = new Date()
    await project.save()

    const channel = await Conversation.findOne({ projectId: project.id, channelType: "PROJECT" })
    if (channel && newMember.employeeCode) {
      const oldEmployeeCode = oldMember?.employeeCode
      channel.participants = [...new Set((channel.participants || []).filter((id) => id !== oldEmployeeCode).concat(newMember.employeeCode))]
      channel.members = (channel.members || []).filter((member) => member.userId !== oldEmployeeCode)
      if (!channel.members.some((member) => member.userId === newMember.employeeCode)) {
        channel.members.push({ userId: newMember.employeeCode, role: "MEMBER", joinedAt: new Date() })
      }
      channel.updatedAt = new Date()
      await channel.save()
      await MessageAuditLog.create({ conversationId: String(channel._id), action: "MEMBER_REPLACED", performedBy: currentUser.employeeCode, previousValue: { userId: oldEmployeeCode }, newValue: { userId: newMember.employeeCode } })
    }

    void recordActivity({
      type: "project", category: "Project CFT", action: "CFT Member Replaced",
      actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
      target: project.id, details: `${oldName} replaced by ${newMember.name}; ${affectedTasks.length} task(s) transferred`,
      status: "Success", severity: "Warning", plantId: project.plantId, projectId: project.id,
    })

    res.json({ project: formatProject(project), replacement: { ...replacement, replacedAt: replacement.replacedAt.toISOString() } })
  } catch (error) {
    console.error("Error replacing CFT member:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to replace CFT member" })
  }
}

exports.addCftMember = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await ensureProjectExists(normalizeString(req.params.id))
    const memberId = normalizeString(req.body?.memberId)

    if (!memberId) {
      return res.status(400).json({ message: "Select an engineer to add" })
    }
    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "This project is outside your plant access" })
    }

    const canAdd = isApproverRole(currentUser.role)
      || normalizeString(project.createdById) === String(currentUser._id)
      || normalizeString(project.projectLeadId) === String(currentUser._id)
      || normalizeString(project.projectLead) === normalizeString(currentUser.name)
    if (!canAdd) {
      return res.status(403).json({ message: "Only the project lead, creator, or manager can add a CFT member" })
    }

    const memberObjectIds = mongoose.isValidObjectId(memberId) ? [memberId] : []
    const member = await User.findOne({
      isActive: { $ne: false },
      $or: [
        ...(memberObjectIds.length ? [{ _id: { $in: memberObjectIds } }] : []),
        { employeeCode: memberId },
      ],
    }).lean()
    if (!member) return res.status(404).json({ message: "The selected engineer was not found or is inactive" })
    if (!isSuperAdminRole(currentUser.role) && !normalizeStringArray(member.plantIds).includes(project.plantId)) {
      return res.status(400).json({ message: "The engineer must belong to the project plant" })
    }

    const cftMemberIds = normalizeStringArray(project.cftMemberIds)
    const cftMembers = normalizeStringArray(project.cftMembers)
    const memberKeys = new Set([String(member._id), member.employeeCode, member.name].filter(Boolean))
    if (cftMemberIds.some((id) => memberKeys.has(id)) || cftMembers.some((name) => memberKeys.has(name))) {
      return res.status(409).json({ message: "This engineer is already a CFT member" })
    }

    project.cftMemberIds = [...cftMemberIds, String(member._id)]
    project.cftMembers = [...cftMembers, member.name]
    project.updatedAt = new Date()
    await project.save()

    const channel = await Conversation.findOne({ projectId: project.id, channelType: "PROJECT" })
    if (channel && member.employeeCode) {
      channel.participants = [...new Set([...(channel.participants || []), member.employeeCode])]
      channel.members = channel.members || []
      if (!channel.members.some((channelMember) => channelMember.userId === member.employeeCode)) {
        channel.members.push({ userId: member.employeeCode, role: "MEMBER", joinedAt: new Date() })
      }
      channel.updatedAt = new Date()
      await channel.save()
      await MessageAuditLog.create({
        conversationId: String(channel._id),
        action: "MEMBER_ADDED",
        performedBy: currentUser.employeeCode,
        newValue: { userId: member.employeeCode },
      })
    }

    void recordActivity({
      type: "project", category: "Project CFT", action: "CFT Member Added",
      actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
      target: project.id, details: `${member.name} added to the project CFT`,
      status: "Success", severity: "Info", plantId: project.plantId, projectId: project.id,
    })

    res.json({ project: formatProject(project) })
  } catch (error) {
    console.error("Error adding CFT member:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to add CFT member" })
  }
}

exports.saveCftFormation = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await ensureProjectExists(normalizeString(req.params.id))
    await requireProjectCftAuthority(currentUser, project)

    if (normalizeArray(project.workflowTasks).length > 0) {
      return res.status(409).json({ message: "CFT formation cannot be changed after project tasks have been assigned. Use the member replacement workflow." })
    }

    const requestedFormation = req.body?.formation || {}
    const requestedLeadId = normalizeString(requestedFormation.projectLeadId)
    const requestedDepartments = normalizeArray(requestedFormation.departments).map((department) => ({
      departmentId: normalizeString(department?.departmentId),
      managerId: normalizeString(department?.managerId),
      engineerIds: normalizeStringArray(department?.engineerIds).slice(0, 4),
    })).filter((department) => department.departmentId || department.managerId || department.engineerIds.length > 0)
    if (requestedDepartments.some((department) => !department.departmentId)) {
      return res.status(400).json({ message: "Each team branch must identify its department" })
    }
    if (requestedDepartments.some((department) => department.engineerIds.length > 3)) {
      return res.status(400).json({ message: "A department can have a maximum of 3 engineers" })
    }
    if (new Set(requestedDepartments.map((department) => department.departmentId)).size !== requestedDepartments.length) {
      return res.status(400).json({ message: "Each department can appear only once in the team formation" })
    }

    const functionIds = requestedDepartments.map((department) => department.departmentId)
    const memberIds = [requestedLeadId, ...requestedDepartments.flatMap((department) => [department.managerId, ...department.engineerIds])].filter(Boolean)
    if (new Set(memberIds).size !== memberIds.length) {
      return res.status(400).json({ message: "A team member cannot be selected in more than one position" })
    }
    const objectIds = memberIds.filter((id) => mongoose.isValidObjectId(id))
    const [departments, members] = await Promise.all([
      Department.find({ id: { $in: functionIds }, plantId: project.plantId, isActive: { $ne: false } }).select("id name").lean(),
      memberIds.length > 0 ? User.find({ isActive: { $ne: false }, $or: [
        { employeeCode: { $in: memberIds } },
        ...(objectIds.length ? [{ _id: { $in: objectIds } }] : []),
      ] }).select("_id name employeeCode departmentIds plantIds role avatarUrl").lean() : Promise.resolve([]),
    ])
    const departmentById = new Map(departments.map((department) => [department.id, department]))
    const memberByKey = new Map(members.flatMap((member) => [
      [String(member._id), member],
      [normalizeString(member.employeeCode), member],
    ]))

    const invalidFunction = requestedDepartments.find((department) => !departmentById.has(department.departmentId))
    if (invalidFunction) return res.status(400).json({ message: `Department ${invalidFunction.departmentId} is not active for this project plant` })
    const missingMemberId = memberIds.find((id) => !memberByKey.has(id))
    if (missingMemberId) return res.status(400).json({ message: "One or more selected team members were not found or are inactive" })
    const invalidPlantMember = memberIds.map((id) => memberByKey.get(id)).find((member) => !normalizeStringArray(member?.plantIds).includes(project.plantId))
    if (invalidPlantMember) return res.status(400).json({ message: `${invalidPlantMember.name} does not belong to the project plant` })

    const managerRoles = new Set([...PROJECT_APPROVER_ROLE_KEYS, "departmentmanager"])
    const engineerRoles = new Set(["juniorengineer", "seniorengineer", "juniorexecutive", "seniorexecutive", "juniorofficer", "seniorofficer"])
    for (const branch of requestedDepartments) {
      const department = departmentById.get(branch.departmentId)
      const manager = branch.managerId ? memberByKey.get(branch.managerId) : null
      if (manager && (!normalizeStringArray(manager.departmentIds).includes(branch.departmentId) || !managerRoles.has(normalizeRoleKey(manager.role)))) {
        return res.status(400).json({ message: `Select a manager from ${department.name} for the department manager position` })
      }
      for (const engineerId of branch.engineerIds) {
        const engineer = memberByKey.get(engineerId)
        if (!normalizeStringArray(engineer.departmentIds).includes(branch.departmentId) || !engineerRoles.has(normalizeRoleKey(engineer.role))) {
          return res.status(400).json({ message: `Select engineers from ${department.name} for its engineer positions` })
        }
      }
    }
    if (requestedLeadId) {
      const lead = memberByKey.get(requestedLeadId)
      const leadDepartments = await Department.find({ id: { $in: normalizeStringArray(lead.departmentIds) } }).select("name").lean()
      if (!leadDepartments.some((department) => isResearchDepartmentName(department.name))) {
        return res.status(400).json({ message: "Project Lead must be an R&D or NPD user" })
      }
    }

    const memberRecord = (member) => member ? { id: String(member._id), name: member.name, role: member.role || "", avatarUrl: member.avatarUrl || "" } : null
    const lead = requestedLeadId ? memberByKey.get(requestedLeadId) : null
    const departmentsFormation = requestedDepartments.map((branch) => {
      const department = departmentById.get(branch.departmentId)
      const manager = branch.managerId ? memberByKey.get(branch.managerId) : null
      return {
        departmentId: department.id, departmentName: department.name,
        managerId: manager ? String(manager._id) : "", managerName: manager?.name || "",
        engineers: branch.engineerIds.map((id) => memberRecord(memberByKey.get(id))),
      }
    })
    const assignments = departmentsFormation.map((branch) => ({
      functionId: branch.departmentId, functionName: branch.departmentName,
      responsibility: `Own ${branch.departmentName} project tasks`,
      memberId: branch.engineers[0]?.id || branch.managerId,
      memberName: branch.engineers[0]?.name || branch.managerName,
    })).filter((assignment) => assignment.memberId)
    const formationMembers = [memberRecord(lead), ...departmentsFormation.flatMap((branch) => [branch.managerId ? { id: branch.managerId, name: branch.managerName } : null, ...branch.engineers])].filter(Boolean)
    const uniqueMembers = [...new Map(formationMembers.map((member) => [member.id, member])).values()]
    project.cftFormation = { projectLeadId: lead ? String(lead._id) : "", projectLeadName: lead?.name || "", departments: departmentsFormation }
    project.cftAssignments = assignments
    project.cftMemberIds = uniqueMembers.map((member) => member.id)
    project.cftMembers = uniqueMembers.map((member) => member.name)
    project.updatedAt = new Date()
    await project.save()

    void recordActivity({
      type: "project", category: "Project CFT", action: "CFT Formation Saved",
      actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
      target: project.id, details: `${uniqueMembers.length} member(s) saved across ${departmentsFormation.length} department branch(es)`,
      status: "Success", severity: "Info", plantId: project.plantId, projectId: project.id,
    })
    res.json({ project: formatProject(project) })
  } catch (error) {
    console.error("Error saving CFT formation:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to save CFT formation" })
  }
}

exports.runTaskAssignment = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await ensureProjectExists(normalizeString(req.params.id))
    await requireProjectCftAuthority(currentUser, project)

    if (normalizeArray(project.workflowTasks).length > 0) {
      return res.json({ project: formatProject(project), alreadyAssigned: true, message: "Project tasks were already assigned; no duplicates were created" })
    }

    const selectedTaskIds = normalizeStringArray(project.selectedTasks)
    if (selectedTaskIds.length === 0) return res.status(400).json({ message: "Select at least one project task before running task assignment" })
    const templates = await Task.find({ id: { $in: selectedTaskIds }, isActive: { $ne: false } }).lean()
    const templateById = new Map(templates.map((template) => [template.id, template]))
    const orderedTemplates = selectedTaskIds.map((id) => templateById.get(id)).filter(Boolean)
    if (orderedTemplates.length !== selectedTaskIds.length) {
      const missing = selectedTaskIds.filter((id) => !templateById.has(id))
      return res.status(400).json({ message: `Task template(s) unavailable: ${missing.join(", ")}` })
    }

    const formation = project.cftFormation || {}
    const branchByFunction = new Map(normalizeArray(formation.departments).map((branch) => [normalizeString(branch?.departmentId), branch]))
    const requiredFunctionIds = [...new Set(orderedTemplates.map((template) => normalizeString(template.departmentId || template.departmentIds?.[0])).filter(Boolean))]
    const departments = await Department.find({ id: { $in: requiredFunctionIds } }).select("id name").lean()
    const missing = []
    if (!normalizeString(formation.projectLeadId)) missing.push("Project Lead")
    for (const functionId of requiredFunctionIds) {
      const name = departments.find((department) => department.id === functionId)?.name || functionId
      const branch = branchByFunction.get(functionId)
      if (!normalizeString(branch?.managerId)) missing.push(`${name} Manager`)
      if (normalizeArray(branch?.engineers).length === 0) missing.push(`${name} Engineer`)
    }
    if (missing.length > 0) {
      return res.status(400).json({ message: `Complete the required team formation before assigning tasks. Missing: ${missing.join(", ")}`, missingFunctions: missing })
    }

    const planDate = normalizeString(project.startDate) || normalizeString(project.sopDate)
    const timestamp = new Date()
    const taskIdByTemplate = new Map(orderedTemplates.map((template) => [template.id, `task-${project.id}-${template.id}`]))
    const workflowTasks = orderedTemplates.map((template) => {
      const functionId = normalizeString(template.departmentId || template.departmentIds?.[0])
      const branch = branchByFunction.get(functionId)
      const engineers = normalizeArray(branch.engineers)
      const nextTaskIds = normalizeStringArray(template.nextTaskIds).map((id) => taskIdByTemplate.get(id)).filter(Boolean)
      return {
        id: taskIdByTemplate.get(template.id), templateId: template.id, name: template.name,
        departmentId: functionId, department: branch.departmentName || functionId,
        phase: template.phase, flowStage: template.flowStage || "standard", nextTaskIds,
        previousTaskIds: [], assigneeId: engineers.map((engineer) => normalizeString(engineer.id)).filter(Boolean).join(", "),
        assignedTo: engineers.map((engineer) => normalizeString(engineer.name)).filter(Boolean).join(", "),
        assignedBy: "Project CFT Assignment", assignedById: String(currentUser._id),
        planDate, dueDate: planDate, plannedStartDate: planDate, plannedEndDate: planDate,
        actualStartDate: "", actualEndDate: "", actualCompletionDate: "", progress: 0,
        status: "Not Started", dependencies: [], updates: [],
      }
    }).map((task, _index, tasks) => ({
      ...task,
      previousTaskIds: tasks.filter((candidate) => candidate.nextTaskIds.includes(task.id)).map((candidate) => candidate.id),
      dependencies: task.nextTaskIds.map((successorTaskId) => ({
        id: `dep-${task.id}-${successorTaskId}`, predecessorTaskId: task.id, successorTaskId, type: "FS",
      })),
    }))

    const assignedProject = await Project.findOneAndUpdate(
      { id: project.id, workflowTasks: { $size: 0 } },
      { $set: {
        workflowTasks: normalizeWorkflowTasks(workflowTasks), tasksAssignedAt: timestamp,
        tasksAssignedById: String(currentUser._id), tasksAssignedByName: currentUser.name,
        phase: "Phase 1", progress: 0, updatedAt: timestamp,
      } },
      { new: true },
    )
    if (!assignedProject) {
      const current = await ensureProjectExists(project.id)
      return res.json({ project: formatProject(current), alreadyAssigned: true, message: "Project tasks were already assigned; no duplicates were created" })
    }

    void recordActivity({
      type: "project", category: "Project Tasks", action: "Tasks Assigned from CFT",
      actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
      target: project.id, details: `${workflowTasks.length} task(s) assigned from saved CFT formation`,
      status: "Success", severity: "Info", plantId: project.plantId, projectId: project.id,
    })
    res.json({ project: formatProject(assignedProject), alreadyAssigned: false, message: `${workflowTasks.length} project task(s) assigned successfully` })
  } catch (error) {
    console.error("Error assigning project tasks:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to assign project tasks" })
  }
}

exports.updateProjectForecast = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    const project = await ensureProjectExists(id)

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only plan forecasts for projects in your assigned plants" })
    }

    const monthlyForecast = normalizeMonthlyForecast(req.body?.monthlyForecast)

    // monthlyForecast is a Mongoose Map. Setting the complete value and marking
    // it modified makes additions, edits, and removed months persist reliably.
    project.set("monthlyForecast", monthlyForecast)
    project.markModified("monthlyForecast")
    project.updatedAt = new Date()
    await project.save()

    // Read back the stored document so the client receives the persisted value,
    // rather than relying on the in-memory Map conversion.
    const savedProject = await Project.findOne({ id }).lean()
    res.json(formatProject(savedProject || project))
  } catch (error) {
    console.error("Error updating project forecast:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to update project forecast" })
  }
}

exports.requestProjectUpdate = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)
    const reason = normalizeString(req.body?.reason)
    const changes = normalizeProjectEditChanges(req.body?.changes)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    if (Object.keys(changes).length === 0) {
      return res.status(400).json({ message: "At least one project field must be changed" })
    }

    const project = await ensureProjectExists(id)
    const isCreator = normalizeString(project.createdById) === String(currentUser.id)
    const isLegacyProjectLead = !normalizeString(project.createdById) && normalizeString(project.projectLeadId) === String(currentUser.id)

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only request edits for projects in your assigned plants" })
    }

    if (typeof changes.plantId === "string" && changes.plantId && !canAccessPlant(currentUser, changes.plantId)) {
      return res.status(403).json({ message: "You cannot move projects to another plant" })
    }

    if (!isCreator && !isLegacyProjectLead) {
      return res.status(403).json({ message: "Only the project creator can request an edit" })
    }

    if (project.pendingApprovalRequest?.status === "pending") {
      return res.status(409).json({ message: "A project approval request is already pending" })
    }

    if (typeof changes.name === "string" && await findProjectWithDuplicateName(changes.name, project.id)) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }

    const pendingApprovalRequest = {
      id: `approval-${Date.now()}`,
      type: "edit",
      status: "pending",
      requestedById: String(currentUser.id),
      requestedByName: currentUser.name,
      requestedAt: new Date(),
      reason,
      proposedChanges: changes,
    }

    const savedProject = await Project.findOneAndUpdate(
      {
        _id: project._id,
        $or: [
          { pendingApprovalRequest: null },
          { "pendingApprovalRequest.status": { $ne: "pending" } },
        ],
      },
      { $set: { pendingApprovalRequest, updatedAt: new Date() } },
      { new: true },
    )
    if (!savedProject) return res.status(409).json({ message: "A project approval request is already pending" })

    res.json({
      message: "Project edit request submitted for manager approval",
      project: formatProject(savedProject),
    })
  } catch (error) {
    console.error("Error requesting project edit:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to submit project edit request" })
  }
}

exports.requestProjectDelete = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)
    const reason = normalizeString(req.body?.reason)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    const project = await ensureProjectExists(id)
    const isCreator = normalizeString(project.createdById) === String(currentUser.id)
    const isLegacyProjectLead = !normalizeString(project.createdById) && normalizeString(project.projectLeadId) === String(currentUser.id)

    if (project.archived) {
      return res.status(409).json({ message: "This project is already archived" })
    }

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only delete projects in your assigned plants" })
    }

    if (isDeputyManagerRole(currentUser.role)) {
      await archiveProjectForRestore(project, currentUser)

      return res.json({
        message: "Project archived for 30 days",
        archivedProjectId: project.id,
        project: formatProject(project),
      })
    }

    if (!isCreator && !isLegacyProjectLead && !isApproverRole(currentUser.role)) {
      return res.status(403).json({ message: "Only the project creator or a manager-level approver can request project archiving" })
    }

    if (project.pendingApprovalRequest?.status === "pending") {
      return res.status(409).json({ message: "A project approval request is already pending" })
    }

    const pendingApprovalRequest = {
      id: `approval-${Date.now()}`,
      type: "delete",
      status: "pending",
      requestedById: String(currentUser.id),
      requestedByName: currentUser.name,
      requestedAt: new Date(),
      reason,
    }

    const savedProject = await Project.findOneAndUpdate(
      {
        _id: project._id,
        $or: [
          { pendingApprovalRequest: null },
          { "pendingApprovalRequest.status": { $ne: "pending" } },
        ],
      },
      { $set: { pendingApprovalRequest, updatedAt: new Date() } },
      { new: true },
    )
    if (!savedProject) return res.status(409).json({ message: "A project approval request is already pending" })

    res.json({
      message: "Project archive request submitted for manager approval",
      project: formatProject(savedProject),
    })
  } catch (error) {
    console.error("Error requesting project archive:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to submit project archive request" })
  }
}

exports.approveProjectRequest = async (req, res) => {
  let claimedApproval = null
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    if (!isApproverRole(currentUser.role)) {
      return res.status(403).json({ message: "Only manager-level users can approve project changes" })
    }

    let project = await ensureProjectExists(id)
    const pendingRequest = project.pendingApprovalRequest

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only approve projects in your assigned plants" })
    }

    if (!pendingRequest || pendingRequest.status !== "pending") {
      return res.status(400).json({ message: "No pending project approval request found" })
    }

    if (normalizeString(pendingRequest.requestedById) === String(currentUser.id)) {
      return res.status(403).json({ message: "Project approval requests must be approved by another manager-level user" })
    }

    if (!["edit", "delete"].includes(pendingRequest.type)) {
      return res.status(400).json({ message: "Unsupported project approval request type" })
    }
    if (pendingRequest.type === "edit" && typeof pendingRequest.proposedChanges?.name === "string" && await findProjectWithDuplicateName(pendingRequest.proposedChanges.name, project.id)) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }

    const claimedProject = await Project.findOneAndUpdate(
      { _id: project._id, "pendingApprovalRequest.id": pendingRequest.id, "pendingApprovalRequest.status": "pending" },
      { $set: { "pendingApprovalRequest.status": "processing", updatedAt: new Date() } },
      { new: true },
    )
    if (!claimedProject) return res.status(409).json({ message: "This approval request is already being processed" })
    project = claimedProject
    claimedApproval = { projectId: project._id, requestId: pendingRequest.id }

    if (pendingRequest.type === "edit") {
      applyProjectChanges(project, pendingRequest.proposedChanges || {})
      project.pendingApprovalRequest = null
      project.updatedAt = new Date()
      await project.save()

      return res.json({
        message: "Project edit approved successfully",
        project: formatProject(project),
      })
    }

    if (pendingRequest.type === "delete") {
      await archiveProjectForRestore(project, currentUser)

      return res.json({
        message: "Project archived for 30 days",
        archivedProjectId: project.id,
        project: formatProject(project),
      })
    }

  } catch (error) {
    if (claimedApproval) {
      await Project.updateOne(
        { _id: claimedApproval.projectId, "pendingApprovalRequest.id": claimedApproval.requestId, "pendingApprovalRequest.status": "processing" },
        { $set: { "pendingApprovalRequest.status": "pending" } },
      ).catch(() => null)
    }
    console.error("Error approving project request:", error)
    if (error?.code === 11000 && error?.keyPattern?.nameKey) {
      return res.status(409).json({ message: "A project with this name already exists" })
    }
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to approve project request" })
  }
}

exports.restoreProject = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const project = await ensureProjectExists(normalizeString(req.params.id))

    if (!project.archived) {
      return res.status(409).json({ message: "This project is not archived" })
    }
    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "This project is outside your plant access" })
    }

    const canRestore = isApproverRole(currentUser.role)
      || normalizeString(project.createdById) === String(currentUser._id)
      || (!normalizeString(project.createdById) && normalizeString(project.projectLeadId) === String(currentUser._id))
    if (!canRestore) {
      return res.status(403).json({ message: "Only the project creator or a manager can restore this project" })
    }
    if (project.purgeAt && new Date(project.purgeAt).getTime() <= Date.now()) {
      return res.status(410).json({ message: "The 30-day restore period has expired" })
    }

    project.archived = false
    project.archivedAt = null
    project.archivedById = ""
    project.archivedByName = ""
    project.purgeAt = null
    project.updatedAt = new Date()
    await project.save()

    const shouldReactivateChannel = !["completed", "closed"].includes(normalizeRoleKey(project.status))
    if (shouldReactivateChannel) {
      const channel = await Conversation.findOneAndUpdate(
        { projectId: project.id, channelType: "PROJECT" },
        { status: "ACTIVE", updatedAt: new Date() },
        { new: true },
      )
      if (channel) {
        await MessageAuditLog.create({
          conversationId: String(channel._id), action: "CHANNEL_RESTORED", performedBy: currentUser.employeeCode,
          newValue: { projectRestored: true },
        })
      }
    }

    void recordActivity({
      type: "project", category: "Project Archive", action: "Project Restored",
      actorId: String(currentUser._id), actorName: currentUser.name, employeeCode: currentUser.employeeCode, actorRole: currentUser.role,
      target: project.id, details: `${project.name} restored from archive`, status: "Success", severity: "Info",
      plantId: project.plantId, projectId: project.id,
    })

    res.json({ message: "Project restored successfully", project: formatProject(project) })
  } catch (error) {
    console.error("Error restoring project:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to restore project" })
  }
}

exports.rejectProjectRequest = async (req, res) => {
  try {
    const currentUser = await getCurrentUserFromRequest(req)
    const id = normalizeString(req.body?.id)
    const rejectionReason = normalizeString(req.body?.rejectionReason)

    if (!id) {
      return res.status(400).json({ message: "Project id is required" })
    }

    if (!isApproverRole(currentUser.role)) {
      return res.status(403).json({ message: "Only manager-level users can reject project changes" })
    }

    const project = await ensureProjectExists(id)
    const pendingRequest = project.pendingApprovalRequest

    if (!canAccessPlant(currentUser, project.plantId)) {
      return res.status(403).json({ message: "You can only reject projects in your assigned plants" })
    }

    if (!pendingRequest || pendingRequest.status !== "pending") {
      return res.status(400).json({ message: "No pending project approval request found" })
    }

    const rejectedProject = await Project.findOneAndUpdate(
      { _id: project._id, "pendingApprovalRequest.id": pendingRequest.id, "pendingApprovalRequest.status": "pending" },
      { $set: { pendingApprovalRequest: null, updatedAt: new Date() } },
      { new: true },
    )
    if (!rejectedProject) return res.status(409).json({ message: "This approval request is already being processed" })

    res.json({
      message: rejectionReason
        ? `Project request rejected: ${rejectionReason}`
        : "Project request rejected successfully",
      project: formatProject(rejectedProject),
    })
  } catch (error) {
    console.error("Error rejecting project request:", error)
    res.status(error.statusCode || 500).json({ message: error.message || "Failed to reject project request" })
  }
}

exports._test = {
  normalizeDateKey,
  normalizeWorkflowTasks,
  isCompletedTask,
}
