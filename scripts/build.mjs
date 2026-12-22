import { cp, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";

await build({
  entryPoints: {
    "main/index": "src/main/index.ts",
    "preload/index": "src/preload/index.ts",
    "demo/main": "src/demo/main.ts",
    "demo/preload": "src/demo/preload.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  format: "cjs",
  packages: "external",
  platform: "node",
  target: "node24",
  tsconfigRaw: { compilerOptions: {} },
});
await Promise.all([
  cp("src/main/db/migrations", "dist/main/db/migrations", { recursive: true }),
  cp("src/renderer", "dist/renderer", { recursive: true }),
  cp("src/demo/renderer", "dist/demo/renderer", { recursive: true }),
  cp("src/demo/send-demo-mail.ps1", "dist/demo/send-demo-mail.ps1"),
  cp("src/main/mail/outlook-drafts.ps1", "dist/main/mail/outlook-drafts.ps1"),
  writeFile("dist/main/sample.cjs", 'process.argv.push("--sample"); require("./index.cjs");\n'),
]);
await build({
  entryPoints: ["src/renderer/workspace.jsx"],
  outfile: "dist/renderer/workspace.js",
  bundle: true, platform: "browser", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  tsconfigRaw: { compilerOptions: {} },
});
const css = spawnSync(process.execPath, ["node_modules/@tailwindcss/cli/dist/index.mjs",
  "-i", "src/renderer/workspace.css", "-o", "dist/renderer/workspace.css", "--minify"], { stdio: "inherit" });
if (css.status !== 0) throw css.error ?? new Error("화면 스타일을 빌드하지 못했습니다.");
