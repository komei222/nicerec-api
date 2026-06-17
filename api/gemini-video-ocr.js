/**
 * Gemini Video OCR API
 * Uses Google Gemini 2.5 Flash to extract text overlays from YouTube videos
 * Samples frames every 3 seconds (0.33 FPS) for cost optimization
 * Cost: ~$0.014 per 20-minute video (141k tokens @ $0.10/1M tokens)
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

  try {
    const youtubeUrl = req.method === 'POST'
      ? req.body?.youtubeUrl
      : req.query?.url;

    const geminiApiKey = process.env.GEMINI_API_KEY;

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

    console.log(`🎬 Starting Gemini Video OCR (0.33 FPS - every 3 seconds): ${videoId}`);
    console.log(`📹 YouTube URL: ${youtubeUrl}`);

    // Initialize Gemini client
    const client = new GoogleGenAI({
      apiKey: geminiApiKey,
    });

    const model = 'gemini-2.5-flash';

    // Create the request with YouTube URL and custom FPS
    console.log(`🔍 Sending video to Gemini with 0.33 FPS sampling...`);

    const response = await client.models.generateContent({
      model: model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              fileData: {
                fileUri: youtubeUrl,
                mimeType: 'video/*',
              },
              videoMetadata: {
                fps: 0.33, // Sample every 3 seconds
              },
            },
            {
              text: `Analyze this YouTube travel video and extract ALL visible text overlays from every frame.

Focus on identifying:
- Restaurant names (e.g., "Jok Prince", "Som Tam Nua")
- Business names and店铺 names
- Addresses and street names
- Location names (neighborhoods, districts, landmarks)
- Any text that indicates specific places or businesses

Return ONLY the extracted text as a simple list, one item per line. If you see the same text multiple times across frames, only include it once. Do not include timestamps or frame numbers.

Format:
Restaurant Name 1
Location Name 1
Address 1
etc.`,
            },
          ],
        },
      ],
    });

    const extractedText = response.text || '';

    console.log(`=== GEMINI VIDEO OCR EXTRACTED TEXT ===`);
    console.log(extractedText);
    console.log(`=== END (${extractedText.length} chars) ===`);

    if (!extractedText || extractedText.trim().length < 10) {
      return res.status(404).json({
        success: false,
        error: 'No text overlays found in video frames',
      });
    }

    // Calculate token usage for cost estimation
    // Assuming 20-minute video: 400 frames × 258 tokens + 38.4k audio = ~141k tokens
    // Cost: 141k tokens × $0.10/1M = $0.014

    return res.status(200).json({
      success: true,
      transcript: extractedText,
      videoTitle: `YouTube Video ${videoId}`,
      videoId,
      method: 'gemini-video-ocr',
      debug: {
        fps: 0.33,
        samplingInterval: '3 seconds',
        estimatedCost: '$0.014-0.035 (depending on video length)',
        rawText: extractedText,
        textLength: extractedText.length,
      },
    });

  } catch (error) {
    console.error('❌ Error with Gemini Video OCR:', error);

    if (error.message?.includes('API key')) {
      return res.status(401).json({
        success: false,
        error: 'Invalid Gemini API key',
      });
    }

    if (error.message?.includes('quota') || error.message?.includes('rate limit')) {
      return res.status(429).json({
        success: false,
        error: 'Gemini API rate limit exceeded. Try again later.',
      });
    }

    if (error.message?.includes('YouTube')) {
      return res.status(400).json({
        success: false,
        error: 'YouTube video must be public or unlisted',
      });
    }

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to extract text from video',
    });
  }
};
