/**
 * API Keys Controller
 * Handles external service API keys management
 * @module controllers/apiKeysController
 */

import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { User, PinAttempt } from '../models/index.js';
import { AuthenticatedRequest, ApiResponse } from '../types/index.js';
import { AppError } from '../middleware/errorHandler.js';
import { generatePinSessionToken, verifyPinSessionToken } from '../middleware/auth.js';
import { ApiKeyValidator } from '../services/ApiKeyValidator.js';
import { encrypt, decrypt, maskSensitiveData } from '../services/CryptoService.js';
import { generateAuthUrl, exchangeCodeForTokens } from '../services/GoogleDocsService.js';
import { config } from '../utils/config.js';
import { logger } from '../utils/logger.js';

const MAX_PIN_ATTEMPTS = 3;

/**
 * Verify PIN session token from request body.
 * Throws 403 if user has PIN configured but token is missing/invalid/expired.
 */
const requirePinSession = async (userId: string, pinSessionToken?: string): Promise<void> => {
  const user = await User.findById(userId).select('+pin');
  if (!user?.pin) return; // No PIN configured — no gate

  if (!pinSessionToken) {
    throw new AppError('PIN session required. Please verify your PIN first.', 403);
  }

  if (!verifyPinSessionToken(pinSessionToken, userId)) {
    throw new AppError('PIN session expired or invalid. Please verify your PIN again.', 403);
  }
};

/**
 * Get client IP address from request
 * For local Docker setup: use socket IP directly (X-Forwarded-For can be spoofed by VPN/extensions)
 * For production with nginx: would use X-Real-IP or trusted X-Forwarded-For
 */
const getClientIp = (req: AuthenticatedRequest): string => {
  // In Docker local setup, use socket address directly
  // X-Forwarded-For headers can be injected by VPN clients/browser extensions
  const socketIp = req.socket?.remoteAddress || req.ip || 'unknown';

  // Clean up IPv6-mapped IPv4 addresses (::ffff:172.18.0.1 -> 172.18.0.1)
  const cleanIp = socketIp.replace(/^::ffff:/, '');

  // Log for debugging
  logger.debug(`Client IP detection - socket: ${cleanIp}, x-forwarded-for: ${req.headers['x-forwarded-for']}`);

  return cleanIp;
};

/**
 * Check if IP is blocked for PIN attempts
 */
const isIpBlocked = async (ip: string, userId: string): Promise<boolean> => {
  const attempt = await PinAttempt.findOne({ ip, userId });
  return attempt?.isBlocked || false;
};

/**
 * Record failed PIN attempt and check if should block
 */
const recordFailedPinAttempt = async (ip: string, userId: string): Promise<{ blocked: boolean; attempts: number }> => {
  const attempt = await PinAttempt.findOneAndUpdate(
    { ip, userId },
    {
      $inc: { attempts: 1 },
      $set: { lastAttempt: new Date() },
    },
    { upsert: true, new: true }
  );

  if (attempt.attempts >= MAX_PIN_ATTEMPTS && !attempt.isBlocked) {
    await PinAttempt.findByIdAndUpdate(attempt._id, { isBlocked: true });
    logger.error(`🚨 BRUTE FORCE ALERT: IP ${ip} blocked after ${attempt.attempts} failed PIN attempts for user ${userId}`);
    return { blocked: true, attempts: attempt.attempts };
  }

  if (attempt.attempts >= 3) {
    logger.warn(`⚠️ Suspicious activity: IP ${ip} has ${attempt.attempts} failed PIN attempts for user ${userId}`);
  }

  return { blocked: false, attempts: attempt.attempts };
};

/**
 * Reset PIN attempts on successful verification
 */
const resetPinAttempts = async (ip: string, userId: string): Promise<void> => {
  await PinAttempt.findOneAndUpdate(
    { ip, userId },
    { attempts: 0 }
  );
};

/**
 * Verify PIN before allowing API key changes
 * POST /api/settings/api-keys/verify-pin
 */
export const verifyPin = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { pin } = req.body;
    const clientIp = getClientIp(req);

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    // Check if IP is blocked
    if (await isIpBlocked(clientIp, userId)) {
      logger.warn(`🚫 Blocked IP ${clientIp} attempted PIN verification for user ${userId}`);
      res.status(403).json({
        success: false,
        error: 'Access denied. Too many failed attempts from this IP address.',
        isBlocked: true,
      });
      return;
    }

    if (!pin) {
      throw new AppError('PIN is required', 400);
    }

    const user = await User.findById(userId).select('+pin');
    if (!user) {
      throw new AppError('User not found', 404);
    }

    if (!user.pin) {
      throw new AppError('PIN not configured. Please set up PIN in Account settings.', 400);
    }

    const isPinValid = await user.comparePin(pin);

    if (!isPinValid) {
      const { blocked, attempts } = await recordFailedPinAttempt(clientIp, userId);
      const remaining = MAX_PIN_ATTEMPTS - attempts;

      if (blocked) {
        res.status(403).json({
          success: false,
          error: 'Too many failed attempts. This IP is now blocked from changing API keys.',
          isBlocked: true,
        });
      } else {
        res.status(403).json({
          success: false,
          error: `Invalid PIN. ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining.`,
          attemptsRemaining: remaining,
        });
      }
      return;
    }

    // Success - reset attempts and generate session token
    await resetPinAttempts(clientIp, userId);

    const pinSessionToken = generatePinSessionToken(userId);

    res.json({
      success: true,
      message: 'PIN verified',
      data: { pinSessionToken },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Verify PIN error', { error });
      res.status(500).json({ success: false, error: 'Failed to verify PIN' });
    }
  }
};

/**
 * Get masked API keys for display
 * GET /api/settings/api-keys/masked
 */
export const getMaskedApiKeys = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    const user = await User.findById(userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Decrypt and mask API keys for display
    const openRouterKey = user.apiKeys?.openRouter?.apiKey
      ? decrypt(user.apiKeys.openRouter.apiKey)
      : '';
    const supabaseUrl = user.apiKeys?.supabase?.url || '';
    const supabaseKey = user.apiKeys?.supabase?.secretKey
      ? decrypt(user.apiKeys.supabase.secretKey)
      : '';
    const firecrawlKey = user.apiKeys?.firecrawl?.apiKey
      ? decrypt(user.apiKeys.firecrawl.apiKey)
      : '';
    const googleKey = user.apiKeys?.google?.apiKey
      ? decrypt(user.apiKeys.google.apiKey)
      : '';

    res.json({
      success: true,
      data: {
        openRouter: {
          maskedKey: openRouterKey ? maskSensitiveData(openRouterKey) : '',
          isConfigured: !!openRouterKey,
          isValid: user.apiKeys?.openRouter?.isValid || false,
          lastChecked: user.apiKeys?.openRouter?.lastChecked,
        },
        supabase: {
          url: supabaseUrl, // URL is not masked
          maskedKey: supabaseKey ? maskSensitiveData(supabaseKey) : '',
          isConfigured: !!(supabaseUrl && supabaseKey),
          isValid: user.apiKeys?.supabase?.isValid || false,
          lastChecked: user.apiKeys?.supabase?.lastChecked,
        },
        firecrawl: {
          maskedKey: firecrawlKey ? maskSensitiveData(firecrawlKey) : '',
          isConfigured: !!firecrawlKey,
          isValid: user.apiKeys?.firecrawl?.isValid || false,
          lastChecked: user.apiKeys?.firecrawl?.lastChecked,
        },
        google: {
          maskedKey: googleKey ? maskSensitiveData(googleKey) : '',
          isConfigured: !!googleKey,
          isValid: user.apiKeys?.google?.isValid || false,
          lastChecked: user.apiKeys?.google?.lastChecked,
        },
        hasPinConfigured: !!(await User.findById(userId).select('+pin').then(u => u?.pin)),
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Get masked API keys error', { error });
      res.status(500).json({ success: false, error: 'Failed to get API keys' });
    }
  }
};

/**
 * Update OpenRouter API key
 * PUT /api/settings/api-keys/openrouter
 */
export const updateOpenRouter = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { apiKey, pinSessionToken } = req.body;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    if (!apiKey) {
      throw new AppError('API key is required', 400);
    }

    // Verify PIN session token
    await requirePinSession(userId, pinSessionToken);

    // Encrypt API key before saving
    const encryptedKey = encrypt(apiKey);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.openRouter.apiKey': encryptedKey,
      'apiKeys.openRouter.isValid': false,
      'apiKeys.openRouter.lastChecked': null,
    });

    logger.info(`OpenRouter API key updated for user ${userId}`);

    res.json({
      success: true,
      message: 'OpenRouter API key saved. Test the key to validate.',
      data: {
        maskedKey: maskSensitiveData(apiKey),
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Update OpenRouter error', { error });
      res.status(500).json({ success: false, error: 'Failed to update API key' });
    }
  }
};

/**
 * Test OpenRouter API key
 * POST /api/settings/api-keys/openrouter/test
 */
export const testOpenRouter = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    const user = await User.findById(userId);
    if (!user?.apiKeys?.openRouter?.apiKey) {
      throw new AppError('OpenRouter API key not configured', 400);
    }

    // Decrypt API key for validation
    const decryptedKey = decrypt(user.apiKeys.openRouter.apiKey);
    const result = await ApiKeyValidator.validateOpenRouter(decryptedKey);

    // Update validation status
    await User.findByIdAndUpdate(userId, {
      'apiKeys.openRouter.isValid': result.isValid,
      'apiKeys.openRouter.lastChecked': new Date(),
    });

    res.json({
      success: result.isValid,
      data: { isValid: result.isValid },
      message: result.message,
      error: result.error,
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Test OpenRouter error', { error });
      res.status(500).json({ success: false, error: 'Failed to test API key' });
    }
  }
};

/**
 * Update Supabase credentials
 * PUT /api/settings/api-keys/supabase
 */
export const updateSupabase = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { url, secretKey, pinSessionToken } = req.body;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    if (!url || !secretKey) {
      throw new AppError('URL and secret key are required', 400);
    }

    // Verify PIN session token
    await requirePinSession(userId, pinSessionToken);

    // Encrypt secret key before saving (URL is not encrypted)
    const encryptedKey = encrypt(secretKey);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.supabase.url': url,
      'apiKeys.supabase.secretKey': encryptedKey,
      'apiKeys.supabase.isValid': false,
      'apiKeys.supabase.lastChecked': null,
    });

    logger.info(`Supabase credentials updated for user ${userId}`);

    res.json({
      success: true,
      message: 'Supabase credentials saved. Test to validate.',
      data: {
        url,
        maskedKey: maskSensitiveData(secretKey),
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Update Supabase error', { error });
      res.status(500).json({ success: false, error: 'Failed to update credentials' });
    }
  }
};

/**
 * Test Supabase credentials
 * POST /api/settings/api-keys/supabase/test
 */
export const testSupabase = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    const user = await User.findById(userId);
    if (!user?.apiKeys?.supabase?.url || !user?.apiKeys?.supabase?.secretKey) {
      throw new AppError('Supabase credentials not configured', 400);
    }

    // Decrypt secret key for validation
    const decryptedKey = decrypt(user.apiKeys.supabase.secretKey);
    const result = await ApiKeyValidator.validateSupabase(
      user.apiKeys.supabase.url,
      decryptedKey
    );

    // Update validation status
    await User.findByIdAndUpdate(userId, {
      'apiKeys.supabase.isValid': result.isValid,
      'apiKeys.supabase.lastChecked': new Date(),
    });

    res.json({
      success: result.isValid,
      data: { isValid: result.isValid },
      message: result.message,
      error: result.error,
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Test Supabase error', { error });
      res.status(500).json({ success: false, error: 'Failed to test credentials' });
    }
  }
};

/**
 * Update Firecrawl API key
 * PUT /api/settings/api-keys/firecrawl
 */
export const updateFirecrawl = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { apiKey, pinSessionToken } = req.body;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    if (!apiKey) {
      throw new AppError('API key is required', 400);
    }

    // Verify PIN session token
    await requirePinSession(userId, pinSessionToken);

    // Encrypt API key before saving
    const encryptedKey = encrypt(apiKey);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.firecrawl.apiKey': encryptedKey,
      'apiKeys.firecrawl.isValid': false,
      'apiKeys.firecrawl.lastChecked': null,
    });

    logger.info(`Firecrawl API key updated for user ${userId}`);

    res.json({
      success: true,
      message: 'Firecrawl API key saved. Test the key to validate.',
      data: {
        maskedKey: maskSensitiveData(apiKey),
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Update Firecrawl error', { error });
      res.status(500).json({ success: false, error: 'Failed to update API key' });
    }
  }
};

/**
 * Test Firecrawl API key
 * POST /api/settings/api-keys/firecrawl/test
 */
export const testFirecrawl = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      throw new AppError('User not found', 404);
    }

    const user = await User.findById(userId);
    if (!user?.apiKeys?.firecrawl?.apiKey) {
      throw new AppError('Firecrawl API key not configured', 400);
    }

    // Decrypt API key for validation
    const decryptedKey = decrypt(user.apiKeys.firecrawl.apiKey);
    const result = await ApiKeyValidator.validateFirecrawl(decryptedKey);

    // Update validation status
    await User.findByIdAndUpdate(userId, {
      'apiKeys.firecrawl.isValid': result.isValid,
      'apiKeys.firecrawl.lastChecked': new Date(),
    });

    res.json({
      success: result.isValid,
      data: { isValid: result.isValid },
      message: result.message,
      error: result.error,
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Test Firecrawl error', { error });
      res.status(500).json({ success: false, error: 'Failed to test API key' });
    }
  }
};

/**
 * Update Google Knowledge Graph API key
 * PUT /api/settings/api-keys/google
 */
export const updateGoogle = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { apiKey, pinSessionToken } = req.body;

    if (!userId) throw new AppError('User not found', 404);
    if (!apiKey) throw new AppError('API key is required', 400);

    await requirePinSession(userId, pinSessionToken);

    const encryptedKey = encrypt(apiKey);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.google.apiKey': encryptedKey,
      'apiKeys.google.isValid': false,
      'apiKeys.google.lastChecked': null,
    });

    logger.info(`Google KG API key updated for user ${userId}`);

    res.json({
      success: true,
      message: 'Google API key saved. Test the key to validate.',
      data: { maskedKey: maskSensitiveData(apiKey) },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Update Google KG error', { error });
      res.status(500).json({ success: false, error: 'Failed to update API key' });
    }
  }
};

/**
 * Test Google Knowledge Graph API key
 * POST /api/settings/api-keys/google/test
 */
export const testGoogle = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw new AppError('User not found', 404);

    const user = await User.findById(userId);
    if (!user?.apiKeys?.google?.apiKey) {
      throw new AppError('Google API key not configured', 400);
    }

    const decryptedKey = decrypt(user.apiKeys.google.apiKey);
    const result = await ApiKeyValidator.validateGoogle(decryptedKey);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.google.isValid': result.isValid,
      'apiKeys.google.lastChecked': new Date(),
    });

    res.json({
      success: result.isValid,
      data: { isValid: result.isValid },
      message: result.message,
      error: result.error,
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Test Google KG error', { error });
      res.status(500).json({ success: false, error: 'Failed to test API key' });
    }
  }
};

/**
 * Get all API keys status (legacy, redirects to getMaskedApiKeys)
 * GET /api/settings/api-keys
 */
export const getApiKeysStatus = getMaskedApiKeys;

// ─── Google OAuth (Drive/Docs export) ─────────────────────────────────────────

const GOOGLE_STATE_TYPE = 'google_oauth_state';

/** Build the OAuth redirect URI (must match a URI registered in Google Cloud). */
const getGoogleRedirectUri = (req: Request): string => {
  const base = config.urls.publicApi || `${req.protocol}://${req.get('host')}`;
  return `${base}/api/settings/google-oauth/callback`;
};

/** Where the browser is sent back to after consent. */
const getFrontendSettingsUrl = (req: Request, query: string): string => {
  // The callback is hit by Google's redirect (no Origin header), so prefer the
  // explicit FRONTEND_URL. Fall back to localhost:3000 in dev, then the request host.
  const base = config.urls.frontend
    || (config.server.isDev ? 'http://localhost:3000' : undefined)
    || req.get('origin')
    || `${req.protocol}://${req.get('host')}`;
  return `${base}/dashboard/settings${query}`;
};

/**
 * Get Google OAuth connection status
 * GET /api/settings/google-oauth/status
 */
export const getGoogleOAuthStatus = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw new AppError('User not found', 404);

    const user = await User.findById(userId);
    const oauth = user?.apiKeys?.googleOAuth;

    res.json({
      success: true,
      data: {
        hasCredentials: !!(oauth?.clientId && oauth?.clientSecret),
        isConnected: !!oauth?.isConnected,
        connectedEmail: oauth?.connectedEmail || '',
        connectedAt: oauth?.connectedAt,
      },
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Get Google OAuth status error', { error });
      res.status(500).json({ success: false, error: 'Failed to get Google OAuth status' });
    }
  }
};

/**
 * Save Google OAuth client credentials (Client ID + Secret)
 * PUT /api/settings/google-oauth/credentials
 */
export const updateGoogleOAuthCredentials = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    const { clientId, clientSecret, pinSessionToken } = req.body;

    if (!userId) throw new AppError('User not found', 404);
    if (!clientId || !clientSecret) throw new AppError('Client ID and Client Secret are required', 400);

    await requirePinSession(userId, pinSessionToken);

    // Saving new credentials invalidates any existing connection.
    await User.findByIdAndUpdate(userId, {
      'apiKeys.googleOAuth.clientId': clientId.trim(),
      'apiKeys.googleOAuth.clientSecret': encrypt(clientSecret.trim()),
      'apiKeys.googleOAuth.refreshToken': '',
      'apiKeys.googleOAuth.connectedEmail': '',
      'apiKeys.googleOAuth.isConnected': false,
      'apiKeys.googleOAuth.connectedAt': null,
    });

    logger.info(`Google OAuth credentials updated for user ${userId}`);
    res.json({ success: true, message: 'Credentials saved. Click Connect to authorize.' });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Update Google OAuth credentials error', { error });
      res.status(500).json({ success: false, error: 'Failed to save credentials' });
    }
  }
};

/**
 * Get the Google consent URL to start authorization
 * GET /api/settings/google-oauth/authorize
 */
export const getGoogleOAuthAuthorizeUrl = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw new AppError('User not found', 404);

    const user = await User.findById(userId);
    const oauth = user?.apiKeys?.googleOAuth;
    if (!oauth?.clientId || !oauth?.clientSecret) {
      throw new AppError('Save your Google Client ID and Secret first', 400);
    }

    const clientSecret = decrypt(oauth.clientSecret);
    const redirectUri = getGoogleRedirectUri(req);
    const state = jwt.sign({ userId, type: GOOGLE_STATE_TYPE }, config.jwt.secret, { expiresIn: '10m' });
    const url = generateAuthUrl(oauth.clientId, clientSecret, redirectUri, state);

    res.json({ success: true, data: { url } });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Google OAuth authorize error', { error });
      res.status(500).json({ success: false, error: 'Failed to build authorization URL' });
    }
  }
};

/**
 * OAuth callback — Google redirects the browser here with `code` + `state`.
 * NOT authenticated via header; the signed `state` token identifies the user.
 * GET /api/settings/google-oauth/callback
 */
export const googleOAuthCallback = async (req: Request, res: Response) => {
  try {
    const { code, state, error: oauthError } = req.query as Record<string, string | undefined>;

    if (oauthError) {
      return res.redirect(getFrontendSettingsUrl(req, '?google=denied'));
    }
    if (!code || !state) {
      return res.redirect(getFrontendSettingsUrl(req, '?google=error'));
    }

    // Verify the signed state to recover the user id.
    let userId: string;
    try {
      const payload = jwt.verify(state, config.jwt.secret) as { userId: string; type: string };
      if (payload.type !== GOOGLE_STATE_TYPE) throw new Error('bad state type');
      userId = payload.userId;
    } catch {
      return res.redirect(getFrontendSettingsUrl(req, '?google=error'));
    }

    const user = await User.findById(userId);
    const oauth = user?.apiKeys?.googleOAuth;
    if (!user || !oauth?.clientId || !oauth?.clientSecret) {
      return res.redirect(getFrontendSettingsUrl(req, '?google=error'));
    }

    const clientSecret = decrypt(oauth.clientSecret);
    const redirectUri = getGoogleRedirectUri(req);
    const { refreshToken, email } = await exchangeCodeForTokens(
      oauth.clientId, clientSecret, redirectUri, code
    );

    await User.findByIdAndUpdate(userId, {
      'apiKeys.googleOAuth.refreshToken': encrypt(refreshToken),
      'apiKeys.googleOAuth.connectedEmail': email,
      'apiKeys.googleOAuth.isConnected': true,
      'apiKeys.googleOAuth.connectedAt': new Date(),
    });

    logger.info(`Google OAuth connected for user ${userId} (${email})`);
    return res.redirect(getFrontendSettingsUrl(req, '?google=connected'));
  } catch (error) {
    logger.error('Google OAuth callback error', { error });
    return res.redirect(getFrontendSettingsUrl(req, '?google=error'));
  }
};

/**
 * Disconnect Google (clears tokens but keeps client credentials)
 * DELETE /api/settings/google-oauth
 */
export const disconnectGoogleOAuth = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw new AppError('User not found', 404);

    await User.findByIdAndUpdate(userId, {
      'apiKeys.googleOAuth.refreshToken': '',
      'apiKeys.googleOAuth.connectedEmail': '',
      'apiKeys.googleOAuth.isConnected': false,
      'apiKeys.googleOAuth.connectedAt': null,
    });

    res.json({ success: true, message: 'Google disconnected' });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Disconnect Google OAuth error', { error });
      res.status(500).json({ success: false, error: 'Failed to disconnect Google' });
    }
  }
};

/**
 * Get available OpenRouter models for article generation
 * GET /api/settings/api-keys/openrouter/models
 */
export const getOpenRouterModels = async (
  req: AuthenticatedRequest,
  res: Response<ApiResponse>
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      throw new AppError('User not found', 404);
    }

    const user = await User.findById(userId).select('+apiKeys');
    if (!user?.apiKeys?.openRouter?.apiKey) {
      throw new AppError('OpenRouter API key is not configured', 400);
    }

    const apiKey = decrypt(user.apiKeys.openRouter.apiKey);

    const response = await fetch('https://openrouter.ai/api/v1/models', {
      headers: {
        'Authorization': `Bearer ${apiKey}`,
      },
    });

    if (!response.ok) {
      throw new AppError('Failed to fetch models from OpenRouter', 502);
    }

    const data = await response.json() as { data: Array<{ id: string; name: string; description?: string; pricing?: { prompt: string; completion: string }; context_length?: number; top_provider?: { max_completion_tokens?: number } }> };

    // Filter to text generation models only (exclude image, embedding, moderation models)
    const textModels = (data.data || [])
      .filter((m: { id: string }) => {
        const id = m.id.toLowerCase();
        // Exclude non-text-generation models
        if (id.includes('embedding') || id.includes('moderation') || id.includes('tts') || id.includes('whisper') || id.includes('dall-e') || id.includes('stable-diffusion') || id.includes('image') || id.includes('vision-only') || id.includes('audio')) {
          return false;
        }
        return true;
      })
      .map((m: { id: string; name: string; description?: string; pricing?: { prompt: string; completion: string }; context_length?: number; top_provider?: { max_completion_tokens?: number } }) => ({
        id: m.id,
        name: m.name,
        description: m.description || '',
        pricing: m.pricing ? {
          prompt: m.pricing.prompt,
          completion: m.pricing.completion,
        } : undefined,
        contextLength: m.context_length,
        maxCompletionTokens: m.top_provider?.max_completion_tokens,
      }));

    res.json({
      success: true,
      data: textModels,
    });
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
    } else {
      logger.error('Get OpenRouter models error', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch models' });
    }
  }
};
