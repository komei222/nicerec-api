/**
 * Fast Video OCR (Low-Resolution Download + FFmpeg + Gemini + OpenAI + Claude)
 *
 * Strategy: Download lowest quality video → Extract frames → OCR with 3 providers in parallel
 *
 * Optimizations:
 * - 144p video = ~15-30MB for 25-min video (vs 100MB+ at 720p)
 * - FFmpeg frame extraction is local and fast (~3-5 seconds)
 * - Parallel OCR: Gemini Vision + OpenAI GPT-4o-mini + Claude Vision (3-way split)
 * - 0.3 FPS = 1 frame every 3.3 seconds (450 frames for 25-min video)
 *
 * Target: <25 seconds for 25-minute video
 * Cost: ~$0.035 per video (with all 3 providers)
 */

const { GoogleGenAI } = require('@google/genai');
const OpenAI = require('openai');
const Anthropic = require('@anthropic-ai/sdk');
const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');

const execAsync = promisify(exec);

// CORS headers
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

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

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') {
    return res.status(200).json({ ok: true });
  }

  Object.entries(corsHeaders).forEach(([key, value]) => {
    res.setHeader(key, value);
  });

  const startTime = Date.now();
  const tempDir = '/tmp/nicerec';

  try {
    const youtubeUrl = req.method === 'POST'
      ? req.body?.youtubeUrl
      : req.query?.url;

    const videoId = extractVideoId(youtubeUrl);
    if (!videoId) {
      return res.status(400).json({
        success: false,
        error: 'Invalid YouTube URL',
      });
    }

    console.log(`🚀 Starting FAST OCR for video: ${videoId}`);
    console.log(`📺 YouTube URL: ${youtubeUrl}`);

    // Check API key
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('Gemini API key not configured');
    }

    // Ensure temp directory exists
    await fs.mkdir(tempDir, { recursive: true });

    const videoPath = path.join(tempDir, `${videoId}.mp4`);
    const framesDir = path.join(tempDir, `${videoId}_frames`);

    // Clean up any existing files
    try {
      await fs.unlink(videoPath);
    } catch (err) { /* ignore */ }
    try {
      const existingFrames = await fs.readdir(framesDir);
      for (const frame of existingFrames) {
        await fs.unlink(path.join(framesDir, frame));
      }
      await fs.rmdir(framesDir);
    } catch (err) { /* ignore */ }

    await fs.mkdir(framesDir, { recursive: true });

    // STEP 1: Download lowest quality video (144p or 240p)
    console.log('📥 Step 1: Downloading lowest quality video...');
    const downloadStart = Date.now();

    // Format selection: worst quality video with audio for muxing
    // Note: aria2c doesn't help with YouTube due to single-connection throttling
    // android_vr client often works when others don't
    const ytdlpCmd = `yt-dlp --extractor-args "youtube:player_client=android_vr" -f "wv*+wa/w" --merge-output-format mp4 -o "${videoPath}" "${youtubeUrl}"`;

    try {
      const result = await execAsync(ytdlpCmd, { timeout: 120000 }); // 2 min timeout for download
      console.log('yt-dlp stdout:', result.stdout);
      if (result.stderr) console.log('yt-dlp stderr:', result.stderr);
    } catch (error) {
      console.error('yt-dlp primary attempt failed:', error.message);

      // Fallback: try mweb client
      console.log('Trying mweb client fallback...');
      try {
        const fallbackCmd = `yt-dlp --extractor-args "youtube:player_client=mweb" -f "worst" -o "${videoPath}" "${youtubeUrl}"`;
        await execAsync(fallbackCmd, { timeout: 120000 });
      } catch (fallbackError) {
        // Last resort: try default client
        console.log('Trying default client fallback...');
        try {
          const lastResortCmd = `yt-dlp -f "worst" -o "${videoPath}" "${youtubeUrl}"`;
          await execAsync(lastResortCmd, { timeout: 120000 });
        } catch (lastResortError) {
          throw new Error(`Failed to download video: ${error.stderr || error.stdout || error.message}`);
        }
      }
    }

    const downloadTime = (Date.now() - downloadStart) / 1000;

    // Check file size
    const stats = await fs.stat(videoPath);
    const fileSizeMB = (stats.size / 1024 / 1024).toFixed(1);
    console.log(`✅ Video downloaded in ${downloadTime.toFixed(1)}s (${fileSizeMB} MB)`);

    // STEP 2: Extract frames with FFmpeg at 0.3 FPS (1 frame every 3.3 seconds)
    // Higher FPS catches more text overlays
    console.log('🎞️ Step 2: Extracting frames at 0.3 FPS (every 3.3s)...');
    const extractStart = Date.now();

    // Extract 1 frame every 3.3 seconds, scale to max 480px width for faster OCR
    const ffmpegCmd = `ffmpeg -i "${videoPath}" -vf "fps=0.3,scale=480:-1" -q:v 2 "${framesDir}/frame_%04d.jpg" -y`;

    try {
      await execAsync(ffmpegCmd, { timeout: 60000 });
    } catch (error) {
      console.error('FFmpeg error:', error.message);
      throw new Error(`Failed to extract frames: ${error.message}`);
    }

    const extractTime = (Date.now() - extractStart) / 1000;

    // Read extracted frames
    const frameFiles = (await fs.readdir(framesDir))
      .filter(f => f.endsWith('.jpg'))
      .sort();

    console.log(`✅ Extracted ${frameFiles.length} frames in ${extractTime.toFixed(1)}s`);

    // STEP 3: Run OCR on frames with Gemini + OpenAI + Claude in parallel
    console.log('🔍 Step 3: Running OCR on frames with Gemini + OpenAI + Claude...');
    const ocrStart = Date.now();

    // Use Gemini API keys for redundancy
    const geminiKeys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
      process.env.GEMINI_API_KEY_4,
      process.env.GEMINI_API_KEY_5,
      process.env.GEMINI_API_KEY_6,
    ].filter(Boolean);

    // OpenAI client
    const openaiKey = process.env.OPENAI_API_KEY;
    const openai = openaiKey ? new OpenAI({ apiKey: openaiKey }) : null;

    // Claude client
    const claudeKey = process.env.ANTHROPIC_API_KEY;
    const claude = claudeKey ? new Anthropic({ apiKey: claudeKey }) : null;

    const useOpenAI = !!openai;
    const useClaude = !!claude;
    const providerCount = 1 + (useOpenAI ? 1 : 0) + (useClaude ? 1 : 0);
    console.log(`🔑 Using ${geminiKeys.length} Gemini keys + ${useOpenAI ? 'OpenAI' : 'no OpenAI'} + ${useClaude ? 'Claude' : 'no Claude'} (${providerCount} providers)`);
    console.log(`🔄 Processing ${frameFiles.length} frames in parallel...`);

    const ocrPrompt = `Extract ALL visible text from this video frame, focusing on:
- Restaurant names, hotel names, business names
- City names, neighborhood names, location names
- Street names, addresses
- Text overlays and captions

Return a comma-separated list of text you find. If no text is visible, return "no text found".`;

    const framePromises = frameFiles.map(async (frameFile, idx) => {
      try {
        const framePath = path.join(framesDir, frameFile);
        const imageData = await fs.readFile(framePath);
        const base64 = imageData.toString('base64');

        // Split frames between 3 providers: idx % 3
        // 0 = OpenAI, 1 = Claude, 2 = Gemini (then repeats)
        const providerIndex = idx % 3;

        if (useOpenAI && providerIndex === 0) {
          // OpenAI GPT-4o-mini
          const response = await openai.chat.completions.create({
            model: 'gpt-4o-mini',
            messages: [{
              role: 'user',
              content: [
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:image/jpeg;base64,${base64}`,
                    detail: 'low', // Faster processing
                  },
                },
                {
                  type: 'text',
                  text: ocrPrompt,
                },
              ],
            }],
            max_tokens: 500,
          });

          const text = response.choices[0]?.message?.content?.trim() || '';
          console.log(`✅ Frame ${idx + 1}/${frameFiles.length} (OpenAI): ${text.substring(0, 50)}...`);
          return text;
        } else if (useClaude && providerIndex === 1) {
          // Claude Vision
          const response = await claude.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 500,
            messages: [{
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: 'image/jpeg',
                    data: base64,
                  },
                },
                {
                  type: 'text',
                  text: ocrPrompt,
                },
              ],
            }],
          });

          const text = response.content[0]?.text?.trim() || '';
          console.log(`✅ Frame ${idx + 1}/${frameFiles.length} (Claude): ${text.substring(0, 50)}...`);
          return text;
        } else {
          // Gemini Vision (default fallback)
          const apiKey = geminiKeys[idx % geminiKeys.length];
          const ai = new GoogleGenAI({ apiKey });

          const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: [{
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/jpeg',
                    data: base64,
                  },
                },
                {
                  text: ocrPrompt,
                },
              ],
            }],
          });

          const text = response.text ? response.text.trim() : '';
          console.log(`✅ Frame ${idx + 1}/${frameFiles.length} (Gemini): ${text.substring(0, 50)}...`);
          return text;
        }
      } catch (error) {
        console.error(`❌ Frame ${idx + 1} OCR failed:`, error.message);
        return '';
      }
    });

    const allTexts = await Promise.all(framePromises);

    const ocrTime = (Date.now() - ocrStart) / 1000;
    console.log(`✅ OCR completed in ${ocrTime.toFixed(1)}s`);

    // STEP 4: Process and deduplicate results
    console.log('📝 Step 4: Processing results...');

    const allText = allTexts
      .filter(t => t && !t.toLowerCase().includes('no text found'))
      .join(', ');

    const textSegments = allText
      .split(',')
      .map(t => t.trim())
      .filter(t => t && t.length > 2 && !t.toLowerCase().includes('no text'));

    const uniqueTexts = [...new Set(textSegments)];
    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    // STEP 5: Cleanup temp files
    console.log('🗑️ Cleaning up...');
    try {
      await fs.unlink(videoPath);
      const frames = await fs.readdir(framesDir);
      for (const frame of frames) {
        await fs.unlink(path.join(framesDir, frame));
      }
      await fs.rmdir(framesDir);
    } catch (err) { /* ignore cleanup errors */ }

    const totalTime = (Date.now() - startTime) / 1000;
    console.log(`🎉 FAST OCR completed in ${totalTime.toFixed(1)}s`);
    console.log(`📊 Found ${uniqueTexts.length} unique text segments`);

    // Calculate estimated cost:
    // - Gemini: ~$0.00005 per frame
    // - OpenAI GPT-4o-mini: ~$0.00007 per frame (with low detail)
    // - Claude: ~$0.0003 per frame
    const framesPerProvider = Math.ceil(frameFiles.length / providerCount);
    const geminiFrames = framesPerProvider;
    const openaiFrames = useOpenAI ? framesPerProvider : 0;
    const claudeFrames = useClaude ? framesPerProvider : 0;
    const estimatedCost = (geminiFrames * 0.00005) + (openaiFrames * 0.00007) + (claudeFrames * 0.0003);

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: 'fast-ocr-v3',
      debug: {
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        downloadTime,
        extractTime,
        ocrTime,
        totalTimeSeconds: totalTime,
        fileSizeMB: parseFloat(fileSizeMB),
        framesProcessed: frameFiles.length,
        geminiFrames,
        openaiFrames,
        claudeFrames,
        estimatedCost,
        fps: 0.3,
        providers: providerCount,
        approach: 'Low-res download + FFmpeg (0.3 FPS) + Gemini + OpenAI + Claude parallel OCR',
      },
    });

  } catch (error) {
    console.error('❌ Error with fast OCR:', error);
    console.error('Error stack:', error.stack);

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from video',
      details: error.stack,
    });
  }
};
