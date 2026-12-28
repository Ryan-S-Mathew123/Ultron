import { useEffect, useRef, useState, type FormEvent } from "react";

type VisionImage = { name: string; data: string; preview: string };
type Program = { id: string; name: string };
type PcStatus = {
  platform: string;
  processorCount: number;
  memoryTotal: number;
  memoryFree: number;
  uptimeSeconds: number;
};
type SavedMessage = {
  role: "user" | "assistant";
  content: string;
  imageName?: string;
  time: number;
};

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "The action failed.";
}

function formatBytes(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function MemoryPage({ messages, onClear }: { messages: SavedMessage[]; onClear: () => void }) {
  return (
    <section className="feature-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span className="eyebrow-line" /> ON THIS DEVICE ONLY</div><h1>Local <span>Memory.</span></h1>
          <p>Conversation history is saved in this app's local storage and is never sent as a separate memory sync.</p></div>
        <button className="secondary-button" onClick={onClear} disabled={messages.length === 0}>Clear conversation</button>
      </div>
      <div className="memory-list">
        {messages.length === 0 ? <div className="page-empty">No saved conversation yet. Start chatting in Command Center.</div> :
          messages.map((message, index) => (
            <article className="memory-item" key={`${message.time}-${index}`}>
              <span className={`memory-role ${message.role}`}>{message.role === "user" ? "YOU" : "ULTRON"}</span>
              <div><p>{message.content}</p>{message.imageName && <small>Image: {message.imageName}</small>}</div>
              <time>{new Date(message.time).toLocaleString()}</time>
            </article>
          ))}
      </div>
    </section>
  );
}

export function VisionPage({
  model,
  models,
  onModelChange,
  connected,
  capturedScreen,
  onScreenConsumed,
}: {
  model: string;
  models: Array<{ name: string; supportsVision: boolean }>;
  onModelChange: (model: string) => void;
  connected: boolean;
  capturedScreen: string;
  onScreenConsumed: () => void;
}) {
  const [image, setImage] = useState<VisionImage | null>(null);
  const [question, setQuestion] = useState("Describe this image.");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const selectedModel = models.find((item) => item.name === model);

  useEffect(() => {
    if (!capturedScreen) return;
    setImage({
      name: "Captured screen",
      data: capturedScreen.split(",")[1] ?? "",
      preview: capturedScreen,
    });
    setAnswer("");
    setError("");
    onScreenConsumed();
  }, [capturedScreen, onScreenConsumed]);

  function chooseImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Choose an image file.");
      return;
    }
    if (file.size > 7 * 1024 * 1024) {
      setError("Images must be smaller than 7 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const preview = typeof reader.result === "string" ? reader.result : "";
      const data = preview.split(",")[1];
      if (!data) {
        setError("That image could not be read.");
        return;
      }
      setImage({ name: file.name, data, preview });
      setAnswer("");
      setError("");
    };
    reader.onerror = () => setError("That image could not be read.");
    reader.readAsDataURL(file);
  }

  async function analyzeImage() {
    if (!image || !question.trim() || !connected || !model || busy) return;
    setBusy(true);
    setAnswer("");
    setError("");
    try {
      const response = await window.ultron.chat({
        requestId: crypto.randomUUID(),
        model,
        prompt: question.trim(),
        image: image.data,
        history: [],
      });
      setAnswer(response);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="feature-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span className="eyebrow-line" /> LOCAL IMAGE UNDERSTANDING</div><h1>Ultron <span>Vision.</span></h1>
          <p>Choose an image or capture your screen. Ultron sends it only to your local Ollama model when you press Analyze.</p></div>
        <select className="vision-model-select" value={model} onChange={(event) => onModelChange(event.target.value)} aria-label="Choose a vision model" disabled={!models.length}>
          {models.map((item) => <option key={item.name} value={item.name}>{item.name}{item.supportsVision ? " · VISION" : " · TEXT ONLY"}</option>)}
        </select>
      </div>
      <div className="vision-layout">
        <div className="feature-card vision-card">
          {image ? <img className="vision-preview" src={image.preview} alt={image.name} /> :
            <button className="vision-dropzone" onClick={() => fileInput.current?.click()}><span>◎</span><strong>Choose an image</strong><small>PNG, JPG, WEBP · max 7 MB</small></button>}
          <input ref={fileInput} hidden type="file" accept="image/*" onChange={(event) => { chooseImage(event.target.files?.[0]); event.currentTarget.value = ""; }} />
          {image && <div className="image-actions"><span>{image.name}</span><button className="secondary-button" onClick={() => { setImage(null); setAnswer(""); }}>Remove</button></div>}
          <label className="field-label" htmlFor="vision-question">WHAT WOULD YOU LIKE TO KNOW?</label>
          <textarea id="vision-question" className="page-textarea" value={question} onChange={(event) => setQuestion(event.target.value)} rows={3} />
          <button className="primary-button" disabled={!image || !connected || !selectedModel?.supportsVision || busy} onClick={() => void analyzeImage()}>
            {busy ? "Analyzing locally…" : !connected ? "Connect Ollama to analyze" : !selectedModel?.supportsVision ? "Choose a vision-capable model" : "Analyze with local model"}
          </button>
          {connected && selectedModel && !selectedModel.supportsVision && <div className="page-notice">The selected model cannot analyze images. Choose a model marked VISION above.</div>}
          {error && <div className="page-error">{error}</div>}
        </div>
        <div className="feature-card vision-answer">
          <div className="rail-card-title"><span className="rail-symbol">✳</span> ANALYSIS <span className="soon">LOCAL MODEL</span></div>
          {answer ? <p className="answer-text">{answer}</p> : <div className="page-empty">Select an image and ask a question to see the local model's response.</div>}
        </div>
      </div>
    </section>
  );
}

export function WebPage() {
  const [query, setQuery] = useState("");
  const [website, setWebsite] = useState("");
  const [results, setResults] = useState<Array<{ title: string; url: string; snippet: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setResults([]);
    try {
      const found = await window.ultron.searchWeb({ query: query.trim() });
      setResults(found);
      if (found.length === 0) setNotice("No results were returned. DuckDuckGo may be blocking this request.");
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }

  async function openWebsite(event: FormEvent) {
    event.preventDefault();
    const entered = website.trim();
    if (!entered) return;
    const address = /^[a-z][a-z0-9+.-]*:/i.test(entered) ? entered : `https://${entered}`;
    setError("");
    setNotice("");
    try {
      const response = await window.ultron.openExternal({ url: address });
      setNotice(response.opened ? "Opened in your default browser." : "Opening cancelled.");
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  async function openResult(url: string) {
    setError("");
    try {
      const response = await window.ultron.openExternal({ url });
      if (response.opened) setNotice("Opened in your default browser.");
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  return (
    <section className="feature-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span className="eyebrow-line" /> INTERNET SEARCH</div><h1>Web <span>Intelligence.</span></h1>
          <p>Searches go to DuckDuckGo. Results are shown as text; opening a result always requires a native confirmation.</p></div>
      </div>
      <div className="web-grid">
        <div className="feature-card web-search-card">
          <div className="rail-card-title"><span className="rail-symbol">⌁</span> SEARCH THE WEB</div>
          <form className="page-form" onSubmit={(event) => void search(event)}>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="What would you like to find?" maxLength={250} />
            <button className="primary-button" disabled={!query.trim() || busy}>{busy ? "Searching…" : "Search"}</button>
          </form>
          <div className="search-disclosure">Your search terms are sent to DuckDuckGo. Ultron does not automatically search or open sites.</div>
          <form className="page-form website-form" onSubmit={(event) => void openWebsite(event)}>
            <input value={website} onChange={(event) => setWebsite(event.target.value)} placeholder="https://website.example" maxLength={2048} />
            <button className="secondary-button" disabled={!website.trim()}>Open website…</button>
          </form>
          {error && <div className="page-error">{error}</div>}
          {notice && <div className="page-notice">{notice}</div>}
        </div>
        <div className="web-results">
          {results.length === 0 ? <div className="page-empty">Search results will appear here. Click a result to review a native confirmation before opening it.</div> :
            results.map((result) => (
              <article className="result-card" key={result.url}>
                <strong>{result.title}</strong>
                <span>{result.url}</span>
                <p>{result.snippet || "No preview available."}</p>
                <button className="text-button" onClick={() => void openResult(result.url)}>Open in browser…</button>
              </article>
            ))}
        </div>
      </div>
    </section>
  );
}

export function CapabilitiesPage({
  onVoiceReady,
  onScreenCaptured,
}: {
  onVoiceReady: (languages: string[]) => void;
  onScreenCaptured: (image: string) => void;
}) {
  const [voiceStatus, setVoiceStatus] = useState({
    runtimeReady: false,
    modelReady: false,
    languages: [] as Array<{ language: string; label: string; installed: boolean }>,
  });
  const [voiceLanguage, setVoiceLanguage] = useState("en-US");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [pcStatus, setPcStatus] = useState<PcStatus | null>(null);
  const [programs, setPrograms] = useState<Program[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    try {
      const [status, allowed] = await Promise.all([window.ultron.getPcStatus(), window.ultron.getAllowedPrograms()]);
      setPcStatus(status);
      setPrograms(allowed);
      const speech = await window.ultron.getVoiceStatus();
      setVoiceStatus(speech);
      const installed = speech.languages.filter((item) => item.installed).map((item) => item.language);
      if (speech.runtimeReady && installed.length > 0) onVoiceReady(installed);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function runAction(action: () => Promise<unknown>, success: string) {
    setError("");
    setMessage("");
    try {
      const result = await action();
      const cancelled = result === null || Boolean(
        result &&
        typeof result === "object" &&
        "cancelled" in result &&
        result.cancelled === true,
      );
      setMessage(cancelled ? "Action cancelled." : success);
      await refresh();
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  async function installVoice() {
    setVoiceBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await window.ultron.installVoiceModel({ language: voiceLanguage });
      await refresh();
      const label = voiceStatus.languages.find((item) => item.language === voiceLanguage)?.label ?? "Selected";
      setMessage(result.installed ? `Offline ${label} voice model is ready.` : "Voice model download cancelled.");
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setVoiceBusy(false);
    }
  }

  async function captureScreen() {
    setError("");
    setMessage("");
    try {
      const image = await window.ultron.captureScreen();
      if (image) onScreenCaptured(image);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  return (
    <section className="feature-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span className="eyebrow-line" /> EXPLICIT ACTIONS ONLY</div><h1>Capabilities <span>& Safety.</span></h1>
          <p>Every action is a fixed app feature. No terminal, arbitrary commands, background downloads, or unconfirmed sensitive actions.</p></div>
      </div>
      <div className="capability-grid">
        <article className="feature-card capability-section">
          <div className="rail-card-title"><span className="rail-symbol">〰</span> OFFLINE VOICE INPUT</div>
          <p className="capability-description">
            {voiceStatus.runtimeReady
              ? "Vosk models run locally. Voice turns use the same conversation as typed chat; audio is not uploaded."
              : "Install the local Vosk runtime with the documented setup command, then return here."}
          </p>
          <label className="voice-setting voice-choice">OFFLINE RECOGNITION LANGUAGE
            <select value={voiceLanguage} onChange={(event) => setVoiceLanguage(event.target.value)} disabled={!voiceStatus.runtimeReady}>
              {voiceStatus.languages.map((item) => <option key={item.language} value={item.language}>{item.label}{item.installed ? " · READY" : " · DOWNLOAD"}</option>)}
            </select>
          </label>
          {voiceStatus.runtimeReady && !voiceStatus.languages.find((item) => item.language === voiceLanguage)?.installed && (
            <button className="primary-button" onClick={() => void installVoice()} disabled={voiceBusy}>
              {voiceBusy ? "Installing model…" : `Install ${voiceStatus.languages.find((item) => item.language === voiceLanguage)?.label ?? "language"} model`}
            </button>
          )}
          {voiceStatus.languages.some((item) => item.installed) && <span className="ready-pill">OFFLINE VOICE READY</span>}
        </article>

        <article className="feature-card capability-section">
          <div className="rail-card-title"><span className="rail-symbol">⌘</span> BUILT-IN APPS</div>
          <p className="capability-description">Ultron can launch only these fixed Windows apps. Each launch has a native confirmation.</p>
          <div className="action-row">
            <button className="secondary-button" onClick={() => void runAction(() => window.ultron.openBuiltinApp({ appId: "calculator" }), "Calculator opened.")}>Open Calculator…</button>
            <button className="secondary-button" onClick={() => void runAction(() => window.ultron.openBuiltinApp({ appId: "notepad" }), "Notepad opened.")}>Open Notepad…</button>
          </div>
        </article>

        <article className="feature-card capability-section">
          <div className="rail-card-title"><span className="rail-symbol">◉</span> SCREEN & FILES</div>
          <p className="capability-description">Screen capture requires confirmation and is only sent to Ollama if you choose Analyze. File opening is limited to selected documents and media, with confirmation.</p>
          <div className="action-row">
            <button className="secondary-button" onClick={() => void captureScreen()}>Capture screen…</button>
            <button className="secondary-button" onClick={() => void runAction(() => window.ultron.openSelectedFile(), "Selected file opened.")}>Choose file to open…</button>
          </div>
        </article>

        <article className="feature-card capability-section">
          <div className="rail-card-title"><span className="rail-symbol">▣</span> ALLOWED APPS & GAMES</div>
          <p className="capability-description">Choose a Windows executable to add it to your personal allowlist. Ultron asks before every launch and passes no command-line arguments.</p>
          <button className="secondary-button" onClick={() => void runAction(() => window.ultron.addAllowedProgram(), "Allowlist updated.")}>Add app or game…</button>
          {programs.length > 0 ? <div className="program-list">{programs.map((program) => (
            <div className="program-row" key={program.id}><span>{program.name}</span><div><button className="text-button" onClick={() => void runAction(() => window.ultron.launchAllowedProgram({ id: program.id }), `${program.name} launched.`)}>Launch…</button><button className="text-button remove-program" onClick={() => void runAction(() => window.ultron.removeAllowedProgram({ id: program.id }), `${program.name} removed from the allowlist.`)}>Remove…</button></div></div>
          ))}</div> : <div className="page-empty compact">No custom apps or games allowed yet.</div>}
        </article>
      </div>
      {pcStatus && <div className="system-summary"><span>{pcStatus.platform}</span><span>{pcStatus.processorCount} processors</span><span>{formatBytes(pcStatus.memoryFree)} free of {formatBytes(pcStatus.memoryTotal)}</span></div>}
      {error && <div className="page-error">{error}</div>}
      {message && <div className="page-notice">{message}</div>}
    </section>
  );
}
