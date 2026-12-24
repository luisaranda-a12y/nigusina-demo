const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");
const src = html.split("<script>")[1].split("</script>")[0];
const ids = [...html.split("<script")[0].matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
assert.equal(ids.length, new Set(ids).size);
const scripts = [
  src,
  ...["cloud", "design"].map((name) => fs.readFileSync("assets/" + name + ".js", "utf8")),
];
for (const js of scripts) {
  new vm.Script(js);
  assert(
    !/sb_secret_|service_role|eyJ[A-Za-z0-9_-]{30,}\.|masterKey\s*[:=]|\badminPin\s*[:=]|catch\s*\([^)]*\)\s*\{\s*\}/.test(
      js,
    ),
  );
}
const missing = [...scripts.join("\n").matchAll(/(?:getElementById|\bel)\(["']([\w-]+)["']\)/g)]
  .map((m) => m[1])
  .filter((id) => !ids.includes(id) && !id.startsWith("design_"));
assert.deepEqual(missing, []);
let config;
const read = () =>
  require("../api/config")(
    {},
    {
      setHeader() {},
      status() {
        return this;
      },
      json(value) {
        config = value;
      },
    },
  );
process.env.VERCEL_ENV = "preview";
process.env.SUPABASE_URL = "https://nkigsojybikbjomniqlo.supabase.co";
process.env.QA_SUPABASE_URL = process.env.SUPABASE_URL;
process.env.QA_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_example";
read();
assert.equal(config.configured, false);
process.env.QA_SUPABASE_URL = "https://abcdefghijklmnopqrst.supabase.co";
read();
assert.equal(config.configured, true);
delete process.env.QA_SUPABASE_PUBLISHABLE_KEY;
read();
assert.equal(config.configured, false);
console.log(
  "PASS syntax,",
  ids.length,
  "static IDs, direct selectors, credential patterns and preview isolation",
);
const digest = require("node:crypto").createHash("sha256").update(src).digest("base64");
assert(JSON.stringify(require("../vercel.json")).includes("sha256-" + digest), "refresh inline script CSP hash");
