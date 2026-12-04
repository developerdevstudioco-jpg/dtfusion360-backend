const express = require("express")
const router = express.Router()
const auth = require("../middleware/auth")
const { requirePageAccess } = require("../middleware/pageAccess")

const calibrationController = require("../controllers/calibrationController")

router.use(auth, requirePageAccess("calibration"))

// GET → Fetch all calibrations
router.get("/", calibrationController.getCalibrations)

// POST → Add / Update (UPSERT)
router.post("/", calibrationController.upsertCalibrations)

// DELETE -> Remove one calibration record
router.delete("/:id", calibrationController.deleteCalibration)

module.exports = router
