# Ultron

Ultron is a local-first desktop assistant starter built with Electron, React, TypeScript, and Ollama.

## Run it

1. Install [Ollama](https://ollama.com/) and download a model yourself.
2. Start Ollama locally.
3. Run `npm install`, then `npm run dev`.
4. Run `npm run voice:setup` to install the offline Vosk runtime in Ultron's project-local Python environment.
5. In Ultron > Capabilities, choose an offline recognition language (English, Spanish, French, or German) and install its fixed Vosk model. Ultron asks before downloading a model. A vision-capable Ollama model is needed for image analysis.
6. For a production build, run `npm run build`, then `npm start`.

## Windows desktop shortcut

After installing dependencies and building once with `npm run build`, use the **Ultron - Start** desktop shortcut to open the app directly. Ollama must already be installed and running for local chat.

Chat and selected images go only to `http://127.0.0.1:11434`. Chat answers stream into the conversation as the local model generates them; Ultron keeps the model loaded for 10 minutes and limits each reply to 256 generated tokens for quicker responses. A single chat request may take up to two minutes before timing out, for example when Ollama is loading a model. Voice conversations continuously detect speech pauses, transcribe locally with a persistent Vosk worker, submit recognized text to the same Ollama chat and history, and speak streamed replies with installed system voices. Speed, pitch, volume, voice, recognition language, and auto-speak settings are saved on this device. The optional “Hey Ultron” mode recognizes the phrase locally with Vosk; it is not a dedicated low-power wake-word detector. The microphone is active only while voice or wake-word mode is explicitly enabled, and stops when disabled. Internet searches send the query to DuckDuckGo; opening search results or websites requires a native confirmation. Conversation history stays in this app's local storage.

## Safety boundaries in this starter

- The Electron renderer has no Node.js access and receives only narrowly scoped IPC methods. Model-generated text is never interpreted as an operating-system command.
- There is no terminal or shell command runner. Built-in app launches use fixed names; custom apps/games must be chosen by the user, added to a local allowlist with confirmation, and confirmed again before launch with no arguments.
- Opening a file is limited to a user-selected document or media file and requires confirmation. Websites must use HTTPS and require confirmation. Screen capture requires confirmation and is not sent to Ollama unless the user separately analyzes it.
- Voice mode requests audio-only microphone access and transcribes locally. Model downloads are limited to the supported fixed Vosk model URLs and require native confirmation. Wake-word mode does not record while disabled.
- Internet search is an explicit user action; the query is sent to DuckDuckGo. Results are rendered as text and opened only after confirmation.
- Clearing saved chat requires confirmation. Electron navigation and new windows are denied; camera and other permission requests are denied.

This is a local personal application, not a guarantee of system-wide security. Review new integrations before enabling them.
