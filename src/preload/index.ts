import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("renewalSettings", {
  getStatus: () => ipcRenderer.invoke("settings:get-status"),
  setAutoStart: (enabled: boolean) => ipcRenderer.invoke("settings:set-auto-start", enabled),
  getMail: () => ipcRenderer.invoke("mail:get"),
  saveMail: (values: unknown, password: string) => ipcRenderer.invoke("mail:save", values, password),
  testMail: (recipient: string) => ipcRenderer.invoke("mail:test", recipient),
  getMailActivity: () => ipcRenderer.invoke("mail:activity"),
  resendMail: (id: number, recipient: string) => ipcRenderer.invoke("mail:resend", id, recipient),
  reviewMail: (id: number, didSend: boolean) => ipcRenderer.invoke("mail:review", id, didSend),
  getDrafts: () => ipcRenderer.invoke("mail:drafts"),
  checkDrafts: () => ipcRenderer.invoke("mail:check-drafts"),
  openDraft: (id: number) => ipcRenderer.invoke("mail:open-draft", id),
  run: (action: string, ...args: unknown[]) => ipcRenderer.invoke("workspace:run", action, args),
  lock: (action: string, ...args: unknown[]) => ipcRenderer.invoke("workspace:lock", action, ...args),
});
