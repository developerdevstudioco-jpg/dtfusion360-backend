const test = require("node:test")
const assert = require("node:assert/strict")
const mongoose = require("mongoose")
const RBAC = require("../src/models/RBAC")

test("RBAC permission persists in an isolated test database", { skip: !process.env.TEST_MONGO_URI }, async (t) => {
  await mongoose.connect(process.env.TEST_MONGO_URI)
  t.after(async () => mongoose.disconnect())

  const marker = `security-test-${Date.now()}`
  const saved = await RBAC.findOneAndUpdate(
    { type: "role", name: marker, page: "calendar" },
    { access: "blocked", reason: "Integration verification", updatedBy: marker },
    { upsert: true, new: true }
  )
  t.after(async () => RBAC.deleteOne({ _id: saved._id }))

  const loaded = await RBAC.findById(saved._id).lean()
  assert.equal(loaded.access, "blocked")
  assert.equal(loaded.updatedBy, marker)
})
