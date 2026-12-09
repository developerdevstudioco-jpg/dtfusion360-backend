const test = require("node:test")
const assert = require("node:assert/strict")
const Project = require("../src/models/Project")
const User = require("../src/models/Users")
const Task = require("../src/models/Task")
const Department = require("../src/models/Department")
const activityLogService = require("../src/services/activityLogService")
activityLogService.recordActivity = async () => null
const projectController = require("../src/controllers/projectController")
const { _test: myWorksTest } = require("../src/controllers/myWorksController")

const response = () => ({
  statusCode: 200,
  body: undefined,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})

const researchUser = {
  _id: { toString: () => "507f1f77bcf86cd799439011" },
  id: "507f1f77bcf86cd799439011",
  name: "R&D Owner",
  employeeCode: "RD-1",
  role: "Junior Engineer",
  department: ["R&D"],
  departmentIds: ["DEP-RD"],
  plantIds: ["PLANT-1"],
  isActive: true,
}

test("new project creation always starts with an empty CFT and no assigned workflow tasks", async (t) => {
  const originals = { findById: User.findById, findOne: Project.findOne, create: Project.create }
  t.after(() => { User.findById = originals.findById; Project.findOne = originals.findOne; Project.create = originals.create })
  User.findById = async () => researchUser
  Project.findOne = () => ({ select: () => ({ lean: async () => null }) })
  let created
  Project.create = async (payload) => {
    created = { ...payload, _id: { toString: () => "db-project-1" } }
    return created
  }
  const res = response()
  await projectController.addProject({
    user: { id: researchUser.id },
    body: {
      customer: "Customer", name: "New Launch", plantId: "PLANT-1", partCode: "PART-1",
      sopDate: "2027-01-01", projectLead: researchUser.name, projectLeadId: researchUser.id,
      cftMemberIds: ["FORGED-MEMBER"], cftMembers: ["Premature Member"],
      workflowTasks: [{ id: "premature-task" }], selectedTasks: ["T1"], createCommunicationChannel: false,
    },
  }, res)
  assert.equal(res.statusCode, 201)
  assert.deepEqual(created.cftMemberIds, [])
  assert.deepEqual(created.cftMembers, [])
  assert.deepEqual(created.cftAssignments, [])
  assert.deepEqual(created.cftFormation, { projectLeadId: "", projectLeadName: "", departments: [] })
  assert.deepEqual(created.workflowTasks, [])
  assert.deepEqual(created.selectedTasks, ["T1"])
})

test("task assignment reports every required CFT function that is not mapped", async (t) => {
  const originals = { findById: User.findById, projectFindOne: Project.findOne, taskFind: Task.find, departmentFind: Department.find }
  t.after(() => { User.findById = originals.findById; Project.findOne = originals.projectFindOne; Task.find = originals.taskFind; Department.find = originals.departmentFind })
  User.findById = async () => researchUser
  Project.findOne = async () => ({
    id: "P1", plantId: "PLANT-1", createdById: researchUser.id, projectLeadId: researchUser.id,
    selectedTasks: ["T1", "T2"], cftFormation: { projectLeadId: "", departments: [] }, workflowTasks: [],
  })
  Task.find = () => ({ lean: async () => [
    { id: "T1", name: "Design task", departmentId: "DEP-A", phase: "Phase 1" },
    { id: "T2", name: "Quality task", departmentId: "DEP-B", phase: "Phase 1" },
  ] })
  Department.find = () => ({ select: () => ({ lean: async () => [{ id: "DEP-B", name: "Quality" }] }) })
  const res = response()
  await projectController.runTaskAssignment({ params: { id: "P1" }, user: { id: researchUser.id } }, res)
  assert.equal(res.statusCode, 400)
  assert.deepEqual(res.body.missingFunctions, ["Project Lead", "DEP-A Manager", "DEP-A Engineer", "Quality Manager", "Quality Engineer"])
  assert.match(res.body.message, /Missing: Project Lead/)
})

test("CFT formation persists the function, responsibility, and responsible member", async (t) => {
  const originals = { findById: User.findById, userFind: User.find, projectFindOne: Project.findOne, departmentFind: Department.find }
  t.after(() => { User.findById = originals.findById; User.find = originals.userFind; Project.findOne = originals.projectFindOne; Department.find = originals.departmentFind })
  User.findById = async () => researchUser
  const project = {
    _id: { toString: () => "db-p1" }, id: "P1", name: "Launch", plantId: "PLANT-1",
    createdById: researchUser.id, projectLeadId: researchUser.id, workflowTasks: [],
    cftMemberIds: [], cftMembers: [], cftAssignments: [], cftFormation: { projectLeadId: "", projectLeadName: "", departments: [] },
    async save() { return this },
  }
  Project.findOne = async () => project
  Department.find = (query) => ({ select: () => ({ lean: async () => query.id?.$in?.includes("DEP-RD")
    ? [{ id: "DEP-RD", name: "R&D" }]
    : [{ id: "DEP-A", name: "Design" }] }) })
  User.find = () => ({ select: () => ({ lean: async () => [
    { _id: { toString: () => "507f1f77bcf86cd799439097" }, name: "Project Lead", employeeCode: "LEAD-1", role: "Manager", departmentIds: ["DEP-RD"], plantIds: ["PLANT-1"] },
    { _id: { toString: () => "507f1f77bcf86cd799439098" }, name: "Design Manager", employeeCode: "MGR-1", role: "Manager", departmentIds: ["DEP-A"], plantIds: ["PLANT-1"] },
    { _id: { toString: () => "507f1f77bcf86cd799439099" }, name: "Design Engineer", employeeCode: "DES-1", role: "Junior Engineer", departmentIds: ["DEP-A"], plantIds: ["PLANT-1"] },
  ] }) })
  const res = response()
  await projectController.saveCftFormation({
    params: { id: "P1" }, user: { id: researchUser.id },
    body: { formation: {
      projectLeadId: "507f1f77bcf86cd799439097",
      departments: [{ departmentId: "DEP-A", managerId: "507f1f77bcf86cd799439098", engineerIds: ["507f1f77bcf86cd799439099"] }],
    } },
  }, res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(project.cftMemberIds, ["507f1f77bcf86cd799439097", "507f1f77bcf86cd799439098", "507f1f77bcf86cd799439099"])
  assert.deepEqual(project.cftMembers, ["Project Lead", "Design Manager", "Design Engineer"])
  assert.deepEqual(project.cftAssignments, [{
    functionId: "DEP-A", functionName: "Design", responsibility: "Own Design project tasks",
    memberId: "507f1f77bcf86cd799439099", memberName: "Design Engineer",
  }])
  assert.equal(project.cftFormation.projectLeadName, "Project Lead")
  assert.equal(project.cftFormation.departments[0].managerName, "Design Manager")
  assert.equal(project.cftFormation.departments[0].engineers[0].name, "Design Engineer")
})

test("task assignment remains restricted to authorized R&D or NPD project users", async (t) => {
  const originals = { findById: User.findById, projectFindOne: Project.findOne }
  const originalConsoleError = console.error
  t.after(() => { User.findById = originals.findById; Project.findOne = originals.projectFindOne; console.error = originalConsoleError })
  console.error = () => {}
  User.findById = async () => ({ ...researchUser, department: ["Quality"], departmentIds: [] })
  Project.findOne = async () => ({
    id: "P1", plantId: "PLANT-1", createdById: researchUser.id, projectLeadId: researchUser.id,
    selectedTasks: ["T1"], cftFormation: { projectLeadId: "", departments: [] }, workflowTasks: [],
  })
  const res = response()
  await projectController.runTaskAssignment({ params: { id: "P1" }, user: { id: researchUser.id } }, res)
  assert.equal(res.statusCode, 403)
  assert.match(res.body.message, /authorized R&D or NPD/)
})

test("task assignment uses saved function owners, appears in My Task, and is idempotent", async (t) => {
  const originals = { findById: User.findById, projectFindOne: Project.findOne, projectUpdate: Project.findOneAndUpdate, taskFind: Task.find, departmentFind: Department.find }
  t.after(() => { User.findById = originals.findById; Project.findOne = originals.projectFindOne; Project.findOneAndUpdate = originals.projectUpdate; Task.find = originals.taskFind; Department.find = originals.departmentFind })
  User.findById = async () => researchUser
  const baseProject = {
    _id: { toString: () => "db-p1" }, id: "P1", name: "Launch", customer: "Customer", partCode: "PART-1",
    sopDate: "2027-01-01", startDate: "2026-12-15", plantId: "PLANT-1", createdById: researchUser.id,
    projectLeadId: researchUser.id, projectLead: researchUser.name, selectedTasks: ["T1"], workflowTasks: [],
    cftFormation: { projectLeadId: "LEAD-1", projectLeadName: "Lead", departments: [{
      departmentId: "DEP-A", departmentName: "Design", managerId: "MGR-A", managerName: "Manager A",
      engineers: [
        { id: "USER-A", name: "Assigned User", role: "Junior Engineer" },
        { id: "USER-B", name: "Second Engineer", role: "Senior Engineer" },
      ],
    }] },
  }
  Project.findOne = async () => baseProject
  Task.find = () => ({ lean: async () => [{ id: "T1", name: "Design task", departmentId: "DEP-A", phase: "Phase 1", nextTaskIds: [] }] })
  Department.find = () => ({ select: () => ({ lean: async () => [{ id: "DEP-A", name: "Design" }] }) })
  let atomicFilter
  let assignedProject
  Project.findOneAndUpdate = async (filter, update) => {
    atomicFilter = filter
    assignedProject = { ...baseProject, ...update.$set, workflowTasks: update.$set.workflowTasks }
    return assignedProject
  }
  const res = response()
  await projectController.runTaskAssignment({ params: { id: "P1" }, user: { id: researchUser.id } }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.alreadyAssigned, false)
  assert.deepEqual(atomicFilter, { id: "P1", workflowTasks: { $size: 0 } })
  assert.equal(assignedProject.workflowTasks.length, 1)
  assert.equal(assignedProject.workflowTasks[0].assigneeId, "USER-A, USER-B")
  assert.equal(myWorksTest.taskBelongsTo(assignedProject.workflowTasks[0], { id: "USER-A", name: "Assigned User" }), true)
  assert.equal(myWorksTest.taskBelongsTo(assignedProject.workflowTasks[0], { id: "USER-B", name: "Second Engineer" }), true)

  Project.findOne = async () => assignedProject
  let secondUpdateCalled = false
  Project.findOneAndUpdate = async () => { secondUpdateCalled = true; return null }
  const repeated = response()
  await projectController.runTaskAssignment({ params: { id: "P1" }, user: { id: researchUser.id } }, repeated)
  assert.equal(repeated.statusCode, 200)
  assert.equal(repeated.body.alreadyAssigned, true)
  assert.equal(secondUpdateCalled, false)
  assert.equal(repeated.body.project.workflowTasks.length, 1)
})
