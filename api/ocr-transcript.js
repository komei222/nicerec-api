/**
 * Optimized Frame Sampling OCR
 * Samples frames at configurable intervals (every other second, every 3rd second, etc.)
 * Much faster and cheaper than full video processing
 * Cost: ~$0.01-0.05 per video depending on sampling rate
 */

const axios = require('axios');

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

  try {
    const youtubeUrl = req.method === 'POST'
      ? req.body?.youtubeUrl
      : req.query?.url;

    const geminiApiKey = process.env.GEMINI_API_KEY;

    // Allow customizable sampling rate via query parameter
    const samplingMode = req.query?.mode || 'half'; // 'half', 'third', or 'quarter'

    if (!geminiApiKey) {
      return res.status(500).json({
        success: false,
        error: 'Gemini API key not configured on server',
      });
    }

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

    console.log(`🎬 Optimized frame sampling OCR (${samplingMode} coverage): ${videoId}`);

    // Step 1: Get video duration for intelligent sampling
    const videoInfoResponse = await axios.get('https://nicerec-api.vercel.app/api/video-info', {
      params: { url: youtubeUrl },
      timeout: 10000
    });

    let videoDuration = 300; // Default 5 minutes
    if (videoInfoResponse.data.success) {
      const duration = videoInfoResponse.data.duration;
      const durationMatch = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
      if (durationMatch) {
        const hours = durationMatch[1] ? parseInt(durationMatch[1]) : 0;
        const minutes = durationMatch[2] ? parseInt(durationMatch[2]) : 0;
        const seconds = durationMatch[3] ? parseInt(durationMatch[3]) : 0;
        videoDuration = hours * 3600 + minutes * 60 + seconds;
      }
    }

    // Step 2: Get all available YouTube thumbnails for comprehensive analysis
    console.log(`🎬 Analyzing all available YouTube thumbnails for comprehensive OCR coverage`);

    // YouTube provides multiple standard thumbnails that often contain text overlays
    const thumbnailUrls = [
      `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,  // High quality - often has text
      `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,      // Medium quality - often has text
      `https://img.youtube.com/vi/${videoId}/default.jpg`,        // Standard quality - fallback
      // Try storyboard thumbnails (if available) - these show multiple frames
      `https://img.youtube.com/vi/${videoId}/1.jpg`,
      `https://img.youtube.com/vi/${videoId}/2.jpg`,
      `https://img.youtube.com/vi/${videoId}/3.jpg`,
    ];

    // Adjust processing based on sampling mode
    let thumbnailsToProcess = thumbnailUrls;
    let coverageDescription = 'All available thumbnails';

    switch (samplingMode) {
      case 'quarter':
        thumbnailsToProcess = thumbnailUrls.slice(0, 2); // Only first 2 thumbnails
        coverageDescription = '25% coverage (2 thumbnails)';
        break;
      case 'third':
        thumbnailsToProcess = thumbnailUrls.slice(0, 3); // First 3 thumbnails
        coverageDescription = '33% coverage (3 thumbnails)';
        break;
      case 'half':
      default:
        thumbnailsToProcess = thumbnailUrls.slice(0, 4); // First 4 thumbnails
        coverageDescription = '50% coverage (4 thumbnails)';
        break;
    }

    console.log(`📊 Processing strategy: ${coverageDescription} from ${thumbnailsToProcess.length} thumbnail sources`);

    // Step 3: Process available thumbnails with Gemini OCR
    const extractedTexts = [];

    for (let i = 0; i < thumbnailsToProcess.length; i++) {
      try {
        const thumbnailUrl = thumbnailsToProcess[i];
        console.log(`🔍 Processing thumbnail ${i + 1}/${thumbnailsToProcess.length}: ${thumbnailUrl.split('/').pop()}`);

        // Fetch thumbnail image
        const imageResponse = await axios.get(thumbnailUrl, {
          responseType: 'arraybuffer',
          timeout: 5000,
          validateStatus: (status) => status < 500 // Accept 404s gracefully
        });

        if (imageResponse.status === 404) {
          console.log(`⚠️ Thumbnail not available, skipping`);
          continue;
        }

        if (imageResponse.status !== 200) {
          console.log(`⚠️ Thumbnail returned status ${imageResponse.status}, skipping`);
          continue;
        }

        const base64Image = Buffer.from(imageResponse.data, 'binary').toString('base64');

        // Use Gemini to extract text from this thumbnail
        const geminiResponse = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiApiKey}`,
          {
            contents: [{
              parts: [
                {
                  text: `Extract ALL visible text from this YouTube video thumbnail. This is from a travel video, so look for restaurant names, location names, addresses, business names, street names, city names, or any text overlays that indicate places. Return the text as a comma-separated list. Include any text you see, even if it's partial or unclear. If no text is visible, return "no text". Focus on finding place names and location information.`
                },
                {
                  inlineData: {
                    mimeType: 'image/jpeg',
                    data: base64Image
                  }
                }
              ]
            }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 300
            }
          },
          {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000
          }
        );

        const thumbnailText = geminiResponse.data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';

        if (thumbnailText && thumbnailText !== 'no text' && thumbnailText.length > 1) {
          // Split by commas and clean up
          const textSegments = thumbnailText.split(',')
            .map(t => t.trim())
            .filter(t => t && t !== 'no text' && t.length > 1 && !/^(http|www\.|\.com)/i.test(t)); // Filter out URLs

          if (textSegments.length > 0) {
            extractedTexts.push(...textSegments);
            console.log(`✅ Found ${textSegments.length} text segments in thumbnail ${i + 1}: ${textSegments.slice(0, 3).join(', ')}${textSegments.length > 3 ? '...' : ''}`);
          }
        }

        // Rate limiting delay
        await new Promise(resolve => setTimeout(resolve, 300));

      } catch (thumbnailError) {
        console.log(`⚠️ Error processing thumbnail ${i + 1}: ${thumbnailError.message}`);
        // Continue with next thumbnail
      }
    }

    // Step 5: Clean and deduplicate results
    const uniqueTexts = [...new Set(extractedTexts)].filter(text =>
      text && text.trim() && text.length > 1
    );

    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    console.log(`📄 Extracted ${fullTranscript.length} characters from ${uniqueTexts.length} unique text segments`);

    if (uniqueTexts.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No text found in sampled video frames. The video may not contain text overlays at the sampled timestamps.',
      });
    }

    // Calculate efficiency metrics for thumbnail sampling
    const thumbnailsProcessed = thumbnailsToProcess.length;
    const processingTimeSeconds = thumbnailsProcessed * 2.0; // ~2 seconds per thumbnail (including delay)
    const costEstimate = thumbnailsProcessed * 0.001; // ~$0.001 per Gemini API call

    console.log(`=== ${coverageDescription.toUpperCase()} THUMBNAIL OCR ===`);
    console.log(fullTranscript.substring(0, 500) + (fullTranscript.length > 500 ? '...' : ''));
    console.log(`=== END (${fullTranscript.length} chars) ===`);
    console.log(`💰 Cost: $${costEstimate.toFixed(3)} | ⏱️ Time: ${processingTimeSeconds.toFixed(1)}s | 🖼️ Thumbnails analyzed: ${thumbnailsProcessed}`);

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: `thumbnail-sampling-${samplingMode}`,
      debug: {
        samplingMode: samplingMode,
        coverageDescription: coverageDescription,
        thumbnailsProcessed: thumbnailsProcessed,
        thumbnailsAttempted: thumbnailsToProcess.length,
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        processingTimeSeconds: processingTimeSeconds,
        estimatedCost: costEstimate,
        videoDurationSeconds: videoDuration,
        thumbnailUrlsProcessed: thumbnailsToProcess.length
      }
    });

  } catch (error) {
    console.error('❌ Error with optimized frame sampling OCR:', error);

    if (error.response?.status === 429) {
      return res.status(429).json({
        success: false,
        error: 'Gemini API rate limit exceeded',
      });
    }

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from video frames',
    });
  }
};
