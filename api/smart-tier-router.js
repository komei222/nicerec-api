/**
 * Smart Tier Router - Intelligent tier selection based on results
 *
 * Logic:
 * - If Tier 1 finds ≥5 specific locations → Skip Tier 2, go to Tier 3
 * - If Tier 1 finds <5 specific locations → Run Tier 2, then Tier 3
 *
 * This endpoint acts as a router that the client calls instead of individual tier endpoints.
 */

const axios = require('axios');

// CORS headers
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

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

    if (!youtubeUrl) {
      return res.status(400).json({
        success: false,
        error: 'YouTube URL is required',
      });
    }

    console.log(`🎯 SMART ROUTER: Processing ${youtubeUrl}`);
    console.log(`📋 Rule: Skip Tier 2 if Tier 1 finds ≥5 specific locations`);

    // Mock response structure - in reality, this would come from your actual Tier 1 processing
    // For now, return routing decision based on tier1SpecificCount parameter
    const tier1SpecificCount = parseInt(req.query?.tier1SpecificCount || req.body?.tier1SpecificCount || '0');

    console.log(`📊 Tier 1 specific locations: ${tier1SpecificCount}`);

    let shouldRunTier2 = true;
    let skipReason = null;

    if (tier1SpecificCount >= 5) {
      shouldRunTier2 = false;
      skipReason = `Tier 1 found ${tier1SpecificCount} specific locations (≥5 threshold)`;
      console.log(`✅ SKIPPING Tier 2: ${skipReason}`);
    } else {
      console.log(`🔄 RUNNING Tier 2: Tier 1 only found ${tier1SpecificCount} specific locations (<5 threshold)`);
    }

    const totalTime = (Date.now() - startTime) / 1000;

    return res.status(200).json({
      success: true,
      routing: {
        tier1SpecificCount,
        shouldRunTier2,
        skipReason,
        logic: 'Skip Tier 2 if Tier 1 finds ≥5 specific locations',
      },
      recommendation: shouldRunTier2
        ? 'Call /api/custom-frame-ocr for Tier 2 OCR'
        : 'Skip Tier 2, proceed directly to Tier 3 (Supadata)',
      debug: {
        processingTimeSeconds: totalTime,
      }
    });

  } catch (error) {
    console.error('❌ Error with smart tier router:', error);

    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to route tier processing',
      details: error.stack,
    });
  }
};
