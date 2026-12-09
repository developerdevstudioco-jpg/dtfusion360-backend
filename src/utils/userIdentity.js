const normalizeIdentity = (value) => String(value ?? "").trim().toLowerCase()

const objectIdentityFields = ["_id", "id", "userId", "employeeCode", "email", "username"]

const isMongoObjectId = (value) => Boolean(
  value && typeof value === "object" &&
  (value._bsontype === "ObjectId" || value.constructor?.name === "ObjectId") &&
  typeof value.toHexString === "function"
)

const identityValues = (value, seen = new WeakSet()) => {
  if (value === null || value === undefined) return []
  if (typeof value !== "object") {
    const normalized = normalizeIdentity(value)
    return normalized ? [normalized] : []
  }

  // A BSON ObjectId exposes an `id` buffer. Traversing that property as a
  // populated user object can recurse through Mongoose's ObjectId getters.
  // Treat ObjectIds as terminal scalar identities instead.
  if (isMongoObjectId(value)) return [normalizeIdentity(value.toHexString())]
  if (seen.has(value)) return []
  seen.add(value)
  if (Array.isArray(value)) return value.flatMap((item) => identityValues(item, seen))

  const values = objectIdentityFields.flatMap((field) => identityValues(value[field], seen))
  if (values.length > 0) return [...new Set(values)]

  // Handles unpopulated MongoDB ObjectIds without accepting generic
  // "[object Object]" as an identity.
  const serialized = typeof value.toString === "function" ? value.toString() : ""
  return serialized && serialized !== "[object Object]" ? identityValues(serialized, seen) : []
}

const nameValues = (value, seen = new WeakSet()) => {
  if (value === null || value === undefined) return []
  if (typeof value !== "object") {
    const normalized = normalizeIdentity(value)
    return normalized ? [normalized] : []
  }
  if (seen.has(value)) return []
  seen.add(value)
  if (Array.isArray(value)) return value.flatMap((item) => nameValues(item, seen))
  return [value.name, value.displayName, value.fullName].flatMap((item) => nameValues(item, seen))
}

const userIdentityValues = (user) => identityValues({
  _id: user?._id,
  id: user?.id,
  userId: user?.userId,
  employeeCode: user?.employeeCode,
  email: user?.email,
  username: user?.username,
})

const assignmentBelongsToUser = (responsibilityId, responsibilityName, user) => {
  const userIds = new Set(userIdentityValues(user))
  const idMatch = identityValues(responsibilityId).some((value) => userIds.has(value))
  if (idMatch) return true

  // Name matching is retained for historical MoMs that predate stable IDs.
  const assignedNames = new Set([
    ...nameValues(responsibilityName),
    ...(typeof responsibilityId === "object" ? nameValues(responsibilityId) : []),
  ])
  return nameValues(user?.name).some((value) => assignedNames.has(value))
}

module.exports = {
  assignmentBelongsToUser,
  identityValues,
  normalizeIdentity,
  userIdentityValues,
}
