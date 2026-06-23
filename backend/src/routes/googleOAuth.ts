/**
 * Google OAuth Routes (Drive/Docs export)
 * Note: /callback is intentionally NOT authenticated — Google redirects the
 * browser here and the signed `state` token identifies the user.
 * @module routes/googleOAuth
 */

import { Router } from 'express';
import {
  getGoogleOAuthStatus,
  updateGoogleOAuthCredentials,
  getGoogleOAuthAuthorizeUrl,
  googleOAuthCallback,
  disconnectGoogleOAuth,
} from '../controllers/apiKeysController.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

// Public: OAuth redirect target (verified via signed state token)
router.get('/callback', googleOAuthCallback);

// Authenticated routes
router.get('/status', authenticate, getGoogleOAuthStatus);
router.put('/credentials', authenticate, updateGoogleOAuthCredentials);
router.get('/authorize', authenticate, getGoogleOAuthAuthorizeUrl);
router.delete('/', authenticate, disconnectGoogleOAuth);

export default router;
