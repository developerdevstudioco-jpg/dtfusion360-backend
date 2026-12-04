const express = require("express")
const router = express.Router()
const auth = require("../middleware/auth")
const { requirePageAccess } = require("../middleware/pageAccess")

const {getMoms,createMom,updateMom,updateMomAction} = require("../controllers/momController")

router.use(auth, requirePageAccess("calendar"))
router.post("/list",getMoms)
router.post("/",createMom)
router.put("/:id", updateMom)
router.put("/:id/actions/:actionIndex", updateMomAction)


module.exports = router

