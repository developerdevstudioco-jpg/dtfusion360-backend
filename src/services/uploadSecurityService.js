const fs = require("fs")
const path = require("path")
const { spawn } = require("child_process")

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

function runClamScan(filePath) {
  const command = String(process.env.CLAMAV_COMMAND || "clamscan").trim()
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["--no-summary", "--infected", filePath], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (chunk) => { output += chunk.toString() })
    child.stderr.on("data", (chunk) => { output += chunk.toString() })
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, output: output.trim() }))
  })
}

function windowsDefenderCommand() {
  if (process.platform !== "win32") return null
  const programData = process.env.ProgramData || "C:\\ProgramData"
  const platformRoot = path.join(programData, "Microsoft", "Windows Defender", "Platform")
  try {
    const versions = fs.readdirSync(platformRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const version of versions) {
      const candidate = path.join(platformRoot, version, "MpCmdRun.exe")
      if (fs.existsSync(candidate)) return candidate
    }
  } catch (_error) {
    // Fall through to the legacy Defender location.
  }
  const legacy = path.join(process.env.ProgramFiles || "C:\\Program Files", "Windows Defender", "MpCmdRun.exe")
  return fs.existsSync(legacy) ? legacy : null
}

function runWindowsDefenderScan(filePath) {
  const command = windowsDefenderCommand()
  if (!command) return Promise.reject(Object.assign(new Error("Windows Defender command is unavailable"), { code: "ENOENT" }))
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["-Scan", "-ScanType", "3", "-File", path.resolve(filePath), "-DisableRemediation"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (chunk) => { output += chunk.toString() })
    child.stderr.on("data", (chunk) => { output += chunk.toString() })
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, output: output.trim() }))
  })
}

async function scanForViruses(filePath) {
  const sample = await fs.promises.readFile(filePath)
  if (sample.toString("ascii").includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")) {
    throw uploadError("The file failed the antivirus scan")
  }

  const configuredMode = String(process.env.UPLOAD_VIRUS_SCAN_MODE || "").trim().toLowerCase()
  const mode = configuredMode || (process.env.NODE_ENV === "production" ? "required" : "optional")
  if (mode === "disabled") return { status: "disabled" }

  try {
    const result = await runClamScan(filePath)
    if (result.code === 0) return { status: "clean", engine: "clamav" }
    if (result.code === 1) throw uploadError("The file failed the antivirus scan")
    throw uploadError(`Antivirus scan failed${result.output ? `: ${result.output}` : ""}`, 503)
  } catch (error) {
    if (error.statusCode) throw error
    try {
      const result = await runWindowsDefenderScan(filePath)
      if (result.code === 0) return { status: "clean", engine: "windows-defender" }
      if (result.code === 2 || /threat|infected|malware/i.test(result.output)) throw uploadError("The file failed the antivirus scan")
      throw uploadError(`Antivirus scan failed${result.output ? `: ${result.output}` : ""}`, 503)
    } catch (fallbackError) {
      if (fallbackError.statusCode) throw fallbackError
      if (mode === "required") throw uploadError("Antivirus scanning is temporarily unavailable", 503)
      return { status: "basic-check-only" }
    }
  }
}

async function validateAndScanUpload(req, _res, next) {
  if (!req.file) return next()
  try {
    await inspectFile(req.file)
    req.file.securityScan = await scanForViruses(req.file.path)
    next()
  } catch (error) {
    await fs.promises.unlink(req.file.path).catch(() => null)
    req.file = undefined
    next(error)
  }
}

module.exports = { inspectFile, scanForViruses, validateAndScanUpload, contentMatchesExtension, runWindowsDefenderScan }
