const { existsSync } = require("node:fs");

module.exports = {
  appId: "com.example.licenserenewal",
  productName: "라이선스 갱신 관리",
  directories: { output: "release" },
  electronDist: existsSync("node_modules/electron/dist/electron.exe") ? "node_modules/electron/dist" : undefined,
  files: ["dist/**/*", "package.json"],
  asarUnpack: ["**/*.node"],
  npmRebuild: false,
  win: { target: "nsis", signAndEditExecutable: false, artifactName: "LicenseRenewal-Setup.exe" },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, deleteAppDataOnUninstall: false },
};
