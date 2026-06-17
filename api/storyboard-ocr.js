/**
 * BREAKTHROUGH: Storyboard-based Video OCR
 * Uses YouTube's pre-generated storyboard thumbnails for ultra-fast OCR
 *
 * Why this is faster:
 * - Storyboards are ~200KB total (vs 100MB+ video download)
 * - Pre-rendered images (no video processing needed)
 * - Direct Gemini Vision API (fast image OCR, not slow video API)
 *
 * Expected time: 12-25 seconds for 25-minute video
 * Cost: ~$0.005 per video
 */

const { GoogleGenAI } = require('@google/genai');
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

    console.log(`🎬 Starting STORYBOARD OCR for video: ${videoId}`);
    console.log(`📺 YouTube URL: ${youtubeUrl}`);

    // Check API key
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('Gemini API key not configured');
    }

    // Ensure temp directory exists
    await fs.mkdir(tempDir, { recursive: true });

    // STEP 1: Download all thumbnails with yt-dlp (2-10 seconds)
    // This includes storyboard sprite sheets used for video scrubbing
    console.log('📥 Step 1: Downloading thumbnails with yt-dlp...');
    const storyboardStart = Date.now();

    const storyboardPath = path.join(tempDir, `${videoId}_storyboard`);

    // Clean up any existing storyboards for this video
    try {
      const existingFiles = await fs.readdir(tempDir);
      for (const file of existingFiles) {
        if (file.startsWith(`${videoId}_storyboard`)) {
          await fs.unlink(path.join(tempDir, file));
        }
      }
    } catch (err) {
      // Directory might not exist yet
    }

    // Download ALL thumbnails (includes storyboard sprites for video scrubbing)
    // --write-all-thumbnails grabs storyboard sprites used for video preview/scrubbing
    const ytdlpCmd = `yt-dlp --write-all-thumbnails --skip-download -o "${storyboardPath}" "${youtubeUrl}"`;

    try {
      const { stdout, stderr } = await execAsync(ytdlpCmd, { timeout: 60000 });
      console.log('yt-dlp stdout:', stdout);
      if (stderr) console.log('yt-dlp stderr:', stderr);
    } catch (error) {
      // Capture actual error output from yt-dlp
      console.error('yt-dlp error:', error.message);
      if (error.stdout) console.error('yt-dlp stdout:', error.stdout);
      if (error.stderr) console.error('yt-dlp stderr:', error.stderr);
      throw new Error(`Failed to download thumbnails: ${error.stdout || error.stderr || error.message}`);
    }

    const storyboardTime = (Date.now() - storyboardStart) / 1000;
    console.log(`✅ Storyboards downloaded in ${storyboardTime.toFixed(1)}s`);

    // STEP 2: Find and read storyboard files
    console.log('📊 Step 2: Finding storyboard files...');

    const files = await fs.readdir(tempDir);
    const storyboardFiles = files.filter(f =>
      f.startsWith(`${videoId}`) &&
      (f.endsWith('.jpg') || f.endsWith('.png') || f.endsWith('.webp'))
    );

    console.log(`Found ${storyboardFiles.length} storyboard files:`, storyboardFiles);

    if (storyboardFiles.length === 0) {
      throw new Error('No storyboard files found. YouTube may not have generated storyboards for this video.');
    }

    // STEP 3: Read storyboard images and convert to base64
    console.log('🖼️ Step 3: Reading storyboard images...');

    const storyboardImages = [];
    for (const file of storyboardFiles.slice(0, 10)) { // Limit to first 10 files
      const filePath = path.join(tempDir, file);
      const imageData = await fs.readFile(filePath);
      const base64 = imageData.toString('base64');
      const mimeType = file.endsWith('.png') ? 'image/png' :
                       file.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      storyboardImages.push({ base64, mimeType, file });
    }

    console.log(`📷 Loaded ${storyboardImages.length} storyboard images`);

    // STEP 4: OCR with Gemini Vision API (parallel batches)
    console.log('🔍 Step 4: Running OCR on storyboards with Gemini Vision...');
    const ocrStart = Date.now();

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    // Process all storyboard images in parallel
    const ocrPromises = storyboardImages.map(async (img, index) => {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [{
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: img.mimeType,
                  data: img.base64,
                },
              },
              {
                text: `This is a storyboard sprite sheet from a travel video containing multiple thumbnail frames.

Extract ALL visible text from every thumbnail frame in this image, focusing on:
- Restaurant names
- Hotel names
- Location names (cities, neighborhoods, streets)
- Business names and store signs
- Any text overlays

Return a comma-separated list of unique text you find. If a sprite sheet has no readable text, return "no text found".`,
              },
            ],
          }],
        });

        const text = response.text ? response.text.trim() : '';
        console.log(`✅ Storyboard ${index + 1} OCR complete: ${text.substring(0, 100)}...`);
        return text;
      } catch (error) {
        console.error(`❌ Storyboard ${index + 1} OCR failed:`, error.message);
        return '';
      }
    });

    const ocrResults = await Promise.all(ocrPromises);
    const ocrTime = (Date.now() - ocrStart) / 1000;
    console.log(`✅ OCR complete in ${ocrTime.toFixed(1)}s`);

    // STEP 5: Combine and deduplicate results
    console.log('📝 Step 5: Processing results...');

    const allText = ocrResults
      .filter(t => t && !t.toLowerCase().includes('no text found'))
      .join(', ');

    const textSegments = allText
      .split(',')
      .map(t => t.trim())
      .filter(t => t && t.length > 2 && !t.toLowerCase().includes('no text'));

    const uniqueTexts = [...new Set(textSegments)];
    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    // Clean up temp files
    console.log('🗑️ Cleaning up temp files...');
    for (const file of storyboardFiles) {
      try {
        await fs.unlink(path.join(tempDir, file));
      } catch (err) {
        // Ignore cleanup errors
      }
    }

    const totalTime = (Date.now() - startTime) / 1000;
    console.log(`🎉 STORYBOARD OCR completed in ${totalTime.toFixed(1)}s`);
    console.log(`📊 Found ${uniqueTexts.length} unique text segments`);

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: 'storyboard-ocr',
      debug: {
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        storyboardDownloadTime: storyboardTime,
        ocrTime: ocrTime,
        totalTimeSeconds: totalTime,
        storyboardFilesProcessed: storyboardImages.length,
        estimatedCost: storyboardImages.length * 0.0005,
        approach: 'YouTube storyboard sprites + Gemini Vision API (bypasses slow video processing)',
      },
    });

  } catch (error) {
    console.error('❌ Error with storyboard OCR:', error);
    console.error('Error stack:', error.stack);

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from video storyboards',
      details: error.stack,
    });
  }
};
