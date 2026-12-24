# Jassim Live voice service (see README.md). Not deployed by this repository's release: the owner
# creates a separate Railway service from this folder. It needs no public domain and no database.
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libglib2.0-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --require-hashes -r requirements.txt
COPY agent.py gemini_live.py ./
# Not "voice": Debian already has a system group of that name and useradd fails.
RUN useradd --create-home jassim
USER jassim
ENV PYTHONUNBUFFERED=1
# Health check: GET / on 8081. INFO keeps what people say out of the logs.
EXPOSE 8081
CMD ["python", "agent.py", "start", "--log-level", "INFO"]
