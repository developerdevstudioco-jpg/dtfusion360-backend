const express = require("express")
const router = express.Router()
const auth = require("../middleware/auth")

const { listManagers } = require("../controllers/organizationController")

router.use(auth)

router.get("/list", listManagers) // ✅ only GET

module.exports = router
