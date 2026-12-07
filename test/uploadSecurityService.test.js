const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { inspectFile, scanForViruses, contentMatchesExtension } = require("../src/services/uploadSecurityService")

test("upload inspection recognizes Outlook and archive container signatures", () => {
  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04])
  const rar = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])
  assert.equal(contentMatchesExtension(".msg", ole), true)
  assert.equal(contentMatchesExtension(".eml", Buffer.from("From: sender@example.com\r\nSubject: Test\r\n")), true)
  assert.equal(contentMatchesExtension(".zip", zip), true)
  assert.equal(contentMatchesExtension(".rar", rar), true)
})

test("upload inspection rejects a renamed executable", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dt-upload-test-"))
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, "renamed.pdf")
  await fs.promises.writeFile(filePath, Buffer.from("MZ executable content"))
  await assert.rejects(
    inspectFile({ path: filePath, originalname: "renamed.pdf" }),
    /do not match its file extension/,
  )
})

test("antivirus check rejects the EICAR test signature", async (t) => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dt-virus-test-"))
  t.after(() => fs.promises.rm(directory, { recursive: true, force: true }))
  const filePath = path.join(directory, "eicar.txt")
  await fs.promises.writeFile(filePath, "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*")
  await assert.rejects(scanForViruses(filePath), /failed the antivirus scan/)
})
