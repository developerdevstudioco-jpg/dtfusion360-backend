const auth = require("./auth")

module.exports = [auth, auth.requireRoles("SuperAdmin", "PlantAdmin")]
