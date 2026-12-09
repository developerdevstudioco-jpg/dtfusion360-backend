const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const express = require("express")
const jwt = require("jsonwebtoken")

const TEST_SECRET = "test-only-secret-with-at-least-32-characters"
process.env.JWT_SECRET = TEST_SECRET
process.env.FILE_MANAGER_MAX_FILE_SIZE = "4"

const User = require("../src/models/Users")
const RBAC = require("../src/models/RBAC")
const Event = require("../src/models/Events")
const Department = require("../src/models/Department")
const auth = require("../src/middleware/auth")
const rbacController = require("../src/controllers/rbacController")
const eventController = require("../src/controllers/eventController")
const fileRoutes = require("../src/routes/fileRoutes")
const { createCorsOptions, getCorsOrigins, getJwtSecret } = require("../src/config/security")
const { signAccessToken } = require("../src/services/tokenService")
const { hasBasePageAccess } = require("../src/middleware/pageAccess")

const invoke = (middleware, req) => new Promise((resolve) => {
  const response = {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; resolve({ next: false, response: this }) },
  }
  middleware(req, response, () => resolve({ next: true, response }))
})

const authenticatedUser = {
  _id: { toString: () => "507f1f77bcf86cd799439011" },
  employeeCode: "EMP-100",
  name: "Verified User",
  email: "verified.user@example.test",
  role: "Manager",
  departmentIds: ["DEP-1"],
  plantIds: ["PLANT-1"],
  isActive: true,
}

test("JWT configuration rejects missing and weak secrets", () => {
  const original = process.env.JWT_SECRET
  delete process.env.JWT_SECRET
  assert.throws(getJwtSecret, /at least 32 characters/)
  process.env.JWT_SECRET = "short"
  assert.throws(getJwtSecret, /at least 32 characters/)
  process.env.JWT_SECRET = original
})

test("CORS allows configured and local origins in development, and rejects unknown origins", async (t) => {
  const original = process.env.CORS_ORIGINS
  const originalNodeEnv = process.env.NODE_ENV
  t.after(() => {
    if (original === undefined) delete process.env.CORS_ORIGINS
    else process.env.CORS_ORIGINS = original
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
  })
  process.env.NODE_ENV = "development"
  process.env.CORS_ORIGINS = "https://staging.example.test"
  const options = createCorsOptions()
  for (const origin of ["https://staging.example.test", "http://127.0.0.1:3000"]) {
    await new Promise((resolve, reject) => options.origin(origin, (error, allowed) => {
      try { assert.ifError(error); assert.equal(allowed, true); resolve() } catch (assertionError) { reject(assertionError) }
    }))
  }
  await new Promise((resolve, reject) => options.origin("https://evil.example.test", (error) => {
    try { assert.match(error.message, /not allowed/); resolve() } catch (assertionError) { reject(assertionError) }
  }))
})

test("CORS only allows explicitly configured origins in production", (t) => {
  const original = process.env.CORS_ORIGINS
  const originalNodeEnv = process.env.NODE_ENV
  t.after(() => {
    if (original === undefined) delete process.env.CORS_ORIGINS
    else process.env.CORS_ORIGINS = original
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
  })
  process.env.NODE_ENV = "production"
  process.env.CORS_ORIGINS = "https://app.example.test"
  assert.deepEqual(getCorsOrigins(), ["https://app.example.test"])
})

test("authentication rejects missing, invalid, and expired tokens", async () => {
  const missing = await invoke(auth, { headers: {} })
  assert.equal(missing.response.statusCode, 401)

  const invalid = await invoke(auth, { headers: { authorization: "Bearer forged" } })
  assert.equal(invalid.response.statusCode, 401)

  const expired = jwt.sign({ id: "507f1f77bcf86cd799439011" }, TEST_SECRET, { expiresIn: -1 })
  const expiredResult = await invoke(auth, { headers: { authorization: `Bearer ${expired}` } })
  assert.equal(expiredResult.response.statusCode, 401)
  assert.equal(expiredResult.response.body.message, "Token expired")
})

test("authentication derives the actor from the signed token, not spoofed headers", async (t) => {
  const originalFindById = User.findById
  t.after(() => { User.findById = originalFindById })
  User.findById = () => ({ lean: async () => authenticatedUser })
  const token = signAccessToken({ id: "507f1f77bcf86cd799439011", role: "Manager" })
  const req = { headers: { authorization: `Bearer ${token}`, "x-user": "FORGED-ACTOR" } }
  const result = await invoke(auth, req)
  assert.equal(result.next, true)
  assert.equal(req.user.employeeCode, "EMP-100")
  assert.equal(req.user.email, "verified.user@example.test")
  assert.equal(req.user.username, "verified.user@example.test")
  assert.notEqual(req.user.employeeCode, req.headers["x-user"])
})

test("role authorization permits administrators and rejects other roles", async () => {
  const guard = auth.requireRoles("SuperAdmin", "PlantAdmin")
  assert.equal((await invoke(guard, { user: { role: "PlantAdmin" } })).next, true)
  assert.equal((await invoke(guard, { user: { role: "Manager" } })).response.statusCode, 403)
})

test("server page policy enforces existing role and department rules", async (t) => {
  const originalFind = Department.find
  t.after(() => { Department.find = originalFind })
  Department.find = () => ({ select: () => ({ lean: async () => [{ name: "Quality Department" }] }) })
  assert.equal(await hasBasePageAccess({ role: "Manager", departmentIds: ["QUALITY"] }, "calibration"), true)
  assert.equal(await hasBasePageAccess({ role: "Manager", departmentIds: ["QUALITY"] }, "projects"), true)
  assert.equal(await hasBasePageAccess({ role: "QA", departmentIds: [] }, "projects"), false)
  assert.equal(await hasBasePageAccess({ role: "QA", department: ["R&D"] }, "projects"), true)
  assert.equal(await hasBasePageAccess({ role: "Operator", department: ["NPD"] }, "projects"), true)
  assert.equal(await hasBasePageAccess({ role: "Junior Engineer", department: ["R&D"] }, "tasks"), true)
  assert.equal(await hasBasePageAccess({ role: "Junior Engineer", departmentIds: [] }, "tasks"), false)
})

test("RBAC writes persist the verified actor identity", async (t) => {
  const original = RBAC.findOneAndUpdate
  let capturedUpdate
  t.after(() => { RBAC.findOneAndUpdate = original })
  RBAC.findOneAndUpdate = async (_filter, update) => {
    capturedUpdate = update
    return { id: "permission-1", type: "role", name: "Manager", page: "calendar", access: "blocked" }
  }
  const req = {
    user: { id: "verified-admin-id" },
    body: { role: "Manager", page: "calendar", access: "blocked", updatedBy: "forged-id" },
  }
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body } }
  await rbacController.updateRolePermission(req, response)
  assert.equal(capturedUpdate.updatedBy, "verified-admin-id")
})

test("event creation ignores a forged employee code", async (t) => {
  const originalSave = Event.prototype.save
  let savedEvent
  t.after(() => { Event.prototype.save = originalSave })
  Event.prototype.save = async function save() { savedEvent = this; return this }
  const req = {
    user: { employeeCode: "EMP-100", name: "Verified User" },
    body: { title: "Review", type: "meeting", date: "2026-12-01", employeeCode: "FORGED" },
  }
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
  await eventController.createEvent(req, response)
  assert.equal(response.statusCode, 201)
  assert.equal(savedEvent.employeeCode, "EMP-100")
  assert.notEqual(savedEvent.employeeCode, req.body.employeeCode)
})

test("legacy document download is unauthorized without a token", async (t) => {
  const app = express()
  app.use("/api/files", fileRoutes)
  const server = app.listen(0)
  t.after(() => server.close())
  const { port } = server.address()
  const response = await fetch(`http://127.0.0.1:${port}/api/files/download`)
  assert.equal(response.status, 401)
})

test("legacy uploads reject disallowed file types and oversized files", async (t) => {
  const originalFindById = User.findById
  const originalPermission = RBAC.findOne
  t.after(() => { User.findById = originalFindById; RBAC.findOne = originalPermission })
  User.findById = () => ({ lean: async () => authenticatedUser })
  RBAC.findOne = () => ({ lean: async () => null })

  const app = express()
  app.use("/api/files", fileRoutes)
  const server = app.listen(0)
  t.after(() => server.close())
  const { port } = server.address()
  const token = signAccessToken({ id: "507f1f77bcf86cd799439011", role: "Manager" })

  const invalid = new FormData()
  invalid.append("file", new Blob(["x"]), "payload.exe")
  const invalidResponse = await fetch(`http://127.0.0.1:${port}/api/files/upload`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: invalid,
  })
  assert.equal(invalidResponse.status, 400)

  const oversized = new FormData()
  oversized.append("file", new Blob(["12345"], { type: "application/pdf" }), "document.pdf")
  const oversizedResponse = await fetch(`http://127.0.0.1:${port}/api/files/upload`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: oversized,
  })
  assert.equal(oversizedResponse.status, 413)
})

test("frontend RBAC uses the authenticated backend and exposes failures", () => {
  const root = path.resolve(__dirname, "../..")
  const apiSource = fs.readFileSync(path.join(root, "src/api/rbacApi.ts"), "utf8")
  const componentSource = fs.readFileSync(path.join(root, "src/components/RBAC.tsx"), "utf8")
  const chatSource = fs.readFileSync(path.join(root, "src/features/chat/api/chatApi.ts"), "utf8")
  assert.doesNotMatch(apiSource, /USE_MOCK_API/)
  assert.match(apiSource, /axiosInstance/)
  assert.match(componentSource, /role="alert"/)
  assert.match(chatSource, /Mock chat API is disabled in production builds/)
})
