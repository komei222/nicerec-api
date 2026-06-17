FROM node:18-bookworm

# Install FFmpeg, aria2c (fast downloader), and yt-dlp dependencies
RUN apt-get update && apt-get install -y \
    ffmpeg \
    aria2 \
    python3 \
    python3-pip \
    python3-dev \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Install yt-dlp (latest version with YouTube SABR fix)
# Use --break-system-packages for newer pip on bookworm
RUN pip3 install --break-system-packages --no-cache-dir -U yt-dlp

# Install deno (required by yt-dlp for YouTube JS extraction)
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install Node.js dependencies
RUN npm ci --only=production

# Copy application code
COPY . .

# Create temp directory for video processing
RUN mkdir -p /tmp/nicerec

# Expose port
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:8080/ || exit 1

# Start the application
CMD ["node", "server.js"]