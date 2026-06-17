/**
 * Direct YouTube URL OCR with Gemini Vision (PROVEN OPTIMAL)
 * Simple single-request approach - research validated this is best
 * Cost: ~$0.0002 per video (single API call)
 * Time: 10-20 seconds regardless of video length
 * Method: Single request, 0.1 FPS, gemini-2.5-flash
 *
 * Performance History:
 * ✅ Sequential 0.1 FPS: 15.2s (WINNER)
 * ❌ Research-optimized: 53.4s (slower due to API variability)
 * ❌ Parallel chunks: 103.3s (violates Google best practice)
 * ❌ 0.2 FPS: 122.7s (non-linear overhead)
 */

const { GoogleGenAI } = require('@google/genai');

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

    console.log(`🎬 Starting optimized YouTube OCR for video: ${videoId}`);
    console.log(`📺 YouTube URL: ${youtubeUrl}`);

    // Check if API key exists
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('Gemini API key not configured');
    }

    // Initialize Google GenAI SDK
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

    console.log('🧪 TESTING Gemini 3 Flash Preview: Single request @ 0.1 FPS');
    const ocrStart = Date.now();

    // Optimized prompt focusing on location information
    const contents = [
      {
        role: 'user',
        parts: [
          {
            fileData: {
              fileUri: youtubeUrl,
              mimeType: 'video/*',
            },
            videoMetadata: {
              fps: 0.1,  // 1 frame every 10 seconds - optimal balance
            }
          },
          {
            text: `Extract ALL visible text from this video, focusing on location information:

PRIORITY (most important):
- Restaurant and business names
- City names, neighborhood names, area names
- Street names and addresses
- Store signs and building names

ALSO EXTRACT:
- Text overlays and captions
- Any other visible text

Return a comma-separated list of ONLY the text you see. If no text is visible, return: "no text found"`
          },
        ],
      },
    ];

    const response = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents,
    });

    const ocrTime = (Date.now() - ocrStart) / 1000;
    console.log(`✅ Gemini response received in ${ocrTime.toFixed(1)}s`);

    // Parse response
    const responseText = response.text ? response.text.trim() : '';
    console.log(`📄 Response: "${responseText.substring(0, 200)}${responseText.length > 200 ? '...' : ''}"`);

    if (!responseText || responseText.toLowerCase().includes('no text found')) {
      return res.status(404).json({
        success: false,
        error: 'No text found in video',
        debug: {
          responseText: responseText,
          processingTime: ocrTime,
        }
      });
    }

    // Split by commas and clean up the text segments
    const textSegments = responseText
      .split(',')
      .map(t => t.trim())
      .filter(t =>
        t &&
        t.length > 2 &&
        !t.toLowerCase().includes('no text') &&
        !t.toLowerCase().includes('not found')
      );

    // Deduplicate
    const uniqueTexts = [...new Set(textSegments)];
    const fullTranscript = uniqueTexts.join(' ').replace(/\s+/g, ' ').trim();

    console.log(`✅ Found ${uniqueTexts.length} unique text segments`);

    // Calculate performance metrics
    const totalTime = (Date.now() - startTime) / 1000;
    const costEstimate = 0.0002; // Single API call to Gemini 2.5 Flash

    console.log(`🎉 Optimized OCR completed in ${totalTime.toFixed(1)}s | Cost: $${costEstimate.toFixed(4)}`);

    return res.status(200).json({
      success: true,
      transcript: fullTranscript,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: 'optimized-single-request',
      debug: {
        uniqueTextSegments: uniqueTexts.length,
        totalChars: fullTranscript.length,
        processingTimeSeconds: ocrTime,
        totalTimeSeconds: totalTime,
        estimatedCost: costEstimate,
        model: 'gemini-3-flash-preview',
        approach: 'TEST: Single request @ 0.1 FPS with Gemini 3 Flash Preview',
        samplingDetails: 'Testing if Gemini 3 Flash Preview is faster than 2.5 Flash'
      }
    });

  } catch (error) {
    console.error('❌ Error with optimized YouTube OCR:', error);
    console.error('Error stack:', error.stack);

    if (error.message?.includes('404')) {
      return res.status(500).json({
        success: false,
        error: 'Gemini model not found. This may be an API configuration issue.',
        details: error.message,
      });
    }

    if (error.response?.status === 429 || error.message?.includes('429')) {
      return res.status(429).json({
        success: false,
        error: 'Gemini API rate limit exceeded',
      });
    }

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from YouTube video',
      details: error.stack,
    });
  }
};
