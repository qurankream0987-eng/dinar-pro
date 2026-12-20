# Piper TTS service (ar_JO, kareem)

A separate, CPU-only Railway service that reads Jassim replies aloud in a Jordanian Arabic voice.
The app reaches it over Railway's private network. It is **not** deployed with the app.

## Resources (estimate, check after the first deploy)

- **CPU:** 0.5–1 vCPU; a short reply synthesizes in under a second.
- **Memory:** about 300–500 MB (voice model about 60 MB plus onnxruntime).
- **Disk:** image about 400 MB including the voice.
- **Cost:** only this service's Railway usage. No per-request fee and no outside API.

## Turning it on (owner)

1. Create a Railway service from `deploy/piper-tts`, private network only (no public domain).
2. On the app service, set:
   - `DINAR_PIPER_TTS_URL=http://<service>.railway.internal:5000`
   - `DINAR_TTS_ENGINE=PIPER`, or `GROQ` to use Groq first and fall back to Piper.
3. Redeploy the app.

Without these variables, «استمع» keeps using the device's own voice.
