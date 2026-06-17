/**
 * YouTube Video Info API
 * Uses YouTube Innertube API (no key required) with Data API v3 fallback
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

// Parse ISO 8601 duration (PT15M33S) to minutes
function parseDuration(duration) {
  const match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
  if (!match) return 0;
  const hours = match[1] ? parseInt(match[1]) : 0;
  const minutes = match[2] ? parseInt(match[2]) : 0;
  const seconds = match[3] ? parseInt(match[3]) : 0;
  return hours * 60 + minutes + Math.ceil(seconds / 60);
}

// Parse "MM:SS" or "HH:MM:SS" duration text to minutes
function parseDurationText(text) {
  if (!text) return 0;
  const parts = text.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 60 + parts[1] + Math.ceil(parts[2] / 60);
  if (parts.length === 2) return parts[0] + Math.ceil(parts[1] / 60);
  return 0;
}

// Fetch video info via YouTube Innertube API (no API key required)
async function fetchViaInnertube(videoId) {
  const response = await axios.post('https://www.youtube.com/youtubei/v1/player', {
    videoId,
    context: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20240101.00.00',
        hl: 'en',
      },
    },
  }, {
    headers: { 'Content-Type': 'application/json' },
    timeout: 10000,
  });

  const data = response.data;
  const details = data.videoDetails;
  const microformat = data.microformat?.playerMicroformatRenderer;

  if (!details) {
    throw new Error('No video details in Innertube response');
  }

  return {
    success: true,
    videoId,
    title: details.title,
    description: microformat?.description?.simpleText || details.shortDescription || '',
    channelTitle: details.author,
    publishedAt: microformat?.publishDate || null,
    thumbnails: details.thumbnail,
    duration: `PT${Math.floor(details.lengthSeconds / 60)}M${details.lengthSeconds % 60}S`,
    durationMinutes: Math.ceil(parseInt(details.lengthSeconds) / 60),
  };
}

// Fetch video info via YouTube Data API v3 (requires API key)
async function fetchViaDataApi(videoId, apiKey) {
  const response = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
    params: {
      part: 'snippet,contentDetails',
      id: videoId,
      key: apiKey,
    },
    timeout: 10000,
  });

  if (!response.data.items || response.data.items.length === 0) {
    throw new Error('Video not found');
  }

  const video = response.data.items[0];
  const snippet = video.snippet;
  const contentDetails = video.contentDetails;

  return {
    success: true,
    videoId,
    title: snippet.title,
    description: snippet.description,
    channelTitle: snippet.channelTitle,
    publishedAt: snippet.publishedAt,
    thumbnails: snippet.thumbnails,
    duration: contentDetails.duration,
    durationMinutes: parseDuration(contentDetails.duration),
  };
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

    console.log(`Fetching video info for: ${videoId}`);

    // Try Innertube first (free, no quota limits)
    try {
      const result = await fetchViaInnertube(videoId);
      console.log(`[Innertube] Success: "${result.title}" (${result.description.length} chars)`);
      return res.status(200).json(result);
    } catch (innertubeError) {
      console.log(`[Innertube] Failed: ${innertubeError.message}, trying Data API...`);
    }

    // Fallback to Data API v3
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) {
      return res.status(500).json({
        success: false,
        error: 'Both Innertube and Data API failed (no API key configured)',
      });
    }

    try {
      const result = await fetchViaDataApi(videoId, apiKey);
      console.log(`[Data API] Success: "${result.title}" (${result.description.length} chars)`);
      return res.status(200).json(result);
    } catch (dataApiError) {
      console.error(`[Data API] Failed: ${dataApiError.message}`);

      if (dataApiError.response?.status === 403) {
        return res.status(403).json({
          success: false,
          error: 'YouTube API quota exceeded or API key invalid',
        });
      }

      if (dataApiError.response?.status === 404) {
        return res.status(404).json({
          success: false,
          error: 'Video not found or is private',
        });
      }

      throw dataApiError;
    }

  } catch (error) {
    console.error('Error fetching video info:', error.message);
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch video info',
    });
  }
};
