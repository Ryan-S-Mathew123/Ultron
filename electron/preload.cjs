const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ultron", {
  getStatus: () => ipcRenderer.invoke("ultron:status"),
  getModels: () => ipcRenderer.invoke("ultron:models"),
  getVisionModels: () => ipcRenderer.invoke("ultron:vision-models"),
  chat: (payload) => ipcRenderer.invoke("ultron:chat", payload),
  onChatChunk: (listener) => {
    const handler = (_event, chunk) => listener(chunk);
    ipcRenderer.on("ultron:chat-chunk", handler);
    return () => ipcRenderer.removeListener("ultron:chat-chunk", handler);
  },
  beginVoiceInput: () => ipcRenderer.invoke("ultron:voice-start"),
  prepareVoiceRecognizer: (payload) => ipcRenderer.invoke("ultron:voice-prepare", payload),
  endVoiceInput: () => ipcRenderer.invoke("ultron:voice-stop"),
  getVoiceStatus: () => ipcRenderer.invoke("ultron:voice-status"),
  installVoiceModel: (payload) => ipcRenderer.invoke("ultron:voice-install-model", payload),
  transcribeVoice: (payload) => ipcRenderer.invoke("ultron:voice-transcribe", payload),
  searchWeb: (payload) => ipcRenderer.invoke("ultron:web-search", payload),
  openExternal: (payload) => ipcRenderer.invoke("ultron:open-external", payload),
  getPcStatus: () => ipcRenderer.invoke("ultron:pc-status"),
  openBuiltinApp: (payload) => ipcRenderer.invoke("ultron:pc-open-builtin", payload),
  captureScreen: () => ipcRenderer.invoke("ultron:pc-capture-screen"),
  openSelectedFile: () => ipcRenderer.invoke("ultron:pc-open-file"),
  getAllowedPrograms: () => ipcRenderer.invoke("ultron:pc-list-programs"),
  addAllowedProgram: () => ipcRenderer.invoke("ultron:pc-add-program"),
  launchAllowedProgram: (payload) => ipcRenderer.invoke("ultron:pc-launch-program", payload),
  removeAllowedProgram: (payload) => ipcRenderer.invoke("ultron:pc-remove-program", payload),
});
