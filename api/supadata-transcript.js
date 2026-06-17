/**
 * Supadata Transcript API
 * Uses Supadata API to extract YouTube transcripts (native mode = captions only)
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
 * Check if a transcript segment overlaps with Tier 2 OCR frame windows
 * DISABLED: This was filtering 40% of segments to avoid duplicate text with OCR,
 * but it was causing timestamps to be wrong/missing. Keeping all segments now.
 */
function shouldExcludeSegment(offsetMs, durationMs) {
  // Disabled - keep all segments for accurate timestamps
  return false;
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

    const supadataApiKey = process.env.SUPADATA_API_KEY;

    if (!supadataApiKey) {
      return res.status(500).json({
        success: false,
        error: 'Supadata API key not configured on server',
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

    console.log(`Fetching transcript for video: ${videoId}`);

    // Try native mode first (fast ~1-2s) - returns existing captions if available
    let response;
    try {
      console.log('Trying native mode first (fast)...');
      response = await axios.get('https://api.supadata.ai/v1/transcript', {
        params: {
          url: youtubeUrl,
          mode: 'native',
        },
        headers: {
          'x-api-key': supadataApiKey,
        },
        timeout: 15000, // Short timeout for native mode
      });

      const hasContent = response.data?.content?.length > 0;
      console.log(`Native mode: ${hasContent ? `found ${response.data.content.length} segments` : 'empty'}`);

      // If native mode returned empty, fall back to auto mode
      if (!hasContent && response.status !== 202) {
        console.log('Native mode empty, falling back to auto mode (AI transcription)...');
        response = await axios.get('https://api.supadata.ai/v1/transcript', {
          params: {
            url: youtubeUrl,
            mode: 'auto',
          },
          headers: {
            'x-api-key': supadataApiKey,
          },
          timeout: 120000, // Longer timeout for AI transcription
        });
      }
    } catch (nativeError) {
      // If native mode fails, try auto mode
      console.log('Native mode failed, trying auto mode:', nativeError.message);
      response = await axios.get('https://api.supadata.ai/v1/transcript', {
        params: {
          url: youtubeUrl,
          mode: 'auto',
        },
        headers: {
          'x-api-key': supadataApiKey,
        },
        timeout: 120000,
      });
    }

    console.log('Supadata API response status:', response.status);

    // Handle async job response (HTTP 202)
    if (response.status === 202 && response.data.jobId) {
      const jobId = response.data.jobId;
      console.log(`Received job ID: ${jobId}, polling for results...`);

      // Poll for results (max 60 seconds)
      let attempts = 0;
      const maxAttempts = 12; // 12 attempts * 5 seconds = 60 seconds max

      while (attempts < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 5000)); // Wait 5 seconds
        attempts++;

        const jobResponse = await axios.get(`https://api.supadata.ai/v1/transcript/${jobId}`, {
          headers: {
            'x-api-key': supadataApiKey,
          },
        });

        if (jobResponse.data.status === 'completed' && jobResponse.data.content) {
          console.log(`Transcript ready after ${attempts} attempts`);

          // Filter out segments that overlap with Tier 2 OCR frames
          const totalSegments = jobResponse.data.content.length;
          const filteredContent = jobResponse.data.content.filter(segment => {
            // Skip segments without timestamp data
            if (segment.offset === undefined || segment.duration === undefined) {
              return true;
            }
            return !shouldExcludeSegment(segment.offset, segment.duration);
          });

          const excludedSegments = totalSegments - filteredContent.length;
          const exclusionPercentage = ((excludedSegments / totalSegments) * 100).toFixed(1);

          console.log(`📊 Filtered ${excludedSegments}/${totalSegments} segments (${exclusionPercentage}%) overlapping with Tier 2 OCR frames`);

          // Extract text with timestamps from filtered content array
          // Format: [MM:SS] caption text
          const transcript = filteredContent
            .map(segment => {
              if (segment.offset !== undefined) {
                const timestamp = formatTimestamp(segment.offset);
                return `[${timestamp}] ${segment.text}`;
              }
              return segment.text;
            })
            .join('\n')
            .trim();

          return res.status(200).json({
            success: true,
            transcript: transcript,
            videoTitle: jobResponse.data.title || `YouTube Video ${videoId}`,
            videoId,
            optimization: {
              totalSegments,
              filteredSegments: filteredContent.length,
              excludedSegments,
              exclusionPercentage: parseFloat(exclusionPercentage),
              reason: 'Excluded segments overlapping with Tier 2 OCR frames (±2s)',
            },
          });
        } else if (jobResponse.data.status === 'failed') {
          return res.status(500).json({
            success: false,
            error: jobResponse.data.error || 'Transcript extraction failed',
          });
        }

        console.log(`Attempt ${attempts}/${maxAttempts}: Job still processing...`);
      }

      return res.status(408).json({
        success: false,
        error: 'Transcript extraction timed out. Please try again.',
      });
    }

    // Handle direct response (HTTP 200)
    if (response.data && response.data.content && Array.isArray(response.data.content)) {
      // Filter out segments that overlap with Tier 2 OCR frames
      const totalSegments = response.data.content.length;
      const filteredContent = response.data.content.filter(segment => {
        // Skip segments without timestamp data
        if (segment.offset === undefined || segment.duration === undefined) {
          return true;
        }
        return !shouldExcludeSegment(segment.offset, segment.duration);
      });

      const excludedSegments = totalSegments - filteredContent.length;
      const exclusionPercentage = ((excludedSegments / totalSegments) * 100).toFixed(1);

      console.log(`📊 Filtered ${excludedSegments}/${totalSegments} segments (${exclusionPercentage}%) overlapping with Tier 2 OCR frames`);

      // Extract text with timestamps from filtered content array
      // Format: [MM:SS] caption text
      const transcript = filteredContent
        .map(segment => {
          if (segment.offset !== undefined) {
            const timestamp = formatTimestamp(segment.offset);
            return `[${timestamp}] ${segment.text}`;
          }
          return segment.text;
        })
        .join('\n')
        .trim();

      console.log(`Successfully extracted transcript (${transcript.length} characters, ${filteredContent.length} segments)`);

      return res.status(200).json({
        success: true,
        transcript: transcript,
        videoTitle: response.data.title || `YouTube Video ${videoId}`,
        videoId,
        optimization: {
          totalSegments,
          filteredSegments: filteredContent.length,
          excludedSegments,
          exclusionPercentage: parseFloat(exclusionPercentage),
          reason: 'Excluded segments overlapping with Tier 2 OCR frames (±2s)',
        },
      });
    }

    // No transcript available
    return res.status(404).json({
      success: false,
      error: 'No transcript available for this video',
    });

  } catch (error) {
    console.error('Error fetching transcript:', error);

    if (error.response?.status === 402) {
      return res.status(402).json({
        success: false,
        error: 'Supadata API quota exceeded or payment required',
      });
    }

    if (error.response?.status === 404) {
      return res.status(404).json({
        success: false,
        error: 'Video not found or no transcript available',
      });
    }

    if (error.code === 'ECONNABORTED') {
      return res.status(408).json({
        success: false,
        error: 'Request timed out. Please try again.',
      });
    }

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch transcript',
    });
  }
};
