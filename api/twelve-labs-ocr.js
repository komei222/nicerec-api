/**
 * Twelve Labs Video OCR with Native Parallel Processing
 * Uses Twelve Labs Marengo 3.0 for video understanding
 * Cost: $0.0015/minute = $0.03 for 20-minute video
 * Time: 2x faster indexing than Marengo 2.7
 * Method: Upload YouTube URL → Twelve Labs processes with internal parallelization
 *
 * Research: "The system will index videos synchronously (simultaneously) with parallel processing"
 * Source: https://www.databricks.com/blog/mastering-multimodal-ai-twelve-labs
 */

const { TwelveLabs } = require('twelvelabs-js');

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

    console.log(`🎬 Starting Twelve Labs OCR for video: ${videoId}`);
    console.log(`📺 YouTube URL: ${youtubeUrl}`);

    // Check if API key exists
    if (!process.env.TWELVE_LABS_API_KEY) {
      throw new Error('Twelve Labs API key not configured');
    }

    // Initialize Twelve Labs client
    const client = new TwelveLabs({ apiKey: process.env.TWELVE_LABS_API_KEY });

    console.log('🔍 Checking for existing index...');

    // Get or create index with Marengo 3.0 (OCR enabled)
    let indexId;
    try {
      const indexes = await client.indexes.list();

      // Find index with OCR enabled (new SDK uses camelCase: models, modelName, modelOptions)
      const ocrIndex = indexes.data.find(idx =>
        idx.models?.some(model =>
          model.modelName === 'marengo3.0' &&
          model.modelOptions?.includes('visual')
        )
      );

      if (ocrIndex) {
        indexId = ocrIndex.id;
        console.log(`✅ Using existing index: ${indexId}`);
      } else {
        console.log('📝 Creating new index with Marengo 3.0 + OCR...');
        const newIndex = await client.indexes.create({
          indexName: 'nicerec-ocr-index',
          models: [
            {
              modelName: 'marengo3.0',
              modelOptions: ['visual', 'conversation'], // visual includes OCR
            }
          ],
        });
        indexId = newIndex.id;
        console.log(`✅ Created new index: ${indexId}`);
      }
    } catch (error) {
      console.error('Error managing index:', error);
      throw new Error('Failed to create/access Twelve Labs index');
    }

    console.log('📥 Downloading YouTube video with yt-dlp...');
    const downloadStart = Date.now();

    // Download YouTube video to temp file using yt-dlp
    const { exec } = require('child_process');
    const { promisify } = require('util');
    const fs = require('fs');
    const path = require('path');
    const execAsync = promisify(exec);

    const tempDir = '/tmp/nicerec';
    const tempFile = path.join(tempDir, `${videoId}.mp4`);
    const sampledFile = path.join(tempDir, `${videoId}_sampled.mp4`);

    // Download with yt-dlp (format: 360p for speed, text still readable)
    const ytdlpCmd = `yt-dlp -f "worst[height>=360][height<=480]/worstvideo+worstaudio" -o "${tempFile}" "${youtubeUrl}"`;
    console.log(`🎥 Running: yt-dlp (360p for speed)`);

    try {
      await execAsync(ytdlpCmd);
      const downloadTime = (Date.now() - downloadStart) / 1000;
      console.log(`✅ Downloaded in ${downloadTime.toFixed(1)}s`);
    } catch (error) {
      console.error('❌ yt-dlp download failed:', error.message);
      throw new Error('Failed to download YouTube video');
    }

    // Extract frames at 0.1 FPS (1 frame every 10 seconds) using ffmpeg
    console.log('🎞️ Extracting key frames (0.1 FPS = every 10 seconds)...');
    const extractStart = Date.now();

    // ffmpeg: select frames every 10 seconds, create video from those frames
    const ffmpegCmd = `ffmpeg -i "${tempFile}" -vf "select='not(mod(n\\,300))',setpts=N/FRAME_RATE/TB" -r 1 -an "${sampledFile}" -y`;

    try {
      await execAsync(ffmpegCmd);
      const extractTime = (Date.now() - extractStart) / 1000;
      console.log(`✅ Extracted key frames in ${extractTime.toFixed(1)}s`);

      // Clean up original file, only keep sampled version
      fs.unlinkSync(tempFile);
    } catch (error) {
      console.error('❌ Frame extraction failed:', error.message);
      throw new Error('Failed to extract key frames');
    }

    console.log('⬆️ Uploading sampled frames to Twelve Labs...');
    console.log('📊 Sampled at 0.1 FPS (same as Gemini) for fair comparison');
    const uploadStart = Date.now();

    // Upload sampled video file to Twelve Labs
    const task = await client.tasks.create({
      indexId: indexId,
      videoFile: fs.createReadStream(sampledFile),
    });

    console.log(`📤 Task created: ${task.id}`);
    console.log('⏳ Waiting for indexing to complete (much faster with sampled frames)...');

    // Clean up temp file after upload starts
    try {
      fs.unlinkSync(sampledFile);
      console.log('🗑️ Cleaned up temporary file');
    } catch (err) {
      console.warn('⚠️ Could not delete temp file:', err.message);
    }

    // Wait for task completion using SDK's built-in method
    const completedTask = await client.tasks.waitForDone(task.id, {
      callback: (task) => {
        console.log(`📊 Indexing status: ${task.status} (${((Date.now() - uploadStart) / 1000).toFixed(1)}s elapsed)`);
      },
    });

    if (completedTask.status !== 'ready') {
      throw new Error(`Indexing failed with status: ${completedTask.status}`);
    }

    const videoIdFromTask = completedTask.videoId;
    console.log(`✅ Indexing complete! Video ID: ${videoIdFromTask}`);

    // Verify video is accessible
    try {
      const videoInfo = await client.videos.get(videoIdFromTask);
      console.log(`📹 Video status: ${videoInfo.metadata?.duration}s duration`);
    } catch (err) {
      console.warn(`⚠️ Could not fetch video info: ${err.message}`);
    }

    const indexingTime = (Date.now() - uploadStart) / 1000;
    console.log(`⏱️ Total indexing time: ${indexingTime.toFixed(1)}s`);

    console.log('🔍 Extracting OCR text from video using Search API...');
    console.log(`📝 Using indexId: ${indexId}, videoId: ${videoIdFromTask}`);
    const ocrStart = Date.now();

    // In API v1.3, the text-in-video endpoint was removed
    // Use Search API with "visual" option (includes OCR)
    let allText = [];
    try {
      const searchResults = await client.search.query({
        indexId: indexId,
        queryText: "*",  // Wildcard to match all text
        searchOptions: ["visual"],  // "visual" includes OCR in SDK v1.1.0
        groupBy: "clip",
      });

      console.log(`📊 Found ${searchResults.data?.length || 0} text occurrences`);

      // Debug: Log first result structure
      if (searchResults.data && searchResults.data.length > 0) {
        console.log('📝 First result structure:', JSON.stringify(searchResults.data[0], null, 2));
      }

      // Extract unique text values from search results
      if (searchResults.data && Array.isArray(searchResults.data)) {
        for (const result of searchResults.data) {
          // Check different possible structures in search results
          if (result.value) {
            allText.push(result.value);
          } else if (result.metadata?.text) {
            allText.push(result.metadata.text);
          } else if (result.text) {
            allText.push(result.text);
          } else if (result.modules) {
            // Check modules for text data
            for (const module of result.modules) {
              if (module.type === 'text_in_video' && module.text) {
                allText.push(module.text);
              }
            }
          }
        }
      }
    } catch (error) {
      console.error(`❌ Search API error: ${error.message}`);
      console.error('Error details:', error.response?.data || error);
      throw error;
    }

    const ocrTime = (Date.now() - ocrStart) / 1000;
    console.log(`✅ OCR extraction complete in ${ocrTime.toFixed(1)}s`);

    // Deduplicate and join
    const uniqueTexts = [...new Set(allText)];
    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    console.log(`✅ Found ${uniqueTexts.length} unique text segments`);

    // Get video metadata for accurate cost calculation
    let videoDuration = 1200; // default 20 min
    try {
      const videoMeta = await client.videos.get(videoIdFromTask);
      videoDuration = videoMeta.metadata?.duration || 1200;
    } catch (err) {
      console.warn(`⚠️ Could not fetch video metadata: ${err.message}`);
    }
    const videoDurationMinutes = videoDuration / 60;
    const costEstimate = videoDurationMinutes * 0.0015; // $0.0015 per minute

    const totalTime = (Date.now() - startTime) / 1000;
    const downloadTime = (extractStart - downloadStart) / 1000;
    const extractTime = (uploadStart - extractStart) / 1000;

    console.log(`🎉 Twelve Labs OCR completed in ${totalTime.toFixed(1)}s | Cost: $${costEstimate.toFixed(4)}`);
    console.log(`⏱️ Time breakdown: Download ${downloadTime.toFixed(1)}s + Extract ${extractTime.toFixed(1)}s + Upload/Index ${indexingTime.toFixed(1)}s + OCR ${ocrTime.toFixed(1)}s`);
    console.log(`📊 Sampled at 0.1 FPS (same as Gemini) for fair comparison`);

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: 'twelve-labs-marengo-3.0-sampled',
      debug: {
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        downloadTimeSeconds: downloadTime,
        frameExtractionTimeSeconds: extractTime,
        indexingTimeSeconds: indexingTime,
        ocrExtractionTimeSeconds: ocrTime,
        totalTimeSeconds: totalTime,
        estimatedCost: costEstimate,
        videoDurationMinutes: videoDurationMinutes.toFixed(2),
        model: 'Marengo 3.0',
        samplingRate: '0.1 FPS (1 frame per 10 seconds)',
        approach: 'Download + ffmpeg frame extraction at 0.1 FPS + Twelve Labs indexing',
        twelveLabsVideoId: videoIdFromTask,
        indexId: indexId,
        performance: 'Frame-sampled like Gemini for fair comparison'
      }
    });

  } catch (error) {
    console.error('❌ Error with Twelve Labs OCR:', error);
    console.error('Error stack:', error.stack);

    if (error.message?.includes('401') || error.message?.includes('Unauthorized')) {
      return res.status(401).json({
        success: false,
        error: 'Twelve Labs API key invalid or expired. Keys expire every 2 months.',
        details: error.message,
      });
    }

    if (error.message?.includes('429') || error.message?.includes('rate limit')) {
      return res.status(429).json({
        success: false,
        error: 'Twelve Labs API rate limit exceeded',
      });
    }

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from YouTube video via Twelve Labs',
      details: error.stack,
    });
  }
};
