const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("overlay", {
  onCommand: (fn) => ipcRenderer.on("overlay", (_e, cmd) => fn(cmd)),
});
