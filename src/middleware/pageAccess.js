const RBAC = require("../models/RBAC")
const Department = require("../models/Department")

const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "")
const OPERATIONAL_AND_MANAGEMENT_ROLES = new Set([
  "assistantmanager", "deputymanager", "manager", "seniormanager", "generalmanager", "head", "director",
  "agm", "dgm", "gm", "planthead", "juniorengineer", "juniorexecutive", "juniorofficer", "seniorengineer",
  "seniorexecutive", "seniorofficer", "asstvp", "assistantvp", "vp", "coo", "cto", "ceo", "cfo",
  "vicechairman", "chairman",
])

const departmentNames = async (user) => {
  const direct = Array.isArray(user.department) ? user.department : [user.department].filter(Boolean)
  const ids = Array.isArray(user.departmentIds) ? user.departmentIds : []
  if (ids.length === 0) return direct
  const rows = await Department.find({ id: { $in: ids } }).select("name").lean()
  return [...direct, ...rows.map((row) => row.name)]
}

const isResearchDepartment = (name) => {
  const key = normalize(name)
  return ["rd", "npd", "researchdevelopment", "researchanddevelopment"].some(
    (candidate) => key === candidate || key.includes(candidate)
  )
}

const hasBasePageAccess = async (user, page) => {
  if (page === "projects") {
    return (await departmentNames(user)).some(isResearchDepartment)
      || OPERATIONAL_AND_MANAGEMENT_ROLES.has(normalize(user.role))
  }
  if (page === "forms") return OPERATIONAL_AND_MANAGEMENT_ROLES.has(normalize(user.role))
  if (page === "calibration") return (await departmentNames(user)).some((name) => normalize(name).includes("quality"))
  if (page === "tasks") return (await departmentNames(user)).some(isResearchDepartment)
  return true
}

const requirePageAccess = (page) => async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Authentication required" })

    // Project Creation is department-controlled. The Projects API is its
    // transport, so any R&D/NPD user must be allowed through regardless of
    // job-title role or role-level Access Matrix overrides.
    if (page === "projects" && (await departmentNames(req.user)).some(isResearchDepartment)) {
      return next()
    }

    const permission = await RBAC.findOne({
      type: "role",
      name: req.user.role,
      page,
    }).lean()

    if (permission?.access === "blocked") {
      return res.status(403).json({ message: `Access to ${page} is blocked for this role` })
    }

    if (permission?.access !== "allowed" && !(await hasBasePageAccess(req.user, page))) {
      return res.status(403).json({ message: `Access to ${page} is not granted by the current role and department policy` })
    }

    return next()
  } catch (error) {
    console.error("RBAC authorization error:", error.message)
    return res.status(503).json({ message: "Authorization service unavailable" })
  }
}

module.exports = { hasBasePageAccess, requirePageAccess }
