# NiceRec API

Backend API for NiceRec app - extracts YouTube video transcripts.

## What This Does

Provides a serverless API endpoint that:
- Takes a YouTube URL
- Extracts the video transcript/captions
- Returns the text to your app

## API Endpoint

**POST/GET** `/api/transcript`

### Request

**Query parameter:**
```
GET /api/transcript?url=https://youtube.com/watch?v=VIDEO_ID
```

**Or JSON body:**
```json
POST /api/transcript
{
  "youtubeUrl": "https://youtube.com/watch?v=VIDEO_ID"
}
```

### Response

**Success:**
```json
{
  "success": true,
  "transcript": "Full video transcript text...",
  "videoTitle": "YouTube Video abc123",
  "videoId": "abc123",
  "segmentCount": 150
}
```

**Error:**
```json
{
  "success": false,
  "error": "Error message"
}
```

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```

2. Install Vercel CLI:
   ```bash
   npm install -g vercel
   ```

3. Run locally:
   ```bash
   vercel dev
   ```

4. Test at: http://localhost:3000/api/transcript?url=YOUTUBE_URL

## Deploy to Vercel

1. Login to Vercel:
   ```bash
   vercel login
   ```

2. Deploy:
   ```bash
   vercel --prod
   ```

3. Copy the production URL (e.g., `https://nicerec-api.vercel.app`)

4. Use in your app: `https://your-url.vercel.app/api/transcript`

## Notes

- Free tier allows 100GB bandwidth/month
- Transcripts only work for videos with captions/subtitles
- Some videos may block transcript extraction
