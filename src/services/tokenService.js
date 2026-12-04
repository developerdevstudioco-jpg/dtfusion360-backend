const jwt = require("jsonwebtoken")
const { getJwtSecret } = require("../config/security")

const signAccessToken = (payload, options = {}) => jwt.sign(
  payload,
  getJwtSecret(),
  { expiresIn: "1d", ...options }
)

const verifyAccessToken = (token) => jwt.verify(token, getJwtSecret())

module.exports = { signAccessToken, verifyAccessToken }
