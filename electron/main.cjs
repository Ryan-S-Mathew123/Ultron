const { app, BrowserWindow, dialog, desktopCapturer, ipcMain, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { pathToFileURL } = require("node:url");

const OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const VOICE_MODELS = Object.freeze({
  "en-US": {
    label: "English (US)",
    directory: "vosk-model-small-en-us-0.15",
    url: "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip",
  },
  es: {
    label: "Spanish",
    directory: "vosk-model-small-es-0.42",
    url: "https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.zip",
  },
  fr: {
    label: "French",
    directory: "vosk-model-small-fr-0.22",
    url: "https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip",
  },
  de: {
    label: "German",
    directory: "vosk-model-small-de-0.15",
    url: "https://alphacephei.com/vosk/models/vosk-model-small-de-0.15.zip",
  },
});
const MAX_PROMPT_LENGTH = 12000;
const CHAT_TIMEOUT_MS = 120000;
const MAX_IMAGE_LENGTH = 10 * 1024 * 1024;
const MAX_VOICE_AUDIO_BYTES = 16_000 * 2 * 60;
const MAX_MODEL_ARCHIVE_BYTES = 80 * 1024 * 1024;
const OPENABLE_EXTENSIONS = new Set([".txt", ".md", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".wav", ".mp4", ".csv"]);
const modelCapabilityCache = new Map();
let mainWindow;
let voicePermissionActive = false;
let voiceWorker;
let voiceWorkerReadyPromise;
let voiceWorkerReadyResolve;
let voiceWorkerReadyReject;
let voiceWorkerOutput = "";
let voiceWorkerLanguage;
const voiceWorkerRequests = new Map();
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTrustedSender(event) {
  return Boolean(
    mainWindow &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame,
  );
}

function canUseMicrophone(contents) {
  return Boolean(
    mainWindow &&
    contents === mainWindow.webContents &&
    isAppUrl(contents.mainFrame.url) &&
    voicePermissionActive,
  );
}

function isAppUrl(url) {
  const devUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  return url === pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).href;
}

function getErrorMessage(error) {
  return error instanceof Error ? error.message : "Unexpected local service error.";
}

async function ollamaRequest(endpoint, options) {
  const response = await fetch(`${OLLAMA_BASE_URL}${endpoint}`, {
    ...options,
    signal: AbortSignal.timeout(30000),
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });

  if (!response.ok) {
    throw new Error(`Ollama returned HTTP ${response.status}.`);
  }

  return response.json();
}

async function getModels() {
  const result = await ollamaRequest("/api/tags", { method: "GET" });
  if (!Array.isArray(result.models)) {
    throw new Error("Ollama returned an invalid model list.");
  }
  return result.models
    .filter((model) => model && typeof model.name === "string")
    .map((model) => ({
      name: model.name,
      size: model.size,
      supportsVision: modelCapabilityCache.get(model.name) ?? false,
    }));
}

async function getVisionModels() {
  const models = await getModels();
  return Promise.all(models.map(async (model) => {
    let supportsVision = modelCapabilityCache.get(model.name);
    if (supportsVision === undefined) {
      const details = await ollamaRequest("/api/show", {
        method: "POST",
        body: JSON.stringify({ name: model.name }),
      });
      supportsVision = Array.isArray(details.capabilities) && details.capabilities.includes("vision");
      modelCapabilityCache.set(model.name, supportsVision);
    }
    return { ...model, supportsVision };
  }));
}

function getVoicePaths(language = "en-US") {
  const selectedModel = VOICE_MODELS[language];
  if (!selectedModel) throw new Error("Choose a supported offline voice language.");
  const userData = app.getPath("userData");
  return {
    language,
    modelInfo: selectedModel,
    python: path.join(__dirname, "..", ".venv", "Scripts", "python.exe"),
    worker: path.join(__dirname, "voice_worker.py"),
    extractor: path.join(__dirname, "extract_vosk_model.py"),
    model: path.join(userData, "models", selectedModel.directory),
    archive: path.join(userData, "models", `${selectedModel.directory}.zip`),
  };
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function getVoiceStatus() {
  const paths = getVoicePaths();
  const languages = await Promise.all(Object.entries(VOICE_MODELS).map(async ([language, info]) => ({
    language,
    label: info.label,
    installed: await pathExists(path.join(app.getPath("userData"), "models", info.directory, "am", "final.mdl")),
  })));
  return {
    runtimeReady: await pathExists(paths.python),
    modelReady: await pathExists(path.join(paths.model, "am", "final.mdl")),
    languages,
  };
}

async function confirmNativeAction(message, detail, confirmLabel) {
  const result = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Ultron safety confirmation",
    message,
    detail,
    buttons: [confirmLabel, "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return result.response === 0;
}

function runPythonExtractor(python, script, archive, model) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [script, archive, model], {
      cwd: path.join(__dirname, ".."),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || stdout.trim() || "Model extraction failed."));
    });
  });
}

async function installVoiceModel(payload) {
  const language = isPlainObject(payload) && typeof payload.language === "string" ? payload.language : "en-US";
  const paths = getVoicePaths(language);
  if (!(await pathExists(paths.python))) {
    throw new Error("Offline voice runtime is missing. Run npm run voice:setup first.");
  }
  if (await pathExists(path.join(paths.model, "am", "final.mdl"))) {
    return { installed: true, alreadyInstalled: true };
  }

  const confirmed = await confirmNativeAction(
    `Download the offline ${paths.modelInfo.label} voice model?`,
    `Ultron will download this fixed Vosk small model from alphacephei.com. Speech recognition will run on this PC.`,
    "Download model",
  );
  if (!confirmed) return { installed: false, cancelled: true };

  await fs.mkdir(path.dirname(paths.model), { recursive: true });
  if (!(await pathExists(paths.archive))) {
    const temporaryArchive = `${paths.archive}.${Date.now()}.download`;
    const response = await fetch(paths.modelInfo.url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(180000),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Voice model download failed (HTTP ${response.status}).`);
    }

    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_MODEL_ARCHIVE_BYTES) {
      throw new Error("The voice model archive is larger than the allowed limit.");
    }

    let downloaded = 0;
    const sizeGuard = new Transform({
      transform(chunk, _encoding, callback) {
        downloaded += chunk.length;
        if (downloaded > MAX_MODEL_ARCHIVE_BYTES) {
          callback(new Error("The voice model archive is larger than the allowed limit."));
        } else {
          callback(null, chunk);
        }
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      sizeGuard,
      createWriteStream(temporaryArchive, { flags: "wx" }),
    );
    await fs.rename(temporaryArchive, paths.archive);
  }

  const archiveStat = await fs.stat(paths.archive);
  if (archiveStat.size === 0 || archiveStat.size > MAX_MODEL_ARCHIVE_BYTES) {
    throw new Error("The saved voice model archive has an invalid size.");
  }
  await runPythonExtractor(paths.python, paths.extractor, paths.archive, paths.model);
  return { installed: true, alreadyInstalled: false };
}

async function transcribeVoiceAudio(payload) {
  if (
    !isPlainObject(payload) ||
    typeof payload.audioBase64 !== "string" ||
    payload.audioBase64.length === 0 ||
    payload.audioBase64.length > Math.ceil(MAX_VOICE_AUDIO_BYTES * 4 / 3) + 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.audioBase64)
  ) {
    throw new Error("Invalid voice audio.");
  }
  const language = payload.language ?? "en-US";
  if (typeof language !== "string" || !Object.hasOwn(VOICE_MODELS, language)) {
    throw new Error("Choose a supported offline voice language.");
  }
  const paths = getVoicePaths(language);
  if (!(await pathExists(paths.python))) {
    throw new Error("Offline voice runtime is missing. Run npm run voice:setup first.");
  }
  if (!(await pathExists(path.join(paths.model, "am", "final.mdl")))) {
    throw new Error("Install the offline voice model from the Voice setup page first.");
  }

  const audio = Buffer.from(payload.audioBase64, "base64");
  if (audio.length === 0 || audio.length > MAX_VOICE_AUDIO_BYTES || audio.length % 2 !== 0) {
    throw new Error("Voice audio must be mono 16 kHz PCM and no longer than 60 seconds.");
  }

  const child = await startVoiceRecognizer(paths);
  const requestId = crypto.randomUUID();
  const resultPromise = new Promise((resolve, reject) => {
    voiceWorkerRequests.set(requestId, { resolve, reject });
  });
  child.stdin.write(`${JSON.stringify({ requestId, audioBase64: payload.audioBase64 })}\n`);
  return resultPromise;
}

function handleVoiceWorkerLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    throw new Error("The local voice worker returned invalid data.");
  }
  if (message.ready === true) {
    voiceWorkerReadyResolve?.();
    voiceWorkerReadyResolve = undefined;
    voiceWorkerReadyReject = undefined;
    return;
  }
  if (typeof message.requestId !== "string") {
    throw new Error("The local voice worker returned an invalid request ID.");
  }
  const pending = voiceWorkerRequests.get(message.requestId);
  if (!pending) return;
  voiceWorkerRequests.delete(message.requestId);
  if (typeof message.error === "string") pending.reject(new Error(message.error));
  else if (typeof message.text === "string") pending.resolve(message.text);
  else pending.reject(new Error("The local voice worker returned an invalid transcription."));
}

async function startVoiceRecognizer(paths = getVoicePaths()) {
  if (voiceWorker && voiceWorkerReadyPromise) {
    if (voiceWorkerLanguage === paths.language) {
      await voiceWorkerReadyPromise;
      return voiceWorker;
    }
    await stopVoiceRecognizer();
  }
  if (!(await pathExists(paths.python))) {
    throw new Error("Offline voice runtime is missing. Run npm run voice:setup first.");
  }
  if (!(await pathExists(path.join(paths.model, "am", "final.mdl")))) {
    throw new Error("Install the offline voice model from the Voice setup page first.");
  }

  voiceWorkerOutput = "";
  voiceWorkerLanguage = paths.language;
  voiceWorker = spawn(paths.python, [paths.worker, paths.model, "--session"], {
      cwd: path.join(__dirname, ".."),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const child = voiceWorker;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    voiceWorkerOutput += chunk;
    const lines = voiceWorkerOutput.split(/\r?\n/);
    voiceWorkerOutput = lines.pop() ?? "";
    try {
      for (const line of lines) {
        if (line.trim()) handleVoiceWorkerLine(line);
      }
    } catch (error) {
      const rejectReady = voiceWorkerReadyReject;
      rejectReady?.(error);
      void stopVoiceRecognizer();
    }
  });
  child.once("error", (error) => {
    voiceWorkerReadyReject?.(error);
    for (const request of voiceWorkerRequests.values()) request.reject(error);
    voiceWorkerRequests.clear();
  });
  child.once("close", (code) => {
    if (voiceWorker === child) {
      voiceWorker = undefined;
      voiceWorkerReadyPromise = undefined;
      voiceWorkerLanguage = undefined;
    }
    const error = new Error(code === 0 ? "Offline voice session ended." : "Offline voice worker stopped unexpectedly.");
    voiceWorkerReadyReject?.(error);
    voiceWorkerReadyReject = undefined;
    for (const request of voiceWorkerRequests.values()) request.reject(error);
    voiceWorkerRequests.clear();
  });

  voiceWorkerReadyPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      voiceWorkerReadyResolve = undefined;
      voiceWorkerReadyReject = undefined;
      reject(new Error("Local voice recognizer did not start in time."));
      child.kill();
    }, 90000);
    voiceWorkerReadyResolve = () => {
      clearTimeout(timeout);
      resolve();
    };
    voiceWorkerReadyReject = (error) => {
      clearTimeout(timeout);
      reject(error);
    };
  });
  await voiceWorkerReadyPromise;
  return child;
}

async function stopVoiceRecognizer() {
  const child = voiceWorker;
  voiceWorker = undefined;
  voiceWorkerReadyPromise = undefined;
  voiceWorkerLanguage = undefined;
  voiceWorkerReadyResolve = undefined;
  voiceWorkerReadyReject = undefined;
  if (!child) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimeout);
      clearTimeout(finishTimeout);
      resolve();
    };
    const killTimeout = setTimeout(() => {
      child.kill();
    }, 1500);
    const finishTimeout = setTimeout(finish, 5000);
    child.once("close", finish);
    child.stdin.end();
  });
}

function decodeHtml(value) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);|&#([0-9]+);|&([a-z]+);/gi, (_match, hex, decimal, named) => {
      try {
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        if (decimal) return String.fromCodePoint(parseInt(decimal, 10));
        return entities[String(named).toLowerCase()] ?? "";
      } catch {
        return "";
      }
    })
    .replace(/\s+/g, " ")
    .trim();
}

function getDestinationUrl(href) {
  try {
    const link = new URL(href.replace(/&amp;/g, "&"), "https://html.duckduckgo.com");
    let destination = link;
    if (link.hostname === "duckduckgo.com" && link.pathname === "/l/") {
      const target = link.searchParams.get("uddg");
      if (!target) return "";
      destination = new URL(target);
    }
    if (destination.protocol === "https:" && !destination.username && !destination.password) return destination.href;
  } catch {
    return "";
  }
  return "";
}

async function searchWeb(payload) {
  const query = isPlainObject(payload) && typeof payload.query === "string"
    ? payload.query.trim()
    : "";
  if (!query || query.length > 250 || /[\u0000-\u001f]/.test(query)) {
    throw new Error("Enter a search query of 1–250 characters.");
  }

  const searchUrl = new URL("https://html.duckduckgo.com/html/");
  searchUrl.searchParams.set("q", query);
  const response = await fetch(searchUrl, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "User-Agent": "UltronLocalAssistant/0.1", Accept: "text/html" },
  });
  if (!response.ok) throw new Error(`DuckDuckGo returned HTTP ${response.status}.`);
  const html = await response.text();
  if (html.length > 2 * 1024 * 1024) throw new Error("DuckDuckGo returned an unexpectedly large page.");
  if (/Unfortunately, bots use DuckDuckGo|select all squares containing/i.test(html)) {
    throw new Error("DuckDuckGo blocked this automated request. Try again later or open DuckDuckGo in your browser.");
  }

  const snippets = [...html.matchAll(/<([a-z]+)\b([^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi)]
    .map((match) => decodeHtml(match[3]));
  const results = [];
  for (const match of html.matchAll(/<a\b([^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = match[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const url = href ? getDestinationUrl(href) : "";
    const title = decodeHtml(match[2]);
    if (url && title) {
      results.push({ title, url, snippet: snippets[results.length] ?? "" });
      if (results.length === 8) break;
    }
  }
  return results;
}

async function openExternalUrl(payload) {
  if (!isPlainObject(payload) || typeof payload.url !== "string" || payload.url.length > 2048) {
    throw new Error("Invalid website address.");
  }
  let url;
  try {
    url = new URL(payload.url);
  } catch {
    throw new Error("Enter a valid website address.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Only HTTPS websites without embedded credentials can be opened.");
  }
  const confirmed = await confirmNativeAction(
    "Open this website in your default browser?",
    url.href,
    "Open website",
  );
  if (!confirmed) return { opened: false, cancelled: true };
  await shell.openExternal(url.href);
  return { opened: true };
}

async function getSystemStatus() {
  return {
    platform: `${os.type()} ${os.release()}`,
    processorCount: os.cpus().length,
    memoryTotal: os.totalmem(),
    memoryFree: os.freemem(),
    uptimeSeconds: Math.floor(os.uptime()),
  };
}

function launchProcess(executable, args, workingDirectory) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: workingDirectory,
      detached: true,
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function openBuiltInApp(payload) {
  if (process.platform !== "win32") throw new Error("Built-in app launchers are available only on Windows.");
  const systemDirectory = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const apps = new Map([
    ["calculator", { executable: path.join(systemDirectory, "calc.exe"), label: "Calculator" }],
    ["notepad", { executable: path.join(systemDirectory, "notepad.exe"), label: "Notepad" }],
  ]);
  const target = isPlainObject(payload) && typeof payload.appId === "string"
    ? apps.get(payload.appId)
    : undefined;
  if (!target) throw new Error("That app is not on Ultron's built-in allowlist.");
  await fs.access(target.executable);
  const confirmed = await confirmNativeAction(
    `Open ${target.label}?`,
    "Ultron will launch only this fixed Windows app. It will not run a terminal command.",
    `Open ${target.label}`,
  );
  if (!confirmed) return { opened: false, cancelled: true };
  await launchProcess(target.executable, [], app.getPath("home"));
  return { opened: true };
}

async function capturePrimaryScreen() {
  const confirmed = await confirmNativeAction(
    "Capture the first detected screen?",
    "The screenshot stays on this PC unless you separately choose to send it to the local Ollama model.",
    "Capture screen",
  );
  if (!confirmed) return null;
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 1280, height: 720 },
  });
  const source = sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error("No screen image could be captured.");
  const image = source.thumbnail.toPNG();
  if (image.length > 7 * 1024 * 1024) throw new Error("The screen image exceeds the 7 MB safety limit.");
  return `data:image/png;base64,${image.toString("base64")}`;
}

async function openSelectedFile() {
  const choice = await dialog.showOpenDialog(mainWindow, {
    title: "Choose a file for Ultron to open",
    properties: ["openFile"],
    filters: [{
      name: "Documents and media",
      extensions: ["txt", "md", "pdf", "png", "jpg", "jpeg", "gif", "webp", "mp3", "wav", "mp4", "csv"],
    }],
  });
  if (choice.canceled || choice.filePaths.length === 0) return { opened: false, cancelled: true };
  const filePath = choice.filePaths[0];
  if (!OPENABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    throw new Error("That file type is not allowed.");
  }
  const confirmed = await confirmNativeAction(
    "Open this selected file?",
    filePath,
    "Open file",
  );
  if (!confirmed) return { opened: false, cancelled: true };
  const error = await shell.openPath(filePath);
  if (error) throw new Error(error);
  return { opened: true };
}

function getAllowedProgramsPath() {
  return path.join(app.getPath("userData"), "allowed-programs.json");
}

async function readAllowedPrograms() {
  try {
    const content = await fs.readFile(getAllowedProgramsPath(), "utf8");
    const parsed = JSON.parse(content);
    if (
      !Array.isArray(parsed) ||
      parsed.some((item) =>
        !isPlainObject(item) ||
        typeof item.id !== "string" ||
        typeof item.name !== "string" ||
        typeof item.path !== "string" ||
        path.extname(item.path).toLowerCase() !== ".exe",
      )
    ) {
      throw new Error("Saved program allowlist is invalid. Review or remove its file manually.");
    }
    return parsed;
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function addAllowedProgram() {
  const choice = await dialog.showOpenDialog(mainWindow, {
    title: "Choose a game or Windows app to allow",
    properties: ["openFile"],
    filters: [{ name: "Windows applications", extensions: ["exe"] }],
  });
  if (choice.canceled || choice.filePaths.length === 0) return { added: false, cancelled: true };
  const programPath = await fs.realpath(choice.filePaths[0]);
  const stats = await fs.stat(programPath);
  if (!stats.isFile() || path.extname(programPath).toLowerCase() !== ".exe") {
    throw new Error("Only a selected Windows .exe file can be added.");
  }
  const confirmed = await confirmNativeAction(
    "Add this executable to Ultron's allowlist?",
    `${programPath}\nUltron will still ask before launching it.`,
    "Add to allowlist",
  );
  if (!confirmed) return { added: false, cancelled: true };

  const programs = await readAllowedPrograms();
  if (programs.some((program) => program.path.toLowerCase() === programPath.toLowerCase())) {
    return { added: false, alreadyAllowed: true };
  }
  programs.push({
    id: crypto.createHash("sha256").update(programPath.toLowerCase()).digest("hex"),
    name: path.basename(programPath, ".exe"),
    path: programPath,
  });
  await fs.writeFile(getAllowedProgramsPath(), JSON.stringify(programs, null, 2), "utf8");
  return { added: true };
}

async function launchAllowedProgram(payload) {
  if (!isPlainObject(payload) || typeof payload.id !== "string" || !/^[a-f0-9]{64}$/.test(payload.id)) {
    throw new Error("Choose an app from the allowlist.");
  }
  const programs = await readAllowedPrograms();
  const program = programs.find((entry) => entry.id === payload.id);
  if (!program) throw new Error("That app is not on Ultron's allowlist.");
  const programPath = await fs.realpath(program.path);
  if (programPath.toLowerCase() !== program.path.toLowerCase()) {
    throw new Error("The allowlisted app path changed. Remove and add it again.");
  }
  const confirmed = await confirmNativeAction(
    `Launch ${program.name}?`,
    `Ultron will launch this allowlisted app with no command-line arguments:\n${program.path}`,
    `Launch ${program.name}`,
  );
  if (!confirmed) return { launched: false, cancelled: true };
  await launchProcess(programPath, [], path.dirname(programPath));
  return { launched: true };
}

async function removeAllowedProgram(payload) {
  if (!isPlainObject(payload) || typeof payload.id !== "string" || !/^[a-f0-9]{64}$/.test(payload.id)) {
    throw new Error("Choose an app from the allowlist.");
  }
  const programs = await readAllowedPrograms();
  const program = programs.find((entry) => entry.id === payload.id);
  if (!program) throw new Error("That app is not on Ultron's allowlist.");
  const confirmed = await confirmNativeAction(
    `Remove ${program.name} from the allowlist?`,
    `Ultron will no longer be able to launch:\n${program.path}`,
    "Remove app",
  );
  if (!confirmed) return { removed: false, cancelled: true };
  await fs.writeFile(
    getAllowedProgramsPath(),
    JSON.stringify(programs.filter((entry) => entry.id !== payload.id), null, 2),
    "utf8",
  );
  return { removed: true };
}

async function sendChat(payload) {
  if (
    !isPlainObject(payload) ||
    typeof payload.requestId !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(payload.requestId) ||
    typeof payload.model !== "string" ||
    typeof payload.prompt !== "string" ||
    payload.prompt.length === 0 ||
    payload.prompt.length > MAX_PROMPT_LENGTH ||
    !Array.isArray(payload.history) ||
    payload.history.length > 12
  ) {
    throw new Error("Invalid chat request.");
  }

  const history = payload.history.map((item) => {
    if (
      !isPlainObject(item) ||
      (item.role !== "user" && item.role !== "assistant") ||
      typeof item.content !== "string" ||
      item.content.length > MAX_PROMPT_LENGTH
    ) {
      throw new Error("Invalid conversation history.");
    }
    return { role: item.role, content: item.content };
  });

  const tags = await ollamaRequest("/api/tags", { method: "GET" });
  if (!Array.isArray(tags.models) || !tags.models.some((model) => model?.name === payload.model)) {
    throw new Error("Select an installed Ollama model before sending a message.");
  }

  const message = { role: "user", content: payload.prompt };
  if (payload.image !== undefined) {
    if (
      typeof payload.image !== "string" ||
      payload.image.length > MAX_IMAGE_LENGTH ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.image)
    ) {
      throw new Error("Invalid image attachment.");
    }
    message.images = [payload.image];
  }

  let response;
  try {
    response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: payload.model,
        messages: [...history, message],
        stream: true,
        keep_alive: "10m",
        options: { num_predict: 256 },
      }),
    });
  } catch (error) {
    if (error?.name === "TimeoutError") {
      throw new Error("Ollama took longer than 2 minutes. Try a smaller model or restart Ollama.");
    }
    throw error;
  }
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`);
  if (!response.body) throw new Error("Ollama returned an empty chat stream.");

  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let completed = false;
  const readLine = (line) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (typeof chunk.error === "string") throw new Error(chunk.error);
    const content = chunk.message?.content;
    if (typeof content === "string" && content.length > 0) {
      answer += content;
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send("ultron:chat-chunk", {
          requestId: payload.requestId,
          content,
        });
      }
    }
    if (chunk.done === true) completed = true;
  };
  try {
    for await (const data of response.body) {
      buffer += decoder.decode(data, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) readLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) readLine(buffer);
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error("Ollama took longer than 2 minutes. Try a smaller model or restart Ollama.");
    }
    throw error;
  }
  if (!completed) throw new Error("Ollama ended the response before it was complete.");
  return answer;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: "#080b12",
    title: "Ultron",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });

  const devUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
    voicePermissionActive = false;
    void stopVoiceRecognizer();
  });
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return permission === "media" &&
      details.mediaType === "audio" &&
      canUseMicrophone(contents);
  });

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const isAudioOnlyRequest =
      permission === "media" &&
      Array.isArray(details.mediaTypes) &&
      details.mediaTypes.length === 1 &&
      details.mediaTypes[0] === "audio";
    callback(isAudioOnlyRequest && canUseMicrophone(contents));
  });

  ipcMain.handle("ultron:status", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    try {
      await ollamaRequest("/api/version", { method: "GET" });
      return { connected: true };
    } catch (error) {
      return { connected: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle("ultron:models", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return getModels();
  });
  ipcMain.handle("ultron:vision-models", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return getVisionModels();
  });
  ipcMain.handle("ultron:chat", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return sendChat(payload);
  });
  ipcMain.handle("ultron:voice-start", (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    voicePermissionActive = true;
  });
  ipcMain.handle("ultron:voice-stop", (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    voicePermissionActive = false;
    return stopVoiceRecognizer();
  });
  ipcMain.handle("ultron:voice-prepare", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    const language = isPlainObject(payload) && typeof payload.language === "string" ? payload.language : "en-US";
    await startVoiceRecognizer(getVoicePaths(language));
    return { ready: true };
  });
  ipcMain.handle("ultron:voice-status", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return getVoiceStatus();
  });
  ipcMain.handle("ultron:voice-install-model", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return installVoiceModel(payload);
  });
  ipcMain.handle("ultron:voice-transcribe", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return transcribeVoiceAudio(payload);
  });
  ipcMain.handle("ultron:web-search", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return searchWeb(payload);
  });
  ipcMain.handle("ultron:open-external", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return openExternalUrl(payload);
  });
  ipcMain.handle("ultron:pc-status", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return getSystemStatus();
  });
  ipcMain.handle("ultron:pc-open-builtin", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return openBuiltInApp(payload);
  });
  ipcMain.handle("ultron:pc-capture-screen", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return capturePrimaryScreen();
  });
  ipcMain.handle("ultron:pc-open-file", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return openSelectedFile();
  });
  ipcMain.handle("ultron:pc-list-programs", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return (await readAllowedPrograms()).map(({ id, name }) => ({ id, name }));
  });
  ipcMain.handle("ultron:pc-add-program", async (event) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return addAllowedProgram();
  });
  ipcMain.handle("ultron:pc-launch-program", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return launchAllowedProgram(payload);
  });
  ipcMain.handle("ultron:pc-remove-program", async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender.");
    return removeAllowedProgram(payload);
  });

  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

process.on("uncaughtException", (error) => {
  console.error("Ultron main process error:", error);
});
