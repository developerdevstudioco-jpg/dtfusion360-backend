const DEV_CORS_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:4173",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:5173",
]

const parseOrigins = (value) => String(value || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean)

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters")
  }
  return secret
}

const getCorsOrigins = () => {
  const configured = parseOrigins(process.env.CORS_ORIGINS)
  if (process.env.NODE_ENV === "production") {
    if (configured.length > 0) return configured
    throw new Error("CORS_ORIGINS must be configured in production")
  }
  return [...new Set([...DEV_CORS_ORIGINS, ...configured])]
}

const createCorsOptions = () => {
  const allowedOrigins = new Set(getCorsOrigins())
  return {
    credentials: true,
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true)
      const error = new Error("Origin is not allowed by CORS policy")
      error.statusCode = 403
      return callback(error)
    },
  }
}

const validateSecurityConfig = () => {
  getJwtSecret()
  getCorsOrigins()
}

module.exports = {
  createCorsOptions,
  getCorsOrigins,
  getJwtSecret,
  validateSecurityConfig,
}
