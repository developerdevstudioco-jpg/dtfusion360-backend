const User = require("../models/Users")
const { verifyAccessToken } = require("../services/tokenService")

const normalizeRole = (role) => String(role || "").replace(/[^a-z0-9]/gi, "").toLowerCase()

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ message: "No token provided" })
    }

    let decoded
    try {
      decoded = verifyAccessToken(authHeader.substring(7))
    } catch (error) {
      const message = error?.name === "TokenExpiredError" ? "Token expired" : "Invalid token"
      return res.status(401).json({ message })
    }

    const user = await User.findById(decoded.id).lean()

    if (!user) {
      return res.status(401).json({ message: "User not found" })
    }

    if (user.isActive === false) {
      return res.status(403).json({ message: "User is inactive" })
    }

    req.user = {
      id: user._id.toString(),
      _id: user._id,
      employeeCode: user.employeeCode,
      name: user.name,
      email: user.email,
      username: user.email,
      role: user.role,
      department: user.department || user.departments || [],
      departmentIds: Array.isArray(user.departmentIds) ? user.departmentIds : [],
      plantIds: Array.isArray(user.plantIds) ? user.plantIds : []
    }

    next()
  } catch (err) {
    console.error("Auth error:", err.message)
    return res.status(500).json({ message: "Auth failed" })
  }
}

const requireRoles = (...roles) => {
  const allowed = new Set(roles.map(normalizeRole))
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: "Authentication required" })
    if (!allowed.has(normalizeRole(req.user.role))) {
      return res.status(403).json({ message: "Insufficient permissions" })
    }
    next()
  }
}

module.exports = authenticate
module.exports.authenticate = authenticate
module.exports.normalizeRole = normalizeRole
module.exports.requireRoles = requireRoles
