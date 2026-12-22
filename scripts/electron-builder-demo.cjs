const common = require("./electron-builder.cjs");
module.exports = {
  ...common,
  appId: "com.example.licenserenewal.demo",
  productName: "라이선스 갱신 관리 시연판",
  extraMetadata: { main: "dist/main/sample.cjs" },
  win: { ...common.win, target: "portable", artifactName: "LicenseRenewal-Demo.exe" },
};
