const test = require("node:test")
const assert = require("node:assert/strict")
const express = require("express")
const jwt = require("jsonwebtoken")

const TEST_SECRET = "mom-action-test-secret-with-at-least-32-characters"
process.env.JWT_SECRET = TEST_SECRET

const User = require("../src/models/Users")
const RBAC = require("../src/models/RBAC")
const Mom = require("../src/models/Mom")
const momRoutes = require("../src/routes/momRoutes")
const { signAccessToken } = require("../src/services/tokenService")

const ownerId = "507f1f77bcf86cd799439011"
const otherId = "507f1f77bcf86cd799439012"

const userDocument = (id) => ({
  _id: { toString: () => id },
  employeeCode: id === ownerId ? "EMP-100" : "EMP-200",
  name: id === ownerId ? "Assigned Engineer" : "Other Engineer",
  email: id === ownerId ? "assigned.engineer@example.test" : "other.engineer@example.test",
  role: "Junior Engineer",
  departmentIds: [],
  plantIds: [],
  isActive: true,
})

const request = async (baseUrl, token, actionIndex) => fetch(`${baseUrl}/moms/mom-1/actions/${actionIndex}`, {
  method: "PUT",
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ status: "In Progress", remark: "Work started" }),
})

test("MoM action endpoint enforces normalized ownership and JWT authentication end to end", async (t) => {
  const originalUserFindById = User.findById
  const originalPermissionFindOne = RBAC.findOne
  const originalMomFindById = Mom.findById
  t.after(() => {
    User.findById = originalUserFindById
    RBAC.findOne = originalPermissionFindOne
    Mom.findById = originalMomFindById
  })

  User.findById = (id) => ({ lean: async () => userDocument(String(id)) })
  RBAC.findOne = () => ({ lean: async () => null })
  Mom.findById = async () => ({
    _id: { toString: () => "mom-1" },
    meetingName: "Authorization review",
    status: "Finalized",
    history: [],
    actionItems: [
      { responsibilityId: "EMP-100", status: "Open", history: [] },
      { responsibilityId: ownerId, status: "Open", history: [] },
      { responsibilityId: "assigned.engineer@example.test", status: "Open", history: [] },
    ],
    async save() { return this },
  })

  const app = express()
  app.use(express.json())
  app.use("/moms", momRoutes)
  const server = app.listen(0, "127.0.0.1")
  await new Promise((resolve) => server.once("listening", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  const ownerToken = signAccessToken({ id: ownerId, role: "Junior Engineer" })
  for (const index of [0, 1, 2]) {
    const allowed = await request(baseUrl, ownerToken, index)
    assert.equal(allowed.status, 200, `assigned identity at action index ${index} should be accepted`)
  }

  const denied = await request(baseUrl, signAccessToken({ id: otherId, role: "Junior Engineer" }), 1)
  assert.equal(denied.status, 403)

  const expired = jwt.sign({ id: ownerId }, TEST_SECRET, { expiresIn: -1 })
  const expiredResponse = await request(baseUrl, expired, 1)
  assert.equal(expiredResponse.status, 401)

  const invalidResponse = await request(baseUrl, "invalid-token", 1)
  assert.equal(invalidResponse.status, 401)
})
