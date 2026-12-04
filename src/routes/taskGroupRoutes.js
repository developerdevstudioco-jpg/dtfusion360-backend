const express = require("express");
const {
  listTaskGroups,
  addTaskGroup,
  deleteTaskGroup,
} = require("../controllers/taskGroupController");

const router = express.Router();
const auth = require("../middleware/auth");
const { requirePageAccess } = require("../middleware/pageAccess");

router.use(auth, requirePageAccess("tasks"));

router.post("/list", listTaskGroups);
router.post("/add", addTaskGroup);
router.post("/delete", deleteTaskGroup);

module.exports = router;
