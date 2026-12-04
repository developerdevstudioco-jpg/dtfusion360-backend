const express = require("express")
const { listTasks, addTask, updateTask, deleteTask } = require("../controllers/taskController")
const auth = require("../middleware/auth")
const { PROJECT_PERMISSIONS, requireTaskPermission } = require("../utils/rbac")
const { requirePageAccess } = require("../middleware/pageAccess")

const router = express.Router()

router.use(auth, requirePageAccess("tasks"))
router.post("/list", listTasks)
router.post(
  "/add",
  requireTaskPermission(PROJECT_PERMISSIONS.CREATE_TASKS, (req) => req.body?.departmentIds || req.body?.departmentId),
  addTask
)
router.post(
  "/update",
  updateTask
)
router.post(
  "/delete",
  deleteTask
)

module.exports = router
