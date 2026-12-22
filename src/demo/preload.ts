import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("mailDemo", {
  getTemplates: () => ipcRenderer.invoke("demo:get-templates"),
  openDraft: (address: string, type: string) => ipcRenderer.invoke("demo:open-draft", address, type),
  getAutoStatus: () => ipcRenderer.invoke("demo:auto-status"),
  getOutlookAccounts: () => ipcRenderer.invoke("demo:outlook-accounts"),
  cancelAuto: () => ipcRenderer.invoke("demo:cancel-auto"),
  scheduleAuto: (sender: string, recipient: string, type: string) => ipcRenderer.invoke("demo:schedule-auto", sender, recipient, type),
  calculatePresentation: (start: string, years: number) => ipcRenderer.invoke("presentation:calculate", start, years),
});
