const express = require("express")
const router = express.Router()
const auth = require("../middleware/auth")

const {
  listUsers,
  listUserDirectory,
  addUser,
  updateUser,
  toggleUserStatus,
  deleteUser
} = require("../controllers/organizationController")

router.use(auth)

router.get("/directory", listUserDirectory)

router.use(auth.requireRoles("SuperAdmin", "PlantAdmin"))

router.post("/list", listUsers)
router.post("/add", addUser)
router.post("/update", updateUser)
router.post("/toggle-status",toggleUserStatus)
router.post("/delete", deleteUser)



module.exports = router
