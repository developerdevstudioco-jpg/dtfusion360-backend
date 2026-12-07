const fs = require("fs")
const path = require("path")

const ZIP_EXTENSIONS = new Set([".zip", ".docx", ".xlsx", ".pptx"])
const OLE_EXTENSIONS = new Set([".doc", ".xls", ".ppt", ".msg"])
const TEXT_EXTENSIONS = new Set([".txt", ".csv", ".eml", ".dxf"])

function uploadError(message, statusCode = 422) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function startsWith(buffer, signature, offset = 0) {
  return buffer.length >= offset + signature.length && signature.every((byte, index) => buffer[offset + index] === byte)
}

function appearsToBeText(buffer) {
  if (buffer.includes(0)) return false
  let suspicious = 0
  for (const byte of buffer) {
    if (byte < 9 || (byte > 13 && byte < 32)) suspicious += 1
  }
  return buffer.length === 0 || suspicious / buffer.length < 0.02
}

function contentMatchesExtension(extension, buffer) {
  if (ZIP_EXTENSIONS.has(extension)) return startsWith(buffer, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buffer, [0x50, 0x4b, 0x05, 0x06])
  if (OLE_EXTENSIONS.has(extension)) return startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  if (extension === ".rar") return startsWith(buffer, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])
  if (extension === ".pdf") return buffer.subarray(0, 5).toString("ascii") === "%PDF-"
  if (extension === ".png") return startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if ([".jpg", ".jpeg"].includes(extension)) return startsWith(buffer, [0xff, 0xd8, 0xff])
  if (extension === ".webp") return buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP"
  if (extension === ".dwg") return buffer.subarray(0, 4).toString("ascii") === "AC10"
  if ([".step", ".stp"].includes(extension)) return appearsToBeText(buffer) && buffer.toString("ascii").toUpperCase().includes("ISO-10303-21")
  if (TEXT_EXTENSIONS.has(extension)) return appearsToBeText(buffer)
  return false
}

async function inspectFile(file) {
  if (!file?.path || !file.originalname) throw uploadError("A valid upload is required", 400)
  const stats = await fs.promises.stat(file.path)
  if (!stats.isFile() || stats.size === 0) throw uploadError("Empty files cannot be uploaded")
  const handle = await fs.promises.open(file.path, "r")
  try {
    const sample = Buffer.alloc(Math.min(stats.size, 8192))
    await handle.read(sample, 0, sample.length, 0)
    const extension = path.extname(file.originalname).toLowerCase()
    if (!contentMatchesExtension(extension, sample)) {
      throw uploadError(`The contents of ${file.originalname} do not match its file extension`)
    }
  } finally {
    await handle.close()
  }
}

async function validateUpload(req, _res, next) {
  if (!req.file) return next()
  try {
    await inspectFile(req.file)
    next()
  } catch (error) {
    await fs.promises.unlink(req.file.path).catch(() => null)
    req.file = undefined
    next(error)
  }
}

module.exports = { inspectFile, validateUpload, contentMatchesExtension }
