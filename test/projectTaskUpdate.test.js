const test = require("node:test")
const assert = require("node:assert/strict")
const User = require("../src/models/Users")
const Project = require("../src/models/Project")
const projectController = require("../src/controllers/projectController")

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

test("an assigned user can submit a scoped task update without full-project edit permission", async (t) => {
  const originalUserFindById = User.findById
  const originalProjectFindOne = Project.findOne
  t.after(() => { User.findById = originalUserFindById; Project.findOne = originalProjectFindOne })
  const currentUser = { _id: { toString: () => "user-1" }, employeeCode: "EMP-1", name: "Assigned User", role: "Senior Engineer", plantIds: ["plant-1"], isActive: true }
  const project = {
    _id: { toString: () => "project-db-1" }, id: "project-1", plantId: "plant-1", workflowTasks: [{ id: "task-1", assigneeId: "user-1", assignedTo: "Assigned User", updates: [] }], projectFiles: [],
    markModified() {}, async save() { return this },
  }
  User.findById = async () => currentUser
  Project.findOne = async () => project
  const res = response()
  await projectController.submitTaskUpdate({
    user: { id: "user-1" }, params: { id: "project-1", taskId: "task-1" },
    body: { description: "Uploaded inspection evidence", progress: 50, attachmentIds: [], date: "2026-12-05" },
  }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(project.workflowTasks[0].updates.length, 1)
  assert.equal(project.workflowTasks[0].updates[0].reviewStatus, "pending")
  assert.equal(project.workflowTasks[0].verificationStatus, "Submitted for Verification")
})

test("an unassigned user cannot submit a scoped task update", async (t) => {
  const originalUserFindById = User.findById
  const originalProjectFindOne = Project.findOne
  t.after(() => { User.findById = originalUserFindById; Project.findOne = originalProjectFindOne })
  User.findById = async () => ({ _id: { toString: () => "user-2" }, employeeCode: "EMP-2", name: "Other User", role: "Senior Engineer", plantIds: ["plant-1"], isActive: true })
  Project.findOne = async () => ({ id: "project-1", plantId: "plant-1", workflowTasks: [{ id: "task-1", assigneeId: "user-1", assignedTo: "Assigned User", updates: [] }], projectFiles: [] })
  const res = response()
  await projectController.submitTaskUpdate({ user: { id: "user-2" }, params: { id: "project-1", taskId: "task-1" }, body: { description: "No access", progress: 50 } }, res)
  assert.equal(res.statusCode, 403)
})
