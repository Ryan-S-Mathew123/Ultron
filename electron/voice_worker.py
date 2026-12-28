import base64
import binascii
import json
import os
import re
import sys

MAX_AUDIO_BYTES = 16_000 * 2 * 60


def normalize_transcript(text):
    text = re.sub(
        r"\bhey[\s,.-]+(?:all[\s-]+drawn|all[\s-]+drone|old[\s-]+ron|you[\s-]+tron|ultra)\b",
        "hey ultron",
        text,
        flags=re.IGNORECASE,
    )
    has_app_command = re.search(r"\b(?:open|launch|start|run|close|quit|message|call)\b", text, re.IGNORECASE)
    if has_app_command:
        text = re.sub(r"\b(?:what(?:'s| is)\s+(?:up|app)|what\s+app)\b", "WhatsApp", text, flags=re.IGNORECASE)
        text = re.sub(r"\b(?:dis|diss|this)\s+cord\b", "Discord", text, flags=re.IGNORECASE)
    text = re.sub(r"\bultron\b", "Ultron", text, flags=re.IGNORECASE)
    text = re.sub(r"\bdiscord\b", "Discord", text, flags=re.IGNORECASE)
    text = re.sub(r"\bwhatsapp\b", "WhatsApp", text, flags=re.IGNORECASE)
    return text


def transcribe(model, audio):
    from vosk import KaldiRecognizer

    recognizer = KaldiRecognizer(model, 16000)
    recognizer.AcceptWaveform(audio)
    result = json.loads(recognizer.FinalResult())
    return normalize_transcript(result.get("text", ""))


def run_session(model_path):
    from vosk import Model, SetLogLevel

    SetLogLevel(-1)
    model = Model(model_path)
    print(json.dumps({"ready": True}), flush=True)

    for line in sys.stdin:
        request_id = ""
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("Invalid voice transcription request.")
            request_id = request.get("requestId")
            encoded_audio = request.get("audioBase64")
            if not isinstance(request_id, str) or not isinstance(encoded_audio, str):
                raise ValueError("Invalid voice transcription request.")
            audio = base64.b64decode(encoded_audio, validate=True)
            if not audio or len(audio) > MAX_AUDIO_BYTES or len(audio) % 2:
                raise ValueError("Audio must be mono 16 kHz PCM and no longer than 60 seconds.")
            print(json.dumps({"requestId": request_id, "text": transcribe(model, audio)}), flush=True)
        except (ValueError, binascii.Error, json.JSONDecodeError) as error:
            print(json.dumps({"requestId": request_id, "error": str(error)}), flush=True)

    del model


def main():
    if len(sys.argv) == 3 and sys.argv[2] == "--session":
        run_session(os.path.abspath(sys.argv[1]))
        return
    if len(sys.argv) != 2:
        raise ValueError("Invalid voice worker arguments.")

    model_path = os.path.abspath(sys.argv[1])
    if not os.path.isfile(os.path.join(model_path, "am", "final.mdl")):
        raise FileNotFoundError("The offline speech model is not installed.")

    audio = sys.stdin.buffer.read(MAX_AUDIO_BYTES + 1)
    if not audio or len(audio) > MAX_AUDIO_BYTES or len(audio) % 2:
        raise ValueError("Audio must be mono 16 kHz PCM and no longer than 60 seconds.")

    from vosk import Model, SetLogLevel

    SetLogLevel(-1)
    model = Model(model_path)
    try:
        print(json.dumps({"text": transcribe(model, audio)}))
    finally:
        del model


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)
