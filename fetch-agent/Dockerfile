FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY engine/package.json engine/package-lock.json /app/engine/
WORKDIR /app/engine
RUN npm ci --omit=dev

COPY engine /app/engine
COPY fetch-agent/requirements.txt /app/fetch-agent/requirements.txt
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -r /app/fetch-agent/requirements.txt

COPY fetch-agent /app/fetch-agent
WORKDIR /app/fetch-agent

ENV PATH="/opt/venv/bin:${PATH}" \
    AGENT_MAILBOX=true \
    AGENT_SLA_SECONDS=15 \
    LLM_TIMEOUT_SECONDS=12 \
    AUDIT_TRANSPORT=auto \
    PORT=8080 \
    PYTHONUNBUFFERED=1

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=25s --retries=3 \
    CMD python3 -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:'+os.environ.get('PORT','8080')+'/health', timeout=2)"

CMD ["python3", "agent.py"]
