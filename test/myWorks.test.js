const test = require("node:test")
const assert = require("node:assert/strict")
const { _test } = require("../src/controllers/myWorksController")

const user = { id: "user-1", employeeCode: "E001", email: "asha.rao@example.test", name: "Asha Rao" }

test("My Works includes tasks assigned by user id, employee code, or exact name only", () => {
  assert.equal(_test.taskBelongsTo({ assigneeId: "user-1", assignedTo: "" }, user), true)
  assert.equal(_test.taskBelongsTo({ assigneeId: "E001", assignedTo: "" }, user), true)
  assert.equal(_test.taskBelongsTo({ assigneeId: "", assignedTo: "Asha Rao" }, user), true)
  assert.equal(_test.taskBelongsTo({ assigneeId: "user-2", assignedTo: "Asha" }, user), false)
})

test("project summaries are calculated only from the signed-in user's actual tasks", () => {
  const project = _test.safeProject({
    id: "P1", name: "Launch", workflowTasks: [
      { id: "T1", assigneeId: "user-1", status: "Completed", dueDate: "2020-01-01" },
      { id: "T2", assigneeId: "user-1", status: "In Progress", dueDate: "2999-01-01" },
      { id: "T3", assigneeId: "user-1", status: "Not Started", dueDate: "2020-01-01" },
      { id: "T4", assigneeId: "user-2", status: "Completed", dueDate: "2020-01-01" },
    ],
  }, user)
  assert.deepEqual(project.summary, { total: 3, completed: 1, inProgress: 1, overdue: 1 })
  assert.deepEqual(project.tasks.map((task) => task.id), ["T1", "T2", "T3"])
})

test("MOM edit permission is limited to the responsible user", () => {
  assert.equal(_test.actionBelongsTo({ responsibilityId: "E001", responsibilityName: "Someone Else" }, user), true)
  assert.equal(_test.actionBelongsTo({ responsibilityId: "E999", responsibilityName: "Asha Rao" }, user), true)
  assert.equal(_test.actionBelongsTo({ responsibilityId: "E999", responsibilityName: "Other User" }, user), false)
  assert.equal(_test.actionBelongsTo({ responsibilityId: "ASHA.RAO@example.test", responsibilityName: "" }, user), true)
  assert.equal(_test.actionBelongsTo({ responsibilityId: { id: "user-1" }, responsibilityName: "" }, user), true)
})

test("progress maps to the existing verification workflow statuses", () => {
  assert.equal(_test.statusForProgress(0), "Not Started")
  assert.equal(_test.statusForProgress(50), "In Progress")
  assert.equal(_test.statusForProgress(100), "Completed")
})
