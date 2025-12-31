import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const fromDir = path.join(root, "web", "dist");
const toDir = path.join(root, "server", "public");

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const srcPath = path.join(from, entry.name);
    const dstPath = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(srcPath, dstPath);
    else fs.copyFileSync(srcPath, dstPath);
  }
}

if (!fs.existsSync(fromDir)) {
  throw new Error(`Missing web build output at ${fromDir}. Run: npm -w web run build`);
}

fs.rmSync(toDir, { recursive: true, force: true });
copyDir(fromDir, toDir);
console.log("Synced web/dist -> server/public");
