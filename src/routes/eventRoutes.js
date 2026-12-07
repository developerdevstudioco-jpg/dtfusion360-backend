const express = require("express")
const router = express.Router()
const auth = require("../middleware/auth")
const { requirePageAccess } = require("../middleware/pageAccess")

const { getEvents, createEvent, updateEventStatus } = require("../controllers/eventController")

router.use(auth, requirePageAccess("calendar"))

router.post('/list', getEvents);
router.post("/", createEvent)
router.patch("/:id/status", updateEventStatus)

module.exports = router
