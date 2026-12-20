# Piper TTS for Jassim (ar_JO "kareem"). Not deployed by this repository's release: the owner creates
# a separate Railway service from this folder, on the private network only (no public domain).
FROM python:3.12-slim
RUN pip install --no-cache-dir 'piper-tts[http]'
WORKDIR /voices
# The voice is fetched once at build time (about 60 MB) so a cold start never downloads it.
RUN python3 -m piper_tts.download_voices ar_JO-kareem-medium --data-dir /voices
EXPOSE 5000
# Railway private networking is IPv6: listen on all interfaces.
CMD ["python3", "-m", "piper_tts.http_server", "--host", "::", "--port", "5000", "--data-dir", "/voices", "-m", "ar_JO-kareem-medium"]
