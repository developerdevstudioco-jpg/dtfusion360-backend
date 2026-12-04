const express = require("express")
const cors = require("cors")
const dotenv = require("dotenv")
const path = require("path")
const http = require("http")
//const app = require("./app")
const connectDB = require("./config/db")

const organizationRoutes = require("./routes/organizationRoutes")
const userRoutes = require("./routes/userRoutes")
const authRoutes = require("./routes/authRoutes")
const eventRoutes = require("./routes/eventRoutes")
const momRoutes = require("./routes/momRoutes")
const fileRoutes = require("./routes/fileRoutes")
const managerRoutes = require("./routes/managerRoutes")
const calibrationRoutes = require("./routes/calibrationRoutes")
const rbacRoutes = require("./routes/rbacRoutes")
const assetsRoutes = require("./routes/assetsRoutes")
const chatRoutes = require("./routes/chatRoutes")
const taskRoutes = require("./routes/taskRoutes")
const myWorksRoutes = require("./routes/myWorksRoutes")
const taskGroupRoutes = require("./routes/taskGroupRoutes")
const projectRoutes = require("./routes/projectRoutes")
const activityLogRoutes = require("./routes/activityLogRoutes")
const repositoryRoutes = require("./routes/repositoryRoutes")
const requestFormRoutes = require("./routes/requestFormRoutes")
const activityLogger = require("./middleware/activityLogger")
const { apiRateLimiter, authRateLimiter } = require("./middleware/rateLimiters")
const { createCorsOptions, validateSecurityConfig } = require("./config/security")

// ✅ NEW: STOMP socket
const initStompServer = require("./socket/stompServer")

dotenv.config()
const app = express()

app.use(cors(createCorsOptions()))
app.set("trust proxy", 1)
app.use("/api", apiRateLimiter)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("X-Frame-Options", "DENY")
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
  next()
})
app.use(express.json({ limit: '50mb' }))
app.use(express.urlencoded({ extended: true, limit: '50mb' }))
app.use(activityLogger)

app.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

// Only serve built frontend in production when the app is deployed together.
if (process.env.NODE_ENV === "production") {
  app.use(express.static(path.join(__dirname, "../../build")))
}

// ROUTES
app.use("/api/organization", organizationRoutes)
app.use("/api/users", userRoutes)
app.use("/api/auth", authRateLimiter, authRoutes)
app.use("/events", apiRateLimiter, eventRoutes)
app.use("/moms", apiRateLimiter, momRoutes)
app.use("/api/files", fileRoutes)
app.use("/api/managers", managerRoutes)
app.use("/api/calibrations", calibrationRoutes)
app.use("/api/rbac", rbacRoutes)
app.use("/", assetsRoutes)
app.use("/api/chat", chatRoutes)
app.use("/api/tasks", taskRoutes);
app.use("/api/my-works", myWorksRoutes);
app.use("/api/task-groups", taskGroupRoutes);
app.use("/api/projects", projectRoutes);
app.use("/api/logs", activityLogRoutes)
app.use("/api/repository", repositoryRoutes)
app.use("/api/request-forms", requestFormRoutes)

app.get("/", (req, res) => res.send("DT Fusion360 Backend Running"))

/* =========================
   🔥 STOMP WEBSOCKET
========================= */

// ✅ create HTTP server
const server = http.createServer(app)

// ✅ attach STOMP server (IMPORTANT)
initStompServer(server)

/* =========================
   🚀 START SERVER
========================= */

const PORT = process.env.PORT || 8080

const startServer = async () => {
  try {
    validateSecurityConfig()
    await connectDB()
    server.listen(PORT, () => {
      console.log(`🚀 Server + STOMP WS running on ${PORT}`)
    })
  } catch (error) {
    console.error("Failed to start server")
    console.error(error.message)
    process.exitCode = 1
  }
}

if (require.main === module) startServer()

module.exports = { app, server, startServer }
