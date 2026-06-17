const express = require('express');
const cors = require('cors');
const customFrameOCR = require('./api/custom-frame-ocr');
const geminiParallelOCR = require('./api/gemini-parallel-ocr');
const twelveLabsOCR = require('./api/twelve-labs-ocr');
const hybridParallelOCR = require('./api/hybrid-parallel-ocr');
const smartTierRouter = require('./api/smart-tier-router');
const videoInfo = require('./api/video-info');
const supadataTranscript = require('./api/supadata-transcript');
const ytDlpCaptions = require('./api/yt-dlp-captions');
const storyboardOCR = require('./api/storyboard-ocr');
const fastOCR = require('./api/fast-ocr');

const app = express();
const port = process.env.PORT || 8080;

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Routes
app.get('/api/video-info', videoInfo);
app.get('/api/supadata-transcript', supadataTranscript);
app.get('/api/yt-dlp-captions', ytDlpCaptions);
app.get('/api/custom-frame-ocr', customFrameOCR);
app.get('/api/gemini-parallel-ocr', geminiParallelOCR);
app.get('/api/twelve-labs-ocr', twelveLabsOCR);
app.get('/api/hybrid-parallel-ocr', hybridParallelOCR);
app.get('/api/storyboard-ocr', storyboardOCR);
app.get('/api/fast-ocr', fastOCR);

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'NiceRec API is running',
    endpoints: {
      'GET /api/video-info?url=YOUTUBE_URL': 'Get video metadata',
      'GET /api/supadata-transcript?url=YOUTUBE_URL': 'Get transcript from captions (legacy)',
      'GET /api/yt-dlp-captions?url=YOUTUBE_URL': 'Get transcript via yt-dlp (free)',
      'GET /api/custom-frame-ocr?url=YOUTUBE_URL': 'Extract text via Gemini (fast, $0.0002, 16-20s)',
      'GET /api/gemini-parallel-ocr?url=YOUTUBE_URL&chunks=2': 'Extract text via PARALLEL Gemini (2x faster, $0.0002, 8-10s)',
      'GET /api/twelve-labs-ocr?url=YOUTUBE_URL': 'Extract text via Twelve Labs (NOT WORKING, $0.03)',
      'GET /api/hybrid-parallel-ocr?url=YOUTUBE_URL': 'HYBRID: Different APIs per chunk (NOT WORKING, $0.015)',
      'GET /api/storyboard-ocr?url=YOUTUBE_URL': 'OCR via YouTube thumbnails (not recommended)',
      'GET /api/fast-ocr?url=YOUTUBE_URL': 'FAST: Low-res download + FFmpeg + Gemini Vision (<30s, $0.01)'
    }
  });
});

app.listen(port, () => {
  console.log(`NiceRec API running on port ${port}`);
});