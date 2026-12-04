const express = require("express")
const router = express.Router()
const multer = require("multer")
const path = require("path")
const fs = require("fs")
const crypto = require("crypto")
const auth = require("../middleware/auth")
const { requirePageAccess } = require("../middleware/pageAccess")

const {
  listFiles,
  createFolder,
  createSubdomain,
  uploadFile,
  addRevision,
  downloadFile,
  getPendingFiles,
  approvePendingFile
} = require("../controllers/fileController")

// ---------------- MULTER CONFIG ----------------
const uploadRoot = path.resolve(__dirname, "../../storage/file-manager-tmp")
fs.mkdirSync(uploadRoot, { recursive: true })
const allowedExtensions = new Set([".pdf", ".png", ".jpg", ".jpeg", ".webp", ".txt", ".csv", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".dwg", ".dxf"])
const maxFileSize = Number(process.env.FILE_MANAGER_MAX_FILE_SIZE || 50 * 1024 * 1024)
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadRoot),
  filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
})
const upload = multer({
  storage,
  limits: { fileSize: maxFileSize, files: 1 },
  fileFilter: (_req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase()
    if (!allowedExtensions.has(extension)) return cb(new Error("This file type is not allowed"))
    cb(null, true)
  },
})

// ---------------- ROUTES ----------------

router.use(auth, requirePageAccess("file-repository"))

// POST /api/files/list
router.post("/list", listFiles)

// POST /api/files/folders
router.post("/folders", createFolder)


// POST /api/files/subdomains
router.post("/subdomains", createSubdomain)


// POST /api/files/upload
router.post("/upload", upload.single("file"), uploadFile)


// POST /api/files/revision
router.post("/revision", upload.single("file"), addRevision)

// GET /api/files/download?filePath=...
router.get("/download", downloadFile)

router.post('/pending/list', getPendingFiles);

router.post("/approve", approvePendingFile)

router.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ message: `File exceeds the ${Math.round(maxFileSize / 1024 / 1024)} MB limit` })
  }
  return res.status(400).json({ message: error?.message || "File upload failed" })
})

module.exports = router
