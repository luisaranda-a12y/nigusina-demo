// Round-trip the actual renderer with synthetic URLs, including long preview domains.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const jsQR = require("jsqr");
const html = fs.readFileSync("index.html", "utf8");
const start = html.indexOf("const MiniQR =");
const end = html.indexOf("})();", html.indexOf("return { encode, drawToCanvas };", start));
assert(start >= 0 && end > start);
const qr = require("node:vm").runInNewContext(html.slice(start, end + 5) + ";MiniQR", { TextEncoder });
function decode(text, pixels) {
  const canvas = {
    getContext() {
      const w = this.width;
      this.data = new Uint8ClampedArray(w * this.height * 4).fill(255);
      const buf = this.data;
      return {
        fillRect(x, y, width, height) {
          if (this.fillStyle === "#FFFFFF") return;
          for (let j = y; j < y + height; j++)
            for (let i = x; i < x + width; i++) buf.fill(12, 4 * (w * j + i), 4 * (w * j + i) + 3);
        },
      };
    },
  };
  qr.drawToCanvas(canvas, text, pixels);
  return jsQR(canvas.data, canvas.width, canvas.height)?.data;
}
module.exports = decode;
if (require.main === module) {
  const url =
    "https://nigusina-demo-123456789-ereinexo-pro.vercel.app/?r=nigusina&mesa=5#q=00000000-0000-4000-8000-000000000000";
  const lengths = [14, 26, 42, 62, 84, 106, 107, url.length, 122, 123, 152, 153, 180, 181, 213];
  for (const n of lengths) {
    const text = url.slice(0, n).padEnd(n, "x");
    for (const px of [240, 420]) assert.equal(decode(text, px) === text, true, "QR " + n + " bytes at " + px);
  }
  assert.throws(() => qr.encode("x".repeat(214)), /demasiado larga/);
  console.log("PASS", lengths.length * 2, "QR round-trips, versions 1-10, including long preview URLs");
}
