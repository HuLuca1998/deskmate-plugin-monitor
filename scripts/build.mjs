#!/usr/bin/env node
/**
 * 零依赖构建脚本：用 Node 25 原生 stripTypeScriptTypes 把 src/ 与 ui/ 中的 TypeScript 编成干净 ESM 产物落入 dist/，
 * 并复制 HTML/CSS 静态资源。产物提交进仓库供 Deskmate 直接热安装（docs/rules/16-plugins.md）。
 */
import fs from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const DIST_UI = path.join(DIST, "ui");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST_UI, { recursive: true });

function compileTs(srcPath, outPath) {
  const code = fs.readFileSync(srcPath, "utf8");
  const stripped = stripTypeScriptTypes(code, { mode: "transform" })
    // 把相对引用里的 .ts 后缀改写成 .js，让浏览器与沙箱宿主页面直接加载 ESM
    .replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(/(from\s+["'])\.\.\/src\//g, "$1../")
    .replace(/(import\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2");
  fs.writeFileSync(outPath, stripped);
}

function compileDir(srcDir, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const source = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      compileDir(source, path.join(outDir, entry.name));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      compileTs(source, path.join(outDir, entry.name.replace(/\.ts$/, ".js")));
    }
  }
}

compileDir(path.join(ROOT, "src"), DIST);

for (const file of fs.readdirSync(path.join(ROOT, "ui"))) {
  const srcPath = path.join(ROOT, "ui", file);
  if (file.endsWith(".ts") && !file.endsWith(".test.ts")) {
    compileTs(srcPath, path.join(DIST_UI, file.replace(/\.ts$/, ".js")));
  } else if (file.endsWith(".html") || file.endsWith(".css")) {
    fs.copyFileSync(srcPath, path.join(DIST_UI, file));
  }
}

console.log("Built deskmate-plugin-monitor into dist/");
