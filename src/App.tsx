import { useCallback, useEffect, useRef, useState } from "react";
import { CapabilitiesPage, MemoryPage, VisionPage, WebPage } from "./pages";

type Message = {
  role: "user" | "assistant";
  content: string;
  imageName?: string;
  time: number;
};

type PageId = "command" | "memory" | "vision" | "web" | "capabilities";
type VoiceSession = {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  silence: GainNode;
  wakeWord: boolean;
  language: string;
  preRoll: Int16Array[];
  chunks: Int16Array[];
  samples: number;
  silenceMs: number;
  hasSpeech: boolean;
  processingPromise: Promise<void> | null;
  pendingSegments: Int16Array[][];
};
type VoicePreferences = {
  voiceURI: string;
  language: string;
  rate: number;
  pitch: number;
  volume: number;
  autoSpeak: boolean;
};

const VOICE_PREFERENCES_KEY = "ultron.voice-preferences.v1";
const VOICE_LANGUAGES = [
  { language: "en-US", label: "English (US)" },
  { language: "es", label: "Spanish" },
  { language: "fr", label: "French" },
  { language: "de", label: "German" },
];
const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  voiceURI: "",
  language: "en-US",
  rate: 0.92,
  pitch: 0.82,
  volume: 1,
  autoSpeak: false,
};

const MEMORY_KEY = "ultron.conversation.v1";
const MAX_MESSAGES = 80;

function loadVoicePreferences(): VoicePreferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VOICE_PREFERENCES_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return DEFAULT_VOICE_PREFERENCES;
    const value = saved as Partial<VoicePreferences>;
    return {
      voiceURI: typeof value.voiceURI === "string" ? value.voiceURI : "",
      language: VOICE_LANGUAGES.some((item) => item.language === value.language)
        ? value.language ?? DEFAULT_VOICE_PREFERENCES.language
        : DEFAULT_VOICE_PREFERENCES.language,
      rate: typeof value.rate === "number" ? Math.min(1.4, Math.max(0.65, value.rate)) : DEFAULT_VOICE_PREFERENCES.rate,
      pitch: typeof value.pitch === "number" ? Math.min(1.4, Math.max(0.55, value.pitch)) : DEFAULT_VOICE_PREFERENCES.pitch,
      volume: typeof value.volume === "number" ? Math.min(1, Math.max(0, value.volume)) : DEFAULT_VOICE_PREFERENCES.volume,
      autoSpeak: value.autoSpeak === true,
    };
  } catch {
    return DEFAULT_VOICE_PREFERENCES;
  }
}

function loadMessages(): Message[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is Message =>
        item &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string" &&
        typeof item.time === "number",
    ).slice(-MAX_MESSAGES);
  } catch {
    return [];
  }
}

function formatTime(time: number) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

export default function App() {
  const [messages, setMessages] = useState<Message[]>(loadMessages);
  const [streamingResponse, setStreamingResponse] = useState("");
  const [models, setModels] = useState<Array<{ name: string; size?: number; supportsVision: boolean }>>([]);
  const [model, setModel] = useState("");
  const [visionModel, setVisionModel] = useState("");
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState<{ name: string; data: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [voicePreferences, setVoicePreferences] = useState<VoicePreferences>(loadVoicePreferences);
  const [speechVoices, setSpeechVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [installedVoiceLanguages, setInstalledVoiceLanguages] = useState<string[]>([]);
  const [wakeWordMode, setWakeWordMode] = useState(false);
  const [wakeWordArmed, setWakeWordArmed] = useState(false);
  const [activePage, setActivePage] = useState<PageId>("command");
  const [capturedScreen, setCapturedScreen] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const voiceSessionRef = useRef<VoiceSession | null>(null);
  const activeChatRequestRef = useRef("");
  const voicePreferencesRef = useRef(voicePreferences);
  const speechVoicesRef = useRef(speechVoices);
  const sendVoiceMessageRef = useRef<(text: string) => void>(() => undefined);
  const assistantBusyRef = useRef(false);
  const voiceTurnActiveRef = useRef(false);
  const speechInFlightRef = useRef(0);
  const speechBufferRef = useRef("");
  const pendingVoiceTranscriptsRef = useRef<string[]>([]);
  const wakeWordArmedRef = useRef(false);
  const clearCapturedScreen = useCallback(() => setCapturedScreen(""), []);
  voicePreferencesRef.current = voicePreferences;
  speechVoicesRef.current = speechVoices;

  function finishSpeech() {
    speechInFlightRef.current = Math.max(0, speechInFlightRef.current - 1);
    if (speechInFlightRef.current === 0) {
      setSpeaking(false);
      voiceTurnActiveRef.current = false;
      pumpVoiceTranscriptQueue();
    }
  }

  function speakChunk(text: string) {
    const phrase = text.trim();
    if (!phrase || !("speechSynthesis" in window)) return;
    const preferences = voicePreferencesRef.current;
    const utterance = new SpeechSynthesisUtterance(phrase);
    utterance.rate = preferences.rate;
    utterance.pitch = preferences.pitch;
    utterance.volume = preferences.volume;
    const selectedVoice = speechVoicesRef.current.find((voice) => voice.voiceURI === preferences.voiceURI);
    utterance.voice = selectedVoice ?? null;
    utterance.lang = selectedVoice?.lang ?? preferences.language;
    utterance.onend = finishSpeech;
    utterance.onerror = finishSpeech;
    speechInFlightRef.current += 1;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }

  function appendSpeechText(text: string, flush = false) {
    speechBufferRef.current += text;
    while (speechBufferRef.current) {
      const buffer = speechBufferRef.current;
      const punctuation = buffer.search(/[.!?](?:["')\]]*)\s/);
      let splitAt = punctuation < 0 ? -1 : punctuation + 1;
      if (splitAt < 0 && buffer.length > 180) {
        splitAt = buffer.lastIndexOf(" ", 180);
        if (splitAt < 40) splitAt = 180;
      }
      if (splitAt < 0 && flush) splitAt = buffer.length;
      if (splitAt < 0) break;
      speakChunk(buffer.slice(0, splitAt));
      speechBufferRef.current = buffer.slice(splitAt).trimStart();
    }
  }

  function stopSpeaking() {
    window.speechSynthesis.cancel();
    speechBufferRef.current = "";
    speechInFlightRef.current = 0;
    voiceTurnActiveRef.current = false;
    setSpeaking(false);
  }

  useEffect(() => {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(messages.slice(-MAX_MESSAGES)));
  }, [messages]);

  useEffect(() => {
    localStorage.setItem(VOICE_PREFERENCES_KEY, JSON.stringify(voicePreferences));
  }, [voicePreferences]);

  useEffect(() => {
    messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, streamingResponse]);

  useEffect(() => window.ultron.onChatChunk(({ requestId, content }) => {
    if (activeChatRequestRef.current === requestId) {
      setStreamingResponse((current) => current + content);
      if (voicePreferencesRef.current.autoSpeak || voiceSessionRef.current) {
        appendSpeechText(content);
      }
    }
  }), []);

  useEffect(() => {
    const updateVoices = () => setSpeechVoices(window.speechSynthesis.getVoices());
    updateVoices();
    window.speechSynthesis.addEventListener("voiceschanged", updateVoices);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", updateVoices);
  }, []);

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const status = await window.ultron.getStatus();
        if (!active) return;
        setConnected(status.connected);
        setConnectionError(status.connected ? "" : status.error ?? "Ollama is not available.");
        if (status.connected) {
          const availableModels = await window.ultron.getModels();
          if (active) {
            setModels(availableModels);
            setModel((current) =>
              availableModels.some((item) => item.name === current)
                ? current
                : [...availableModels].sort((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity))[0]?.name ?? "",
            );
          }
        }
      } catch {
        if (active) {
          setConnected(false);
          setConnectionError("Could not reach the local Ollama service.");
        }
      }
    };
    void check();
    const interval = window.setInterval(check, 15000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (!connected || activePage !== "vision") return;
    let active = true;
    void window.ultron.getVisionModels()
      .then((availableModels) => {
        if (active) {
          setModels(availableModels);
          setVisionModel((current) =>
            availableModels.some((item) => item.name === current && item.supportsVision)
              ? current
              : availableModels.find((item) => item.supportsVision)?.name ?? availableModels[0]?.name ?? "",
          );
        }
      })
      .catch((error: unknown) => {
        if (active) setNotice(error instanceof Error ? error.message : "Could not check vision model capabilities.");
      });
    return () => {
      active = false;
    };
  }, [activePage, connected]);

  useEffect(() => {
    void window.ultron.getVoiceStatus()
      .then((status) => {
        const installed = status.languages.filter((item) => item.installed).map((item) => item.language);
        setInstalledVoiceLanguages(installed);
        setVoiceReady(status.runtimeReady && installed.length > 0);
      })
      .catch(() => setVoiceReady(false));
  }, []);

  useEffect(() => {
    return () => {
      window.speechSynthesis.cancel();
      speechInFlightRef.current = 0;
      const session = voiceSessionRef.current;
      if (session) {
        session.stream.getTracks().forEach((track) => track.stop());
        void session.context.close();
        voiceSessionRef.current = null;
      }
      void window.ultron.endVoiceInput();
    };
  }, []);

  function pumpVoiceTranscriptQueue() {
    if (
      assistantBusyRef.current ||
      voiceTurnActiveRef.current ||
      speechInFlightRef.current > 0
    ) return;
    const text = pendingVoiceTranscriptsRef.current.shift();
    if (!text) return;
    voiceTurnActiveRef.current = true;
    sendVoiceMessageRef.current(text);
  }

  async function sendMessage(textOverride?: string, fromVoice = false) {
    const text = (textOverride ?? prompt).trim();
    if ((!text && !image) || assistantBusyRef.current) return;
    if (!connected || !model) {
      if (fromVoice) {
        setPrompt(text);
        setNotice("Voice was transcribed locally. Start Ollama to send it to the assistant.");
        voiceTurnActiveRef.current = false;
      }
      return;
    }
    if (!fromVoice && speechInFlightRef.current > 0) stopSpeaking();
    assistantBusyRef.current = true;
    if (fromVoice) voiceTurnActiveRef.current = true;

    const userMessage: Message = {
      role: "user",
      content: text || "Describe this image.",
      imageName: image?.name,
      time: Date.now(),
    };
    const history = messages.slice(-12).map(({ role, content }) => ({ role, content }));
    setMessages((current) => [...current, userMessage].slice(-MAX_MESSAGES));
    if (!fromVoice) setPrompt("");
    const attachedImage = image;
    setImage(null);
    setBusy(true);
    setStreamingResponse("");
    const requestId = crypto.randomUUID();
    activeChatRequestRef.current = requestId;

    try {
      const answer = await window.ultron.chat({
        requestId,
        model,
        prompt: userMessage.content,
        image: attachedImage?.data,
        history,
      });
      const assistantMessage: Message = { role: "assistant", content: answer, time: Date.now() };
      setMessages((current) => [...current, assistantMessage].slice(-MAX_MESSAGES));
      if (voicePreferencesRef.current.autoSpeak || voiceSessionRef.current) appendSpeechText("", true);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "The local model request failed.";
      const errorMessage: Message = {
        role: "assistant",
        content: `I couldn't complete that request. ${detail}`,
        time: Date.now(),
      };
      setMessages((current) => [...current, errorMessage].slice(-MAX_MESSAGES));
      speechBufferRef.current = "";
    } finally {
      activeChatRequestRef.current = "";
      setStreamingResponse("");
      assistantBusyRef.current = false;
      setBusy(false);
      if (speechInFlightRef.current === 0) {
        voiceTurnActiveRef.current = false;
        pumpVoiceTranscriptQueue();
      }
      inputRef.current?.focus();
    }
  }

  sendVoiceMessageRef.current = (text) => { void sendMessage(text, true); };

  async function attachImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setNotice("Choose an image file.");
      return;
    }
    if (file.size > 7 * 1024 * 1024) {
      setNotice("Images must be smaller than 7 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const data = result.split(",")[1];
      if (!data) {
        setNotice("That image could not be read.");
        return;
      }
      setImage({ name: file.name, data });
      setNotice("");
    };
    reader.onerror = () => setNotice("That image could not be read.");
    reader.readAsDataURL(file);
  }

  function finalizeVoiceSegment(session: VoiceSession) {
    if (!session.hasSpeech) return;
    const samples = session.samples;
    if (samples >= 16000 * 0.25) session.pendingSegments.push(session.chunks);
    session.chunks = [];
    session.samples = 0;
    session.silenceMs = 0;
    session.hasSpeech = false;
    void drainVoiceSegments(session);
  }

  function routeVoiceTranscript(session: VoiceSession, transcript: string) {
    let command = transcript.trim();
    if (!command) return;
    if (session.wakeWord && !wakeWordArmedRef.current) {
      const wakeMatch = /\bhey[\s,.-]+ultron\b/i.exec(command);
      if (!wakeMatch) return;
      command = command.slice(wakeMatch.index + wakeMatch[0].length).trim();
      wakeWordArmedRef.current = !command;
      setWakeWordArmed(!command);
      setNotice(command ? "Wake phrase recognized. Sending your request locally…" : "Wake phrase recognized. Go ahead and speak.");
      if (!command) return;
    } else if (session.wakeWord) {
      wakeWordArmedRef.current = false;
      setWakeWordArmed(false);
    }
    pendingVoiceTranscriptsRef.current.push(command);
    pumpVoiceTranscriptQueue();
  }

  async function drainVoiceSegments(session: VoiceSession) {
    if (session.processingPromise) return session.processingPromise;
    const processing = (async () => {
      while (session.pendingSegments.length > 0) {
        const chunks = session.pendingSegments.shift();
        if (!chunks) continue;
        const totalSamples = chunks.reduce((total, chunk) => total + chunk.length, 0);
        const pcm = new Int16Array(totalSamples);
        let offset = 0;
        for (const chunk of chunks) {
          pcm.set(chunk, offset);
          offset += chunk.length;
        }
        const bytes = new Uint8Array(pcm.buffer);
        let binary = "";
        for (let start = 0; start < bytes.length; start += 8192) {
          binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
        }
        try {
          const transcript = await window.ultron.transcribeVoice({ audioBase64: btoa(binary), language: session.language });
          if (transcript) {
            setNotice(`Heard: ${transcript}`);
            routeVoiceTranscript(session, transcript);
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : "Local transcription failed.";
          setNotice(`Voice transcription failed: ${detail}`);
        }
      }
    })();
    session.processingPromise = processing;
    try {
      await processing;
    } finally {
      if (session.processingPromise === processing) session.processingPromise = null;
    }
  }

  async function startVoiceInput(wakeWord = false) {
    if (voiceSessionRef.current || voiceBusy) return;
    if (!voiceReady) {
      setActivePage("capabilities");
      setNotice("Set up offline voice on the Capabilities page first.");
      return;
    }
    if (!installedVoiceLanguages.includes(voicePreferences.language)) {
      setActivePage("capabilities");
      setNotice(`Install the ${VOICE_LANGUAGES.find((item) => item.language === voicePreferences.language)?.label ?? "selected"} offline model first.`);
      return;
    }

    setVoiceBusy(true);
    setWakeWordMode(wakeWord);
    wakeWordArmedRef.current = false;
    setWakeWordArmed(false);
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    try {
      await window.ultron.beginVoiceInput();
      await window.ultron.prepareVoiceRecognizer({ language: voicePreferences.language });
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      const audioContext = new AudioContext({ sampleRate: 16000 });
      context = audioContext;
      await audioContext.resume();
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      const silence = context.createGain();
      const session: VoiceSession = {
        stream,
        context: audioContext,
        source,
        processor,
        silence,
        wakeWord,
        language: voicePreferences.language,
        preRoll: [],
        chunks: [],
        samples: 0,
        silenceMs: 0,
        hasSpeech: false,
        processingPromise: null,
        pendingSegments: [],
      };
      silence.gain.value = 0;
      processor.onaudioprocess = (event) => {
        if (voiceSessionRef.current !== session) return;
        if (assistantBusyRef.current || voiceTurnActiveRef.current || speechInFlightRef.current > 0) {
          session.preRoll = [];
          session.chunks = [];
          session.samples = 0;
          session.silenceMs = 0;
          session.hasSpeech = false;
          return;
        }
        const input = event.inputBuffer.getChannelData(0);
        const outputLength = Math.floor(input.length * 16000 / audioContext.sampleRate);
        const output = new Int16Array(outputLength);
        let energy = 0;
        for (let index = 0; index < outputLength; index += 1) {
          const samplePosition = index * audioContext.sampleRate / 16000;
          const before = Math.floor(samplePosition);
          const fraction = samplePosition - before;
          const sample = input[before] * (1 - fraction) + (input[before + 1] ?? input[before]) * fraction;
          const bounded = Math.max(-1, Math.min(1, sample));
          energy += bounded * bounded;
          output[index] = bounded < 0 ? Math.round(bounded * 32768) : Math.round(bounded * 32767);
        }
        const rms = Math.sqrt(energy / Math.max(1, outputLength));
        const frameDurationMs = outputLength / 16;
        if (rms >= 0.012) {
          if (!session.hasSpeech) {
            session.hasSpeech = true;
            session.chunks = session.preRoll;
            session.samples = session.chunks.reduce((total, chunk) => total + chunk.length, 0);
            session.preRoll = [];
          }
          session.chunks.push(output);
          session.samples += output.length;
          session.silenceMs = 0;
        } else if (session.hasSpeech) {
          session.chunks.push(output);
          session.samples += output.length;
          session.silenceMs += frameDurationMs;
          if (session.silenceMs >= 800 || session.samples >= 16000 * 15) {
            finalizeVoiceSegment(session);
          }
        } else {
          session.preRoll.push(output);
          if (session.preRoll.length > 4) session.preRoll.shift();
        }
      };
      source.connect(processor);
      processor.connect(silence);
      silence.connect(audioContext.destination);
      voiceSessionRef.current = session;
      stream.getAudioTracks().forEach((track) => {
        track.addEventListener("ended", () => {
          if (voiceSessionRef.current === session) void stopVoiceInput();
        }, { once: true });
      });
      setListening(true);
      setNotice(wakeWord
        ? "Wake-word listening is on-device. Say “Hey Ultron” to start a turn."
        : "Listening locally. Speak naturally; a pause sends your turn to Ultron.");
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      let cleanupDetail = "";
      try {
        if (context && context.state !== "closed") await context.close();
      } catch (cleanupError) {
        cleanupDetail = cleanupError instanceof Error ? ` Audio cleanup failed: ${cleanupError.message}` : " Audio cleanup failed.";
      }
      const detail = error instanceof Error ? error.message : "Microphone could not be opened.";
      try {
        await window.ultron.endVoiceInput();
      } catch (cleanupError) {
        cleanupDetail = cleanupError instanceof Error ? ` Voice cleanup failed: ${cleanupError.message}` : " Voice cleanup failed.";
      }
      setListening(false);
      setWakeWordMode(false);
      setNotice(`Microphone unavailable: ${detail}. Check Windows Settings → Privacy & security → Microphone, including desktop-app access.${cleanupDetail}`);
    } finally {
      setVoiceBusy(false);
    }
  }

  async function stopVoiceInput() {
    const session = voiceSessionRef.current;
    if (!session) return;
    setVoiceBusy(true);
    stopSpeaking();
    voiceSessionRef.current = null;
    try {
      if (session.hasSpeech) finalizeVoiceSegment(session);
      session.processor.onaudioprocess = null;
      session.source.disconnect();
      session.processor.disconnect();
      session.silence.disconnect();
      session.stream.getTracks().forEach((track) => track.stop());
      if (session.context.state !== "closed") await session.context.close();
      setListening(false);
      await drainVoiceSegments(session);
      setNotice("Voice mode stopped. The microphone is off.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Voice mode could not stop cleanly.";
      setNotice(`Voice shutdown failed: ${detail}`);
    } finally {
      session.stream.getTracks().forEach((track) => track.stop());
      try {
        if (session.context.state !== "closed") await session.context.close();
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Audio context could not close.";
        setNotice(`Voice audio cleanup failed: ${detail}`);
      }
      setListening(false);
      try {
        await window.ultron.endVoiceInput();
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Voice worker could not stop.";
        setNotice(`Voice shutdown failed: ${detail}`);
      }
      setWakeWordMode(false);
      setWakeWordArmed(false);
      wakeWordArmedRef.current = false;
      setVoiceBusy(false);
    }
  }

  function toggleVoiceInput() {
    if (voiceBusy) return;
    if (voiceSessionRef.current) void stopVoiceInput();
    else void startVoiceInput();
  }

  function toggleWakeWord() {
    if (voiceBusy) return;
    if (wakeWordMode) void stopVoiceInput();
    else void startVoiceInput(true);
  }

  function clearMemory() {
    if (!window.confirm("Delete the locally saved conversation? This cannot be undone.")) return;
    setMessages([]);
    localStorage.removeItem(MEMORY_KEY);
  }

  const assistantCount = messages.filter((message) => message.role === "assistant").length;
  const localSpeechVoices = speechVoices.filter((voice) => voice.localService);
  const voicePhase = speaking ? "SPEAKING" : busy ? "THINKING" : listening
    ? wakeWordMode && !wakeWordArmed ? "SAY “HEY JARVIS”" : "LISTENING"
    : "IDLE";

  function previewVoice() {
    stopSpeaking();
    speakChunk("Voice systems online. I am ready to assist.");
  }

  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><span /></div>
          <div><strong>ULTRON</strong><small>PERSONAL INTELLIGENCE</small></div>
        </div>

        <div className="side-label">WORKSPACE</div>
        <button className={`nav-item ${activePage === "command" ? "active" : ""}`} onClick={() => setActivePage("command")}><span className="nav-icon">⌘</span> Command center</button>
        <button className={`nav-item ${activePage === "memory" ? "active" : ""}`} onClick={() => setActivePage("memory")}>
          <span className="nav-icon">◈</span> Memory <span className="nav-count">{messages.length}</span>
        </button>
        <button className={`nav-item ${activePage === "vision" ? "active" : ""}`} onClick={() => setActivePage("vision")}>
          <span className="nav-icon">◎</span> Vision
        </button>
        <button className={`nav-item ${activePage === "web" ? "active" : ""}`} onClick={() => setActivePage("web")}>
          <span className="nav-icon">⌁</span> Internet
        </button>
        <button className={`nav-item ${activePage === "capabilities" ? "active" : ""}`} onClick={() => setActivePage("capabilities")}>
          <span className="nav-icon">⬡</span> Capabilities
        </button>

        <div className="sidebar-spacer" />
        <div className="security-card">
          <div className="security-heading"><span className="shield">⬡</span> SAFETY CORE <span className="live-dot" /></div>
          <p>Terminal execution is not available. Sensitive actions require your approval.</p>
          <div className="security-rule"><span>COMMAND ACCESS</span><b>BLOCKED</b></div>
          <div className="security-rule"><span>DATA ROUTING</span><b>LOCAL + CONSENT</b></div>
        </div>
        <div className="profile">
          <div className="avatar">R</div>
          <div><strong>Operator</strong><small>LOCAL SESSION</small></div>
          <span className="profile-dots">•••</span>
        </div>
      </aside>

      <section className="main-panel">
        <header className="topbar">
          <div className="breadcrumb"><span>ULTRON</span><i>/</i> {activePage.replace("-", " ").toUpperCase()}</div>
          <div className="topbar-right">
            <div className={`connection ${connected ? "connected" : ""}`}>
              <span className="status-dot" /> {connected ? "LOCAL BRAIN ONLINE" : "LOCAL BRAIN OFFLINE"}
            </div>
            <span className="top-divider" />
            <span className="clock">{new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }).toUpperCase()}</span>
            <div className="top-avatar">R</div>
          </div>
        </header>

        <div className="content">
          {activePage === "command" ? (
            <>
          <section className="welcome">
            <div className="eyebrow"><span className="eyebrow-line" /> YOUR PERSONAL AI, ON YOUR TERMS</div>
            <h1>Good to see you, <span>Operator.</span></h1>
            <p>Your intelligence, running locally. What can I help you with?</p>
          </section>

          <section className="status-grid">
            <article className="status-card brain-card">
              <div className="card-icon brain-icon">✳</div>
              <div className="card-copy"><small>LOCAL BRAIN</small><strong>{connected ? "Connected" : "Waiting for Ollama"}</strong><span>{model || (connected ? "No models installed" : "127.0.0.1:11434")}</span></div>
              <span className={`card-indicator ${connected ? "on" : ""}`} />
            </article>
            <article className="status-card">
              <div className="card-icon voice-icon">〰</div>
              <div className="card-copy"><small>LOCAL VOICE</small><strong>{voiceReady ? voicePhase : "Setup required"}</strong><span>{voicePreferences.autoSpeak ? "Spoken replies enabled" : "Microphone and speech stay local"}</span></div>
              <button className={`mini-toggle ${voicePreferences.autoSpeak ? "enabled" : ""}`} aria-label="Toggle spoken replies" aria-pressed={voicePreferences.autoSpeak} onClick={() => setVoicePreferences((current) => ({ ...current, autoSpeak: !current.autoSpeak }))}><i /></button>
            </article>
            <article className="status-card">
              <div className="card-icon memory-icon">◈</div>
              <div className="card-copy"><small>LOCAL MEMORY</small><strong>{assistantCount} responses saved</strong><span>Stored on this device only</span></div>
              <span className="lock-icon">⌑</span>
            </article>
          </section>

          <section className={`voice-console ${listening ? "voice-active" : ""} ${speaking ? "voice-speaking" : ""}`}>
            <div className={`voice-visualizer phase-${speaking ? "speaking" : listening ? "listening" : busy ? "thinking" : "idle"}`} aria-label={`Voice assistant state: ${voicePhase.toLowerCase()}`}>
              <span className="voice-orb-core" />
              <i className="voice-orbit voice-orbit-one" />
              <i className="voice-orbit voice-orbit-two" />
              <div className="voice-wave">{Array.from({ length: 11 }, (_, index) => <i key={index} />)}</div>
            </div>
            <div className="voice-console-copy">
              <small>VOICE LINK · {voiceReady ? "ON-DEVICE" : "SETUP REQUIRED"}</small>
              <strong>{voicePhase}</strong>
              <span>{wakeWordMode ? "Local wake phrase: Hey Ultron" : listening ? "Pause to send your words to the same Ultron chat" : "Continuous voice conversation, processed locally"}</span>
            </div>
            <button className="primary-button voice-toggle" disabled={voiceBusy} onClick={toggleVoiceInput}>
              {voiceBusy ? "Starting…" : listening ? "Stop voice" : "Start voice"}
            </button>
            {speaking && !listening && <button className="secondary-button voice-interrupt" onClick={stopSpeaking}>Interrupt speech</button>}
            <label className="wake-word-toggle">
              <input type="checkbox" checked={wakeWordMode} disabled={voiceBusy || (listening && !wakeWordMode)} onChange={toggleWakeWord} />
              <span><strong>HEY JARVIS</strong><small>{wakeWordMode ? wakeWordArmed ? "Speak command" : "Wake phrase active" : "Wake phrase off"}</small></span>
            </label>
            <details className="voice-settings">
              <summary>VOICE SETTINGS</summary>
              <div className="voice-settings-grid">
                <label className="voice-setting voice-choice">SPEECH LANGUAGE
                  <select value={voicePreferences.language} onChange={(event) => setVoicePreferences((current) => ({ ...current, language: event.target.value }))}>
                    {VOICE_LANGUAGES.map((item) => <option key={item.language} value={item.language}>{item.label}{installedVoiceLanguages.includes(item.language) ? "" : " · INSTALL IN CAPABILITIES"}</option>)}
                  </select>
                </label>
                <label className="voice-setting voice-choice">VOICE
                  <select value={voicePreferences.voiceURI} onChange={(event) => setVoicePreferences((current) => ({ ...current, voiceURI: event.target.value }))}>
                    <option value="">System default</option>
                    {localSpeechVoices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>)}
                  </select>
                </label>
                <label className="voice-setting">SPEED <span>{voicePreferences.rate.toFixed(2)}×</span>
                  <input type="range" min="0.65" max="1.4" step="0.05" value={voicePreferences.rate} onChange={(event) => setVoicePreferences((current) => ({ ...current, rate: Number(event.target.value) }))} />
                </label>
                <label className="voice-setting">PITCH <span>{voicePreferences.pitch.toFixed(2)}</span>
                  <input type="range" min="0.55" max="1.4" step="0.05" value={voicePreferences.pitch} onChange={(event) => setVoicePreferences((current) => ({ ...current, pitch: Number(event.target.value) }))} />
                </label>
                <label className="voice-setting">VOLUME <span>{Math.round(voicePreferences.volume * 100)}%</span>
                  <input type="range" min="0" max="1" step="0.05" value={voicePreferences.volume} onChange={(event) => setVoicePreferences((current) => ({ ...current, volume: Number(event.target.value) }))} />
                </label>
                <button className="secondary-button voice-preview" onClick={previewVoice}>Preview voice</button>
                <span className="voice-settings-note">Uses installed system voices. Preferences are saved on this device.</span>
              </div>
            </details>
          </section>

          <section className="assistant-layout">
            <div className="conversation-panel">
              <div className="panel-heading">
                <div><div className="panel-title"><span className="sparkle">✳</span> ULTRON <span className="panel-subtitle">/ CONVERSATION</span></div><div className="panel-caption">A private channel between you and your local assistant.</div></div>
                <div className="panel-actions">
                  <select value={model} onChange={(event) => setModel(event.target.value)} aria-label="Choose local model" disabled={!models.length}>
                    {models.length ? models.map((item) => <option key={item.name} value={item.name}>{item.name}</option>) : <option value="">No model</option>}
                  </select>
                  <button className="clear-button" onClick={clearMemory} title="Clear local conversation">↺</button>
                </div>
              </div>

              <div className="messages" ref={messagesRef}>
                {messages.length === 0 ? (
                  <div className="empty-state">
                    <div className="orb"><span className="orb-core" /><i className="orbit orbit-one" /><i className="orbit orbit-two" /></div>
                    <strong>Your assistant is ready.</strong>
                    <p>Ask a question, attach an image for local vision, or use your microphone.<br />Messages stay in this app on your device.</p>
                    <div className="prompt-suggestions">
                      {["Help me plan my day", "Explain a topic simply", "Summarize an idea"].map((item) => <button key={item} onClick={() => { setPrompt(item); inputRef.current?.focus(); }}>{item}<span>↗</span></button>)}
                    </div>
                  </div>
                ) : messages.map((message, index) => (
                  <article className={`message ${message.role}`} key={`${message.time}-${index}`}>
                    <div className="message-avatar">{message.role === "assistant" ? "✳" : "R"}</div>
                    <div className="message-body">
                      <div className="message-meta"><strong>{message.role === "assistant" ? "ULTRON" : "YOU"}</strong><span>{formatTime(message.time)}</span></div>
                      {message.imageName && <div className="attachment-chip">▧ {message.imageName}</div>}
                      <p>{message.content}</p>
                    </div>
                  </article>
                ))}
                {busy && streamingResponse && (
                  <article className="message assistant streaming-message">
                    <div className="message-avatar">✳</div>
                    <div className="message-body">
                      <div className="message-meta"><strong>ULTRON</strong><span>RESPONDING</span></div>
                      <p>{streamingResponse}</p>
                    </div>
                  </article>
                )}
                {busy && !streamingResponse && <div className="thinking"><span /><span /><span /> Ultron is thinking locally…</div>}
              </div>

              <div className="composer-wrap">
                {image && <div className="pending-image">▧ {image.name}<button onClick={() => setImage(null)} aria-label="Remove image">×</button></div>}
                <div className="composer">
                  <textarea
                    ref={inputRef}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void sendMessage();
                      }
                    }}
                    placeholder={connected ? "Message Ultron…" : "Start Ollama to connect your local brain…"}
                    rows={1}
                    disabled={busy}
                    aria-label="Message Ultron"
                  />
                  <div className="composer-tools">
                    <div>
                      <button className="tool-button" title="Attach an image; it will be sent only to local Ollama" onClick={() => fileRef.current?.click()}>＋ <span>IMAGE</span></button>
                      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(event) => { void attachImage(event.target.files?.[0]); event.currentTarget.value = ""; }} />
                      <button className={`tool-button ${listening ? "listening" : ""}`} title="Start or stop a continuous local voice conversation" onClick={toggleVoiceInput} disabled={voiceBusy}>{listening ? "■" : "◖"} <span>{voiceBusy ? "PROCESSING" : listening ? "STOP" : "VOICE"}</span></button>
                    </div>
                    <button className="send-button" onClick={() => void sendMessage()} disabled={busy || !connected || !model || (!prompt.trim() && !image)} aria-label="Send message">↑</button>
                  </div>
                </div>
                <div className="composer-foot"><span><span className="foot-lock">⌑</span> LOCAL MODEL · PRIVATE BY DEFAULT</span><span>ENTER TO SEND <i>·</i> SHIFT + ENTER FOR NEW LINE</span></div>
              </div>
            </div>

            <aside className="right-rail">
              <div className="rail-heading">SYSTEM STATUS <span>● LIVE</span></div>
              <div className="rail-card">
                <div className="rail-card-title"><span className="rail-symbol">⬡</span> SAFETY BOUNDARY <b className="safe-tag">ACTIVE</b></div>
                <p>Ultron cannot execute terminal commands or access arbitrary files.</p>
                <div className="boundary-list"><div><span className="check">✓</span> No shell or command runner</div><div><span className="check">✓</span> Local Ollama endpoint only</div><div><span className="check">✓</span> No background downloads</div><div><span className="check">✓</span> Confirmation before clearing memory</div></div>
              </div>
              <div className="rail-card capability-card">
                <div className="rail-card-title"><span className="rail-symbol">⌁</span> CAPABILITIES <span className="soon">LIVE</span></div>
                <div className="capability-row"><span><i className="cap-dot local" /> Local AI chat</span><b>READY</b></div>
                <div className="capability-row"><span><i className="cap-dot local" /> Image understanding</span><b>MODEL-DEPENDENT</b></div>
                <div className="capability-row"><span><i className="cap-dot local" /> Internet search</span><b>DUCKDUCKGO</b></div>
                <div className="capability-row"><span><i className="cap-dot local" /> PC control</span><b>ALLOWLISTED</b></div>
              </div>
              <div className="rail-note"><span>◉</span><div><strong>YOU ARE IN CONTROL</strong><p>Searches are explicit. App launches, screen capture, file opening, and websites require confirmation.</p></div></div>
            </aside>
          </section>

          <footer className="footer"><span>ULTRON <i>·</i> LOCAL-FIRST PERSONAL AI</span><span><b className="footer-dot" /> SAFETY CORE ONLINE <i>·</i> v0.1.0</span></footer>
            </>
          ) : activePage === "memory" ? (
            <MemoryPage messages={messages} onClear={clearMemory} />
          ) : activePage === "vision" ? (
            <VisionPage
              model={visionModel}
              models={models}
              onModelChange={setVisionModel}
              connected={connected}
              capturedScreen={capturedScreen}
              onScreenConsumed={clearCapturedScreen}
            />
          ) : activePage === "web" ? (
            <WebPage />
          ) : (
            <CapabilitiesPage
              onVoiceReady={(languages) => {
                setInstalledVoiceLanguages(languages);
                setVoiceReady(languages.length > 0);
              }}
              onScreenCaptured={(screenImage) => { setCapturedScreen(screenImage); setActivePage("vision"); }}
            />
          )}
        </div>
      </section>

      {connectionError && !connected && (
        <div className="connection-toast" role="status"><span>!</span> {connectionError} Install Ollama and a model to begin.</div>
      )}
      {notice && <button className="notice-toast" onClick={() => setNotice("")}>{notice} <b>×</b></button>}
    </main>
  );
}
