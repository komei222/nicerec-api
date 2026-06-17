/**
 * Gemini Video OCR - Single-call optimized (v2)
 *
 * v1 (old): 6 parallel interleaved chunks at 0.05 FPS each = 0.3 FPS total
 *   Problem: Each chunk downloads the FULL video. 6x video ingestion = 4-6/6 chunks timeout.
 *
 * v2 (current): Single Gemini call at 0.5 FPS with LOW resolution + thinking disabled
 *   - 1 video download instead of 6 = much faster
 *   - 0.5 FPS = 1 frame every 2 seconds (captures most text overlays)
 *   - mediaResolution LOW = 70 tokens/frame (vs 258 default) = 3.7x fewer tokens
 *   - thinkingBudget 0 = skip thinking overhead (saves 5-15s)
 *   - For 20min video: 600 frames * 70 tokens = 42K tokens (well within limits)
 *
 * Fallback: chunks=2+ reverts to interleaved mode for backward compatibility
 */

const { GoogleGenAI } = require('@google/genai');

// CORS headers
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// Timeout for single-call mode (120 seconds - some videos need extra ingestion time)
const SINGLE_TIMEOUT_MS = 120000;

// Timeout for interleaved chunk mode (45 seconds per chunk - legacy)
const CHUNK_TIMEOUT_MS = 45000;

function extractVideoId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/)([^&\n?#]+)/,
    /youtube\.com\/embed\/([^&\n?#]+)/,
    /youtube\.com\/v\/([^&\n?#]+)/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
}

// Timeout wrapper for chunk processing
async function processChunkWithTimeout(youtubeUrl, startSec, endSec, chunkNum, totalChunks, apiKey, individualFps, timeoutMs, useLowRes) {
  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => {
      console.log(`⏱️ Chunk ${chunkNum}/${totalChunks} timed out after ${timeoutMs/1000}s - cancelling`);
      resolve({
        chunkNum,
        text: '',
        startSec,
        endSec,
        processingTime: timeoutMs / 1000,
        cost: 0,
        timedOut: true,
      });
    }, timeoutMs);
  });

  const processPromise = processChunk(youtubeUrl, startSec, endSec, chunkNum, totalChunks, apiKey, individualFps, useLowRes);

  return Promise.race([processPromise, timeoutPromise]);
}

// Process a single time range chunk with Gemini
async function processChunk(youtubeUrl, startSec, endSec, chunkNum, totalChunks, apiKey, individualFps, useLowRes) {
  console.log(`🟢 Gemini chunk ${chunkNum}/${totalChunks}: ${startSec}s-${endSec}s @ ${individualFps} FPS | lowRes=${useLowRes} (API key: ${apiKey.substring(0, 10)}...)`);
  const startTime = Date.now();

  try {
    const ai = new GoogleGenAI({ apiKey });

    const videoPart = {
      fileData: {
        fileUri: youtubeUrl,
        mimeType: 'video/*',
      },
      videoMetadata: {
        fps: individualFps,
        startOffset: `${startSec}s`,
        endOffset: `${endSec}s`,
      },
    };

    const contents = [{
      role: 'user',
      parts: [
        videoPart,
        {
          text: `You are analyzing a video to extract all visible text related to locations.

Extract ALL visible text focusing on:

PRIORITY (most important):
- Restaurant names, cafe names, bar names, shop names
- Business names and store signs
- Street names and addresses
- Building names, hotel names, landmark names

ALSO EXTRACT:
- Text overlays and captions added by the video creator
- Menu headers or titles that mention a place name
- Any signage showing a location name

TIMESTAMP INSTRUCTIONS:
- For each text you find, estimate WHEN in the video it appears
- Use absolute timestamps from the video start in seconds
- Be as precise as possible

Return as: "text@timestamp" pairs, comma-separated. For example:
"Cafe Paris@45, Tokyo Tower@120, Shibuya Crossing@180"

If no location-related text is visible, return: "no text found"`
        },
      ],
    }];

    // Build config - disable thinking and use low resolution for OCR
    const config = {
      thinkingConfig: { thinkingBudget: 0 },
    };
    if (useLowRes) {
      config.mediaResolution = 'MEDIA_RESOLUTION_LOW';
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents,
      config,
    });

    const text = response.text ? response.text.trim() : '';
    const processingTime = (Date.now() - startTime) / 1000;

    console.log(`✅ Chunk ${chunkNum}/${totalChunks} done in ${processingTime.toFixed(1)}s: ${text.substring(0, 150)}...`);

    return {
      chunkNum,
      text,
      startSec,
      endSec,
      processingTime,
      cost: 0.0001,
    };
  } catch (error) {
    console.error(`❌ Chunk ${chunkNum}/${totalChunks} failed:`, error.message);
    return {
      chunkNum,
      text: '',
      startSec,
      endSec,
      processingTime: (Date.now() - startTime) / 1000,
      cost: 0,
      error: error.message,
    };
  }
}

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
  }

  Object.entries(corsHeaders).forEach(([key, value]) => {
    res.setHeader(key, value);
  });

  const startTime = Date.now();

  try {
    const youtubeUrl = req.method === 'POST'
      ? req.body?.youtubeUrl
      : req.query?.url;

    // Get number of chunks (default: 1 for single-call mode)
    const numChunks = parseInt(req.query?.chunks || req.body?.chunks || '1', 10);

    // Get custom offsets for gap-filling
    const customOffsetsParam = req.query?.offsets || req.body?.offsets;
    const customOffsets = customOffsetsParam ? customOffsetsParam.split(',').map(n => parseInt(n)) : null;

    // Video duration hint (seconds) for adaptive FPS
    const durationSeconds = parseInt(req.query?.duration || req.body?.duration || '0', 10);

    // Option to disable low resolution (for testing)
    const noLowRes = req.query?.noLowRes || req.body?.noLowRes;
    const useLowRes = !noLowRes;

    if (numChunks < 1 || numChunks > 10) {
      return res.status(400).json({
        success: false,
        error: 'Number of chunks must be between 1 and 10',
      });
    }

    const videoId = extractVideoId(youtubeUrl);
    if (!videoId) {
      return res.status(400).json({
        success: false,
        error: 'Invalid YouTube URL',
      });
    }

    const isSingleMode = numChunks === 1;
    console.log(`🎬 Starting Gemini OCR for video: ${videoId}`);
    console.log(`📺 YouTube URL: ${youtubeUrl}`);
    console.log(`🔧 Mode: ${isSingleMode ? 'SINGLE-CALL (v2)' : `INTERLEAVED ${numChunks} chunks (legacy)`}`);
    console.log(`📐 Resolution: ${useLowRes ? 'LOW (70 tok/frame)' : 'DEFAULT (258 tok/frame)'}`);
    console.log(`🧠 Thinking: DISABLED (thinkingBudget: 0)`);

    // Check API keys
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('Gemini API key not configured');
    }

    const apiKeys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
      process.env.GEMINI_API_KEY_4,
      process.env.GEMINI_API_KEY_5,
      process.env.GEMINI_API_KEY_6,
    ].filter(Boolean);

    console.log(`🔑 Using ${apiKeys.length} API key(s) available`);

    let chunks;
    let fps;
    let timeoutMs;

    if (isSingleMode) {
      // SINGLE-CALL MODE with adaptive FPS based on video duration
      // ≤30min (1800s): 0.5 FPS → ~900 frames max → ~63K tokens at LOW
      // 30-60min: 0.25 FPS → ~900 frames max → ~63K tokens at LOW
      // >60min: 0.1 FPS → ~360 frames for 60min → ~25K tokens at LOW
      if (durationSeconds > 3600) {
        fps = 0.1;
      } else if (durationSeconds > 1800) {
        fps = 0.25;
      } else {
        fps = 0.5;
      }
      timeoutMs = SINGLE_TIMEOUT_MS;
      chunks = [{
        startSec: 0,
        endSec: 9999,
        chunkNum: 1,
        apiKey: apiKeys[0],
      }];
      const estimatedFrames = durationSeconds > 0 ? Math.round(durationSeconds * fps) : '?';
      console.log(`🚀 Single call: ${fps} FPS, ${timeoutMs/1000}s timeout, ${useLowRes ? 'LOW' : 'DEFAULT'} resolution, ~${estimatedFrames} frames`);
    } else {
      // INTERLEAVED MODE (legacy fallback): Multiple chunks with interleaved frames
      const EFFECTIVE_FPS = numChunks <= 2 ? 0.1 : 0.3;
      fps = EFFECTIVE_FPS / numChunks;
      timeoutMs = CHUNK_TIMEOUT_MS;

      const FRAME_INTERVAL = 1 / fps;
      chunks = [];
      for (let i = 0; i < numChunks; i++) {
        let startOffset;
        if (customOffsets && customOffsets[i] !== undefined) {
          startOffset = customOffsets[i];
        } else {
          const offsetPerChunk = FRAME_INTERVAL / numChunks;
          startOffset = Math.round(i * offsetPerChunk);
        }
        chunks.push({
          startSec: startOffset,
          endSec: 9999,
          chunkNum: i + 1,
          apiKey: apiKeys[i % apiKeys.length],
        });
      }
      console.log(`🚀 Interleaved: ${numChunks} chunks @ ${fps.toFixed(3)} FPS each (${EFFECTIVE_FPS} total), ${timeoutMs/1000}s timeout`);
    }

    const processingStart = Date.now();

    // Process all chunks (1 in single mode, N in interleaved mode)
    const chunkPromises = chunks.map(chunk =>
      processChunkWithTimeout(youtubeUrl, chunk.startSec, chunk.endSec, chunk.chunkNum, chunks.length, chunk.apiKey, fps, timeoutMs, useLowRes)
    );

    const results = await Promise.all(chunkPromises);

    const processingTime = (Date.now() - processingStart) / 1000;
    const timedOutChunks = results.filter(r => r.timedOut).length;
    const successfulChunks = results.filter(r => !r.timedOut && !r.error).length;
    console.log(`✅ ${chunks.length} chunk(s) processed in ${processingTime.toFixed(1)}s (${successfulChunks} successful, ${timedOutChunks} timed out)`);

    // Log raw Gemini response for debugging frame format
    results.forEach(r => {
      if (r.text) console.log(`📝 Raw Gemini response (chunk ${r.chunkNum}): ${r.text.substring(0, 500)}`);
    });

    // Track frequency and timestamps (fps=${fps} used for frame→timestamp conversion)
    const textFrequency = {};

    results.forEach(result => {
      if (!result.text || result.text.toLowerCase().includes('no text found')) return;

      const segments = result.text
        .split(',')
        .map(t => t.trim())
        .filter(t => t && t.length > 2 && !t.toLowerCase().includes('no text'));

      segments.forEach(segment => {
        let text = segment;
        let timestamp = null;

        // Parse "text@timestamp" or "text (frame N)" formats
        const frameMatch = segment.match(/^(.+?)\s*\(frame\s*(\d+)\)$/i);
        const atMatch = !frameMatch && segment.match(/^(.+?)@(\d+)$/);
        if (frameMatch) {
          text = frameMatch[1].trim();
          timestamp = parseInt(frameMatch[2], 10);
        } else if (atMatch) {
          text = atMatch[1].trim();
          timestamp = parseInt(atMatch[2], 10);
        }

        // Fix Gemini MMSS bug: Gemini encodes timestamps as MMSS (e.g. 1742 = 17min 42sec)
        // instead of pure seconds. Convert from base-100 minutes to real seconds.
        if (timestamp !== null && timestamp >= 100) {
          const mm = Math.floor(timestamp / 100);
          const ss = timestamp % 100;
          timestamp = mm * 60 + ss;
        }

        if (!text || text.length < 2) return;

        if (!textFrequency[text]) {
          textFrequency[text] = { count: 0, chunks: [], timestamps: [] };
        }
        textFrequency[text].count++;
        textFrequency[text].chunks.push(result.chunkNum);

        if (timestamp !== null && !textFrequency[text].timestamps.includes(timestamp)) {
          textFrequency[text].timestamps.push(timestamp);
        }
      });
    });

    const uniqueTexts = Object.keys(textFrequency);
    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    Object.values(textFrequency).forEach(data => {
      data.timestamps.sort((a, b) => a - b);
    });

    console.log(`✅ Found ${uniqueTexts.length} unique text segments`);

    const totalCost = results.reduce((sum, r) => sum + r.cost, 0);
    const totalTime = (Date.now() - startTime) / 1000;
    console.log(`🎉 OCR completed in ${totalTime.toFixed(1)}s | Cost: $${totalCost.toFixed(4)}`);

    const textWithTimestamps = Object.entries(textFrequency).map(([text, data]) => {
      const hasTimestamp = data.timestamps.length > 0;
      const earliestTimestamp = hasTimestamp ? Math.min(...data.timestamps) : null;

      let timestampFormatted = null;
      if (earliestTimestamp !== null) {
        const minutes = Math.floor(earliestTimestamp / 60);
        const seconds = earliestTimestamp % 60;
        timestampFormatted = `${minutes}:${seconds.toString().padStart(2, '0')}`;
      }

      return {
        text,
        timestamp: earliestTimestamp,
        timestampFormatted,
        timestampSeconds: earliestTimestamp,
        frequency: data.count,
        source: 'ocr',
      };
    });

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      textWithTimestamps,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: isSingleMode ? 'gemini-single-v2' : 'gemini-parallel-interleaved',
      textFrequency,
      debug: {
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        processingTimeSeconds: processingTime,
        totalTimeSeconds: totalTime,
        estimatedCost: totalCost,
        chunksProcessed: chunks.length,
        mode: isSingleMode ? 'single-v2' : 'interleaved-legacy',
        fps,
        durationHint: durationSeconds || 'unknown',
        mediaResolution: useLowRes ? 'LOW' : 'DEFAULT',
        thinkingBudget: 0,
        successfulChunks,
        timedOutChunks,
        chunkResults: results.map(r => ({
          chunk: r.chunkNum,
          timeRange: `${r.startSec}-${r.endSec}s`,
          time: r.processingTime.toFixed(1) + 's',
          cost: '$' + r.cost.toFixed(4),
          success: !r.error && !r.timedOut,
          timedOut: r.timedOut || false,
        })),
      }
    });

  } catch (error) {
    console.error('❌ Error with Gemini OCR:', error);
    console.error('Error stack:', error.stack);

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from YouTube video',
      details: error.stack,
    });
  }
};
