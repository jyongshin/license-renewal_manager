import { spawn } from "node:child_process";
import electron from "electron";

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;

const options = process.argv.slice(2);
const entry = options[0] === "--demo" ? "dist/demo/main.cjs" : ".";
const child = spawn(electron, [entry, ...options.filter((option) => option !== "--demo")], {
  env: environment,
  stdio: "inherit",
});
child.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
