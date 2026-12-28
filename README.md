# Ultron

Ultron is a local-first personal AI desktop assistant for Windows. It is built with Electron, React, TypeScript, Vite, and Ollama.

The app combines a local chat interface with optional offline voice recognition, image analysis, web search, screen capture, and tightly controlled Windows integrations. It is designed to keep AI processing and voice transcription on the user's device wherever possible.

## What Ultron can do

- **Local AI chat:** Stream responses from an Ollama model running on `127.0.0.1:11434`.
- **Conversation history:** Save and revisit chat history in the app's local storage.
- **Image understanding:** Attach an image or analyze a captured screen with a vision-capable Ollama model.
- **Offline voice:** Use Vosk to recognize speech locally in English (US), Spanish, French, or German.
- **Voice conversations:** Send recognized speech through the same chat flow and speak replies with installed Windows voices.
- **Optional wake phrase:** Use the local `Hey Ultron` phrase mode. This is phrase recognition, not a dedicated low-power wake-word detector.
- **Web search:** Submit searches to DuckDuckGo and open results only after confirmation.
- **Controlled PC actions:** Launch fixed Windows apps, open a user-selected file, capture the screen, or launch a user-approved executable from a local allowlist.
- **Safety confirmations:** Require native confirmation before potentially sensitive actions such as opening websites, files, apps, or captured screens.

## How it works

Ultron has two main processes:

- **Renderer:** A React and TypeScript interface that handles the UI, chat state, voice preferences, and local history.
- **Electron main process:** A narrow IPC boundary for Ollama requests, Vosk voice workers, web search, screen capture, file access, and allowlisted Windows actions.

The renderer does not have direct Node.js access. Model-generated text is displayed as text and is never interpreted as a shell command.

## Prerequisites

- Windows 10 or Windows 11
- [Node.js](https://nodejs.org/) with npm
- [Ollama](https://ollama.com/) installed and running locally
- At least one Ollama model downloaded
- Python 3 for optional offline voice setup

For image analysis, download a vision-capable Ollama model.

## Install

From the project directory:

```powershell
npm install
```

Install Ollama separately, then download a model using Ollama's normal CLI. For example:

```powershell
ollama pull llama3.2
```

The exact model name can vary by Ollama version and installation.

## Run in development

Start Ollama first, then run:

```powershell
npm run dev
```

This starts the Vite development server and opens the Electron app. The development UI is served at `http://127.0.0.1:5174`.

## Set up offline voice

Voice setup is optional. It creates a project-local Python virtual environment and installs the Vosk package listed in `requirements-voice.txt`.

```powershell
npm run voice:setup
```

After setup:

1. Open Ultron.
2. Go to **Capabilities**.
3. Choose English (US), Spanish, French, or German.
4. Install the selected offline model when prompted.

The model is downloaded only after native confirmation and stored in the app's user data directory. The microphone is active only while voice or wake-word mode is explicitly enabled.

## Build and run a production build

Create the production renderer bundle and compile TypeScript:

```powershell
npm run build
```

Start the built Electron app:

```powershell
npm start
```

`npm run build` outputs the renderer to `dist/`. `npm start` opens that built app through `electron/main.cjs`.

## Available npm commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run Vite and Electron together in development mode |
| `npm run build` | Type-check and build the production renderer |
| `npm start` | Launch the built Electron app |
| `npm run voice:setup` | Create `.venv` and install the offline Vosk runtime |

## Project structure

```text
Ultron/
|- electron/
|  |- main.cjs                  Electron main process and IPC handlers
|  |- preload.cjs               Narrow renderer-to-main API bridge
|  |- voice_worker.py           Persistent Vosk transcription worker
|  `- extract_vosk_model.py     Safely extracts downloaded voice models
|- src/
|  |- App.tsx                   Main app, chat, voice, and navigation
|  |- pages.tsx                 Memory, vision, web, and capability pages
|  |- types.ts                  Shared renderer types
|  |- main.tsx                  React entry point
|  `- styles.css                Application styles
|- dist/                        Production build output
|- requirements-voice.txt       Python dependency for offline voice
|- vite.config.ts               Vite configuration
`- package.json                 npm scripts and dependencies
```

## Privacy and safety

- Chat requests and selected images go only to the local Ollama endpoint at `http://127.0.0.1:11434`.
- Voice recognition is processed locally through Vosk.
- Conversation history is stored in this app's local storage.
- Internet searches send the query to DuckDuckGo only when the user explicitly searches.
- Websites, files, screen capture, app launches, and allowlisted executable launches require confirmation.
- Ultron has no terminal or shell command runner.
- Fixed app launches use predefined names; custom executable launches are restricted to a user-approved allowlist and pass no arguments.
- Browser navigation and new windows are denied, and permission requests other than the approved microphone flow are denied.

Ultron is a local personal application, not a guarantee of system-wide security. Review any new integrations before enabling them.

## Troubleshooting

### Ollama is not reachable

- Confirm that Ollama is installed and running.
- Confirm that the Ollama API is available at `http://127.0.0.1:11434`.
- Make sure the model has been downloaded.
- If a chat takes longer than two minutes, the request can time out while Ollama is loading a model.

### A model does not support image analysis

Use a vision-capable Ollama model. Ultron checks the model capabilities before offering vision analysis.

### Offline voice is not ready

Run `npm run voice:setup`, then install a language model from the **Capabilities** page. The voice runtime uses `.venv\Scripts\python.exe`.

### The app does not open after a build

Run `npm run build` first, then run `npm start`. The production app expects the generated `dist/` directory.

## License

No license has been added to this project yet. Add a license file before distributing or reusing the project externally.
