const express = require("express")
const multer = require("multer")
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const auth = require("../middleware/auth")
const { requirePageAccess } = require("../middleware/pageAccess")
const { storageRoot } = require("../services/repositoryStorageService")
const { validateAndScanUpload } = require("../services/uploadSecurityService")
const { listMyWorks, updateTask, updateMomAction } = require("../controllers/myWorksController")

const router = express.Router()
const tempRoot = path.join(storageRoot, ".my-works-tmp")
fs.mkdirSync(tempRoot, { recursive: true })
const allowed = new Set([".pdf", ".png", ".jpg", ".jpeg", ".webp", ".txt", ".csv", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".msg", ".eml", ".zip", ".rar", ".dwg", ".dxf", ".step", ".stp"])
const upload = multer({
  storage: multer.diskStorage({ destination: (_req, _file, cb) => cb(null, tempRoot), filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`) }),
  limits: { fileSize: Number(process.env.PROJECT_MAX_FILE_SIZE || 50 * 1024 * 1024), files: 1 },
  fileFilter: (_req, file, cb) => allowed.has(path.extname(file.originalname).toLowerCase()) ? cb(null, true) : cb(new Error("This evidence file type is not allowed")),
})

router.use(auth, requirePageAccess("my-tasks"))
router.get("/", listMyWorks)
router.post("/projects/:projectId/tasks/:taskId", upload.single("evidence"), validateAndScanUpload, updateTask)
router.post("/moms/:momId/actions/:actionIndex", upload.single("evidence"), validateAndScanUpload, updateMomAction)
router.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ message: "Evidence exceeds the configured attachment limit" })
  res.status(error?.statusCode || 400).json({ message: error?.message || "Evidence upload failed" })
})

module.exports = router
