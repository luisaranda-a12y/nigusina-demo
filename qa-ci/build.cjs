// Publish only frontend assets. API routes remain separate serverless functions.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const files = [
  "index.html",
  "assets/cloud.js",
  "assets/design.js",
  "assets/purify.min.js",
  "assets/themes.css",
  "assets/DOMPurify-LICENSE",
];
fs.mkdirSync("public/assets", { recursive: true });
for (const file of files) fs.copyFileSync(file, "public/" + file);
if (
  process.env.VERCEL_ENV === "preview" &&
  process.env.VERCEL_GIT_COMMIT_REF === "audit/nigusina-stability" &&
  fs.existsSync("qa-ci/verify-once")
) {
  execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: __dirname,
    stdio: "inherit",
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  require("./verify.cjs");
}
