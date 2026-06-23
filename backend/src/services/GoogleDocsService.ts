/**
 * Google Docs Service
 * Exports generated articles to the user's Google Drive as native Google Docs.
 *
 * Auth: OAuth2 with the `drive.file` scope — the app can only see/manage files it
 * created itself (it never reads the rest of the user's Drive). The article markdown
 * is converted to HTML and uploaded with Drive's HTML→Doc conversion, which preserves
 * headings, bold, lists and tables.
 *
 * @module services/GoogleDocsService
 */

import { google } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import { marked } from 'marked';

const FOLDER_NAME = 'SEO Articles';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOC_MIME = 'application/vnd.google-apps.document';

/**
 * OAuth scopes requested during consent.
 * - drive.file: create/manage only files this app creates
 * - userinfo.email: read the connected account email (for display)
 */
export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
];

/** Escape text for safe inclusion in HTML. */
const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Build a standalone OAuth2 client. */
const buildOAuthClient = (
  clientId: string,
  clientSecret: string,
  redirectUri: string
): OAuth2Client => new google.auth.OAuth2(clientId, clientSecret, redirectUri);

/**
 * Build the Google consent URL. `state` carries a signed token identifying the user.
 */
export const generateAuthUrl = (
  clientId: string,
  clientSecret: string,
  redirectUri: string,
  state: string
): string => {
  const client = buildOAuthClient(clientId, clientSecret, redirectUri);
  return client.generateAuthUrl({
    access_type: 'offline',       // request a refresh token
    prompt: 'consent',            // force refresh_token even on re-consent
    scope: GOOGLE_OAUTH_SCOPES,
    state,
  });
};

/**
 * Exchange an authorization code for a refresh token + connected email.
 */
export const exchangeCodeForTokens = async (
  clientId: string,
  clientSecret: string,
  redirectUri: string,
  code: string
): Promise<{ refreshToken: string; email: string }> => {
  const client = buildOAuthClient(clientId, clientSecret, redirectUri);
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error('Google did not return a refresh token. Revoke previous access and reconnect.');
  }
  client.setCredentials(tokens);

  let email = '';
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: client });
    const info = await oauth2.userinfo.get();
    email = info.data.email || '';
  } catch {
    // Email is best-effort only — ignore failures.
  }

  return { refreshToken: tokens.refresh_token, email };
};

export interface ExportArticleInput {
  title: string;            // SEO title
  description: string;      // SEO description
  articleMarkdown: string;  // full article body in markdown
  docName: string;          // Google Doc file name
  folderId?: string;        // cached folder id (validated, recreated if missing)
  existingFileId?: string;  // update this doc instead of creating a new one
}

export interface ExportArticleResult {
  fileId: string;
  url: string;
  folderId: string;         // resolved folder id (may be newly created)
  updated: boolean;         // true if an existing doc was overwritten
}

/**
 * Service bound to one user's OAuth credentials.
 */
export class GoogleDocsService {
  private client: OAuth2Client;

  constructor(clientId: string, clientSecret: string, refreshToken: string, redirectUri: string) {
    this.client = buildOAuthClient(clientId, clientSecret, redirectUri);
    this.client.setCredentials({ refresh_token: refreshToken });
  }

  private drive() {
    return google.drive({ version: 'v3', auth: this.client });
  }

  /**
   * Convert the article into an HTML document Drive can import as a native Doc.
   * Layout: `Title: …`, `Description: …`, then the article body (headings/lists/tables).
   */
  buildHtml(title: string, description: string, articleMarkdown: string): string {
    marked.setOptions({ gfm: true, breaks: false });
    const body = marked.parse(articleMarkdown) as string;
    return [
      '<html><body>',
      `<p><strong>Title:</strong> ${escapeHtml(title)}</p>`,
      `<p><strong>Description:</strong> ${escapeHtml(description)}</p>`,
      body,
      '</body></html>',
    ].join('\n');
  }

  /**
   * Find the "SEO Articles" folder (validating any cached id) or create it.
   * With drive.file scope, list/get only surface folders this app created.
   */
  async resolveFolder(cachedId?: string): Promise<string> {
    const drive = this.drive();

    if (cachedId) {
      try {
        const got = await drive.files.get({ fileId: cachedId, fields: 'id, trashed' });
        if (got.data.id && !got.data.trashed) return got.data.id;
      } catch {
        // Cached folder gone/inaccessible — fall through to search/create.
      }
    }

    const list = await drive.files.list({
      q: `name = '${FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
      fields: 'files(id, name)',
      spaces: 'drive',
      pageSize: 1,
    });
    if (list.data.files && list.data.files.length > 0 && list.data.files[0].id) {
      return list.data.files[0].id;
    }

    const created = await drive.files.create({
      requestBody: { name: FOLDER_NAME, mimeType: FOLDER_MIME },
      fields: 'id',
    });
    if (!created.data.id) throw new Error('Failed to create Drive folder');
    return created.data.id;
  }

  /**
   * Create a new Doc (or overwrite an existing one), returning its link.
   */
  async exportArticle(input: ExportArticleInput): Promise<ExportArticleResult> {
    const drive = this.drive();
    const html = this.buildHtml(input.title, input.description, input.articleMarkdown);
    const folderId = await this.resolveFolder(input.folderId);

    // Try updating the existing doc in place (keeps the same URL).
    if (input.existingFileId) {
      try {
        const updated = await drive.files.update({
          fileId: input.existingFileId,
          requestBody: { name: input.docName },
          media: { mimeType: 'text/html', body: html },
          fields: 'id, webViewLink',
        });
        if (updated.data.id) {
          return {
            fileId: updated.data.id,
            url: updated.data.webViewLink || `https://docs.google.com/document/d/${updated.data.id}/edit`,
            folderId,
            updated: true,
          };
        }
      } catch {
        // Doc was deleted/inaccessible — fall through and create a fresh one.
      }
    }

    const created = await drive.files.create({
      requestBody: { name: input.docName, mimeType: DOC_MIME, parents: [folderId] },
      media: { mimeType: 'text/html', body: html },
      fields: 'id, webViewLink',
    });
    if (!created.data.id) throw new Error('Failed to create Google Doc');

    return {
      fileId: created.data.id,
      url: created.data.webViewLink || `https://docs.google.com/document/d/${created.data.id}/edit`,
      folderId,
      updated: false,
    };
  }
}
