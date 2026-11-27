FROM node:22-slim

# Install Python3, FFmpeg, and latest yt-dlp for full 8K/4K, WAV 32-bit, MP3 & IMBAConv support
RUN apt-get update && apt-get install -y \
    python3 \
    ffmpeg \
    curl \
    ca-certificates \
  && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

# Create writable downloads directory for non-root Hugging Face container user
RUN mkdir -p /app/downloads && chmod -R 777 /app/downloads

ENV PORT=7860
EXPOSE 7860

CMD ["node", "server.js"]
