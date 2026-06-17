/**
 * yt-dlp Captions API
 * Replaces Supadata - uses yt-dlp to extract YouTube captions for free.
 * Returns the same response format as supadata-transcript.js.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function extractVideoId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/)([^&\n?#]+)/,
    /youtube\.com\/embed\/([^&\n?#]+)/,
    /youtube\.com\/v\/([^&\n?#]+)/,
    /youtube\.com\/shorts\/([^&\n?#]+)/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
}

/**
 * Format milliseconds to MM:SS or HH:MM:SS timestamp
 */
function formatTimestamp(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Parse json3 subtitle format into [MM:SS] text lines
 * json3 has events[] where each event has tStartMs and segs[] with utf8 text
 */
function parseJson3(json3Data) {
  const events = json3Data.events || [];
  const lines = [];

  for (const event of events) {
    // Skip events without segments (e.g. formatting events)
    if (!event.segs || event.segs.length === 0) continue;

    // Combine all segments in this event
    const text = event.segs
      .map(seg => seg.utf8 || '')
      .join('')
      .trim();

    // Skip empty or newline-only text
    if (!text || text === '\n') continue;

    const timestamp = formatTimestamp(event.tStartMs || 0);
    lines.push(`[${timestamp}] ${text}`);
  }

  return lines.join('\n');
}

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
  }

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  try {
    const youtubeUrl = req.method === 'POST'
      ? req.body?.youtubeUrl
      : req.query?.url;

    if (!youtubeUrl) {
      return res.status(400).json({
        success: false,
        error: 'Missing YouTube URL',
      });
    }

    const videoId = extractVideoId(youtubeUrl);
    if (!videoId) {
      return res.status(400).json({
        success: false,
        error: 'Invalid YouTube URL',
      });
    }

    console.log(`[yt-dlp-captions] Fetching captions for: ${videoId}`);
    const startTime = Date.now();

    const tmpDir = `/tmp/nicerec/captions-${videoId}-${Date.now()}`;
    fs.mkdirSync(tmpDir, { recursive: true });

    let transcript = null;
    let videoTitle = null;

    try {
      // Get video title
      try {
        videoTitle = execSync(
          `yt-dlp --print title -- "${videoId}"`,
          { timeout: 15000, encoding: 'utf-8' }
        ).trim();
      } catch (e) {
        console.log(`[yt-dlp-captions] Could not get title: ${e.message}`);
        videoTitle = `YouTube Video ${videoId}`;
      }

      // Try to download subtitles (manual first, then auto-generated)
      // --write-sub: manual subs, --write-auto-sub: auto-generated
      // --sub-lang: try en variants
      // --sub-format json3: YouTube's native timed text format (best for parsing)
      const ytdlpCmd = `yt-dlp --write-sub --write-auto-sub --sub-lang "en.*,en" --sub-format json3 --skip-download -o "${tmpDir}/%(id)s" -- "${videoId}"`;

      try {
        execSync(ytdlpCmd, {
          timeout: 30000,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        // yt-dlp may exit with error even if subtitles downloaded (e.g. "no video" warnings)
        console.log(`[yt-dlp-captions] yt-dlp exited with warning: ${e.message?.substring(0, 200)}`);
      }

      // Look for downloaded subtitle files
      const files = fs.readdirSync(tmpDir);
      const json3File = files.find(f => f.endsWith('.json3'));

      if (json3File) {
        const json3Path = path.join(tmpDir, json3File);
        const json3Content = JSON.parse(fs.readFileSync(json3Path, 'utf-8'));
        transcript = parseJson3(json3Content);
        console.log(`[yt-dlp-captions] Parsed json3: ${transcript.length} chars from ${json3File}`);
      } else {
        // Check for vtt files as fallback
        const vttFile = files.find(f => f.endsWith('.vtt'));
        if (vttFile) {
          const vttPath = path.join(tmpDir, vttFile);
          const vttContent = fs.readFileSync(vttPath, 'utf-8');
          transcript = parseVtt(vttContent);
          console.log(`[yt-dlp-captions] Parsed VTT fallback: ${transcript.length} chars`);
        }
      }
    } finally {
      // Clean up temp files
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (e) {
        console.log(`[yt-dlp-captions] Cleanup warning: ${e.message}`);
      }
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

    if (transcript && transcript.length > 0) {
      console.log(`[yt-dlp-captions] Success for ${videoId}: ${transcript.length} chars in ${elapsed}s`);
      return res.status(200).json({
        success: true,
        transcript,
        videoTitle: videoTitle || `YouTube Video ${videoId}`,
        videoId,
      });
    }

    console.log(`[yt-dlp-captions] No captions found for ${videoId} after ${elapsed}s`);
    return res.status(404).json({
      success: false,
      error: 'No English captions available for this video',
    });

  } catch (error) {
    console.error('[yt-dlp-captions] Error:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch captions',
    });
  }
};

/**
 * Parse VTT subtitle format as fallback
 */
function parseVtt(vttContent) {
  const lines = vttContent.split('\n');
  const result = [];
  let currentTimestamp = null;

  for (const line of lines) {
    // Match timestamp lines: 00:00:15.000 --> 00:00:18.000
    const timestampMatch = line.match(/^(\d{2}):(\d{2}):(\d{2})\.\d{3}\s*-->/);
    if (timestampMatch) {
      const hours = parseInt(timestampMatch[1]);
      const minutes = parseInt(timestampMatch[2]);
      const seconds = parseInt(timestampMatch[3]);
      const totalMs = (hours * 3600 + minutes * 60 + seconds) * 1000;
      currentTimestamp = formatTimestamp(totalMs);
      continue;
    }

    // Skip headers and empty lines
    if (line.startsWith('WEBVTT') || line.startsWith('Kind:') ||
        line.startsWith('Language:') || line.trim() === '' ||
        /^\d+$/.test(line.trim())) {
      continue;
    }

    // Text line — strip HTML tags
    const text = line.replace(/<[^>]+>/g, '').trim();
    if (text && currentTimestamp) {
      result.push(`[${currentTimestamp}] ${text}`);
      currentTimestamp = null;
    }
  }

  return result.join('\n');
}
