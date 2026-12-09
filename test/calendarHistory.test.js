const test = require("node:test")
const assert = require("node:assert/strict")
const mongoose = require("mongoose")
const Event = require("../src/models/Events")
const Mom = require("../src/models/Mom")
const eventController = require("../src/controllers/eventController")
const momController = require("../src/controllers/momController")

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

test("completing an event records its previous status", async (t) => {
  const originalFindOne = Event.findOne
  t.after(() => { Event.findOne = originalFindOne })
  const event = {
    _id: "event-1", title: "Gate review", type: "event", date: "2026-12-05",
    employeeCode: "EMP-1", status: "active", history: [],
    async save() { return this },
  }
  Event.findOne = async () => event
  const res = response()
  await eventController.updateEventStatus({ params: { id: "event-1" }, body: { status: "completed" }, user: { employeeCode: "EMP-1", name: "Owner" } }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(event.status, "completed")
  assert.equal(event.history[0].previousStatus, "active")
  assert.equal(event.history[0].status, "completed")
})

test("a MoM moves to Completed when its final action completes and retains the previous update", async (t) => {
  const originalFindById = Mom.findById
  t.after(() => { Mom.findById = originalFindById })
  const mom = {
    _id: "mom-1", meetingName: "Launch review", status: "Finalized", history: [],
    actionItems: [{ responsibilityId: "EMP-1", status: "Open", remark: "Waiting", history: [] }],
    async save() { return this },
  }
  Mom.findById = async () => mom
  const res = response()
  await momController.updateMomAction({ params: { id: "mom-1", actionIndex: "0" }, body: { status: "Completed", remark: "Done" }, user: { id: "user-1", employeeCode: "EMP-1", name: "Owner" } }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(mom.status, "Completed")
  assert.equal(mom.actionItems[0].history[0].previousStatus, "Open")
  assert.equal(mom.actionItems[0].history[0].previousRemark, "Waiting")
  assert.equal(mom.history[0].action, "ACTION_UPDATED")
})

test("a Junior Engineer can update an action assigned by login username", async (t) => {
  const originalFindById = Mom.findById
  t.after(() => { Mom.findById = originalFindById })
  const mom = {
    _id: "mom-email", meetingName: "Build review", status: "Finalized", history: [],
    actionItems: [{ responsibilityId: "asha.rao@example.test", status: "Open", history: [] }],
    async save() { return this },
  }
  Mom.findById = async () => mom
  const res = response()
  await momController.updateMomAction({
    params: { id: "mom-email", actionIndex: "0" },
    body: { status: "In Progress", remark: "Started" },
    user: { id: "507f1f77bcf86cd799439011", employeeCode: "E001", email: "ASHA.RAO@example.test", name: "Asha Rao", role: "Junior Engineer" },
  }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(mom.actionItems[0].status, "In Progress")
})

test("a populated responsible user object is normalized before authorization", () => {
  const assigned = { _id: { toString: () => "507f1f77bcf86cd799439011" }, name: "Asha Rao" }
  assert.equal(momController.assignmentBelongsToUser(assigned, "", {
    id: "507F1F77BCF86CD799439011", name: "Different Display Name",
  }), true)
})

test("a Mongoose ObjectId is treated as a terminal identity", () => {
  const assigned = new mongoose.Types.ObjectId("507f1f77bcf86cd799439011")
  assert.equal(momController.assignmentBelongsToUser(assigned, "", {
    id: "507F1F77BCF86CD799439011",
    _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439011"),
  }), true)
})

test("the action index authorizes the selected action and rejects another user's action", async (t) => {
  const originalFindById = Mom.findById
  t.after(() => { Mom.findById = originalFindById })
  const mom = {
    _id: "mom-index", meetingName: "Index review", status: "Finalized", history: [],
    actionItems: [
      { responsibilityId: "OTHER", status: "Open", history: [] },
      { responsibilityId: "E001", status: "Open", history: [] },
    ],
    async save() { return this },
  }
  Mom.findById = async () => mom
  const user = { id: "user-1", employeeCode: "E001", name: "Asha Rao" }
  const denied = response()
  await momController.updateMomAction({ params: { id: "mom-index", actionIndex: "0" }, body: { status: "In Progress" }, user }, denied)
  assert.equal(denied.statusCode, 403)
  const allowed = response()
  await momController.updateMomAction({ params: { id: "mom-index", actionIndex: "1" }, body: { status: "In Progress" }, user }, allowed)
  assert.equal(allowed.statusCode, 200)
  assert.equal(mom.actionItems[0].status, "Open")
  assert.equal(mom.actionItems[1].status, "In Progress")
})

test("MoM timeline access is limited to the creator and Assistant Manager or above", () => {
  const mom = { employeeCode: "CREATOR-1" }
  assert.equal(momController.canViewTimeline({ employeeCode: "CREATOR-1", role: "Junior Engineer" }, mom), true)
  assert.equal(momController.canViewTimeline({ employeeCode: "OTHER", role: "Asst. Manager" }, mom), true)
  assert.equal(momController.canViewTimeline({ employeeCode: "OTHER", role: "Assistant Manager" }, mom), true)
  assert.equal(momController.canViewTimeline({ employeeCode: "OTHER", role: "Senior Engineer" }, mom), false)
})

test("MoM list responses remove timeline data for unauthorized viewers", async (t) => {
  const originalFind = Mom.find
  t.after(() => { Mom.find = originalFind })
  Mom.find = async () => [{
    _id: "mom-2", employeeCode: "CREATOR-1", meetingName: "Review", history: [{ action: "ACTION_UPDATED" }],
    actionItems: [{ status: "In Progress", history: [{ previousStatus: "Open" }] }],
  }]
  const res = response()
  await momController.getMoms({ user: { employeeCode: "VIEWER-1", name: "Viewer", role: "Senior Engineer" } }, res)
  assert.equal(res.body[0].canViewTimeline, false)
  assert.deepEqual(res.body[0].history, [])
  assert.equal("history" in res.body[0].actionItems[0], false)
})
