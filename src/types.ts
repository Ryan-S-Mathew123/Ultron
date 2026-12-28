export interface UltronApi {
  getStatus: () => Promise<{ connected: boolean; error?: string }>;
  getModels: () => Promise<Array<{ name: string; size?: number; supportsVision: boolean }>>;
  getVisionModels: () => Promise<Array<{ name: string; size?: number; supportsVision: boolean }>>;
  chat: (payload: {
    requestId: string;
    model: string;
    prompt: string;
    image?: string;
    history: Array<{ role: "user" | "assistant"; content: string }>;
  }) => Promise<string>;
  onChatChunk: (listener: (chunk: { requestId: string; content: string }) => void) => () => void;
  beginVoiceInput: () => Promise<void>;
  prepareVoiceRecognizer: (payload: { language: string }) => Promise<{ ready: boolean }>;
  endVoiceInput: () => Promise<void>;
  getVoiceStatus: () => Promise<{
    runtimeReady: boolean;
    modelReady: boolean;
    languages: Array<{ language: string; label: string; installed: boolean }>;
  }>;
  installVoiceModel: (payload: { language: string }) => Promise<{ installed: boolean; alreadyInstalled?: boolean; cancelled?: boolean }>;
  transcribeVoice: (payload: { audioBase64: string; language: string }) => Promise<string>;
  searchWeb: (payload: { query: string }) => Promise<Array<{ title: string; url: string; snippet: string }>>;
  openExternal: (payload: { url: string }) => Promise<{ opened: boolean; cancelled?: boolean }>;
  getPcStatus: () => Promise<{
    platform: string;
    processorCount: number;
    memoryTotal: number;
    memoryFree: number;
    uptimeSeconds: number;
  }>;
  openBuiltinApp: (payload: { appId: "calculator" | "notepad" }) => Promise<{ opened: boolean; cancelled?: boolean }>;
  captureScreen: () => Promise<string | null>;
  openSelectedFile: () => Promise<{ opened: boolean; cancelled?: boolean }>;
  getAllowedPrograms: () => Promise<Array<{ id: string; name: string }>>;
  addAllowedProgram: () => Promise<{ added: boolean; cancelled?: boolean; alreadyAllowed?: boolean }>;
  launchAllowedProgram: (payload: { id: string }) => Promise<{ launched: boolean; cancelled?: boolean }>;
  removeAllowedProgram: (payload: { id: string }) => Promise<{ removed: boolean; cancelled?: boolean }>;
}

declare global {
  interface Window {
    ultron: UltronApi;
  }
}
