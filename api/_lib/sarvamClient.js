import crypto from 'node:crypto';

const SARVAM_APPS_BASE = 'https://apps.sarvam.ai/api';
const SARVAM_TRANSLATE_URL = 'https://api.sarvam.ai/translate';

function cleanEnv(value) {
  return String(value || '').replace(/^['"]|['"]$/g, '').trim();
}

export function getSarvamConfig() {
  const apiKey = cleanEnv(process.env.SARVAM_API_KEY);
  const orgId = cleanEnv(process.env.SARVAM_ORG_ID);
  const workspaceId = cleanEnv(process.env.SARVAM_WORKSPACE_ID);
  const appId = cleanEnv(process.env.SARVAM_APP_ID);
  const appVersionRaw = cleanEnv(process.env.SARVAM_APP_VERSION);
  const connectionId = cleanEnv(process.env.SARVAM_CONNECTION_ID);
  const agentPhone = cleanEnv(process.env.SARVAM_AGENT_PHONE);
  const webhookId = cleanEnv(process.env.SARVAM_WEBHOOK_ID);
  const webhookSecret = cleanEnv(process.env.SARVAM_WEBHOOK_SECRET);
  const onStartSecret = cleanEnv(process.env.SARVAM_ON_START_SECRET);

  const requiredMap = {
    SARVAM_API_KEY: apiKey,
    SARVAM_ORG_ID: orgId,
    SARVAM_WORKSPACE_ID: workspaceId,
    SARVAM_APP_ID: appId,
    SARVAM_APP_VERSION: appVersionRaw,
    SARVAM_CONNECTION_ID: connectionId,
    SARVAM_AGENT_PHONE: agentPhone,
  };

  const missingKeys = Object.entries(requiredMap)
    .filter(([, val]) => !val)
    .map(([key]) => key);

  const parsedVersion = Number.parseInt(appVersionRaw || '1', 10);
  const appId3m = cleanEnv(process.env.SARVAM_APP_ID_3M || process.env.SARVAM_APP_ID_180);
  const appVersion3m = Number.parseInt(
    cleanEnv(process.env.SARVAM_APP_VERSION_3M || process.env.SARVAM_APP_VERSION_180) || appVersionRaw || '1',
    10
  );
  const appId5m = cleanEnv(process.env.SARVAM_APP_ID_5M || process.env.SARVAM_APP_ID_300);
  const appVersion5m = Number.parseInt(
    cleanEnv(process.env.SARVAM_APP_VERSION_5M || process.env.SARVAM_APP_VERSION_300) || appVersionRaw || '1',
    10
  );

  return {
    apiKey,
    orgId,
    workspaceId,
    appId,
    appVersion: Number.isFinite(parsedVersion) && parsedVersion > 0 ? parsedVersion : 1,
    appId3m: appId3m || null,
    appVersion3m: Number.isFinite(appVersion3m) && appVersion3m > 0 ? appVersion3m : 1,
    appId5m: appId5m || null,
    appVersion5m: Number.isFinite(appVersion5m) && appVersion5m > 0 ? appVersion5m : 1,
    connectionId,
    agentPhone,
    webhookId,
    webhookSecret,
    onStartSecret,
    configured: missingKeys.length === 0,
    missingKeys,
  };
}

export function normalizePhoneToE164(rawPhone) {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;

  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  // Standard 10-digit Indian mobile number
  if (!hasPlus && digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }

  // 0-prefixed 11-digit Indian number
  if (!hasPlus && digits.length === 11 && digits.startsWith('0') && /^[6-9]\d{9}$/.test(digits.slice(1))) {
    return `+91${digits.slice(1)}`;
  }

  // 91-prefixed 12-digit Indian number without +
  if (!hasPlus && digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return `+${digits}`;
  }

  const candidate = `+${digits}`;
  if (/^\+[1-9]\d{7,14}$/.test(candidate)) {
    return candidate;
  }

  return null;
}

export function normalizeSarvamLanguage(langInput) {
  const raw = String(langInput || '').trim().toLowerCase();
  if (raw === 'auto' || raw === 'ask' || raw === 'ask_on_call' || raw === 'multilingual') {
    return { label: 'Auto', code: 'en-IN' };
  }
  if (raw === 'hi' || raw === 'hi-in' || raw === 'hindi') {
    return { label: 'Hindi', code: 'hi-IN' };
  }
  if (raw === 'mr' || raw === 'mr-in' || raw === 'marathi') {
    return { label: 'Marathi', code: 'mr-IN' };
  }
  return { label: 'English', code: 'en-IN' };
}

export function assertSarvamConfigured() {
  const cfg = getSarvamConfig();
  if (!cfg.configured) {
    const err = new Error(
      `Sarvam Voice Agents is not fully configured on the server. Missing environment variables: ${cfg.missingKeys.join(', ')}`
    );
    err.statusCode = 500;
    err.missingKeys = cfg.missingKeys;
    throw err;
  }
  return cfg;
}

function parseUnknownAgentVariablesFromError(message) {
  const match = String(message || '').match(/Agent variables\s+['"]?\{([^}]+)\}['"]?\s+not found/i);
  if (!match) return new Set();
  const keys = match[1]
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
  return new Set(keys);
}

function extractSarvamErrorMessage(data, text, status) {
  const rawErr =
    data?.error?.data?.details ||
    data?.error?.message ||
    data?.detail ||
    data?.message ||
    data?.error ||
    text ||
    `Sarvam Outbound API returned HTTP ${status}`;
  return typeof rawErr === 'string' ? rawErr : JSON.stringify(rawErr);
}

export async function createSarvamOutboundCall({
  candidatePhone,
  agentVariables,
  webhookUrl,
  metadata,
  maxDurationSeconds,
}) {
  const cfg = assertSarvamConfigured();
  const durSec = Number(maxDurationSeconds || agentVariables?.max_duration_seconds || 0);
  let chosenAppId = cfg.appId;
  let chosenAppVersion = cfg.appVersion;
  if (durSec > 0 && durSec <= 180 && cfg.appId3m) {
    chosenAppId = cfg.appId3m;
    chosenAppVersion = cfg.appVersion3m || 1;
  } else if (durSec > 180 && durSec <= 300 && cfg.appId5m) {
    chosenAppId = cfg.appId5m;
    chosenAppVersion = cfg.appVersion5m || 1;
  }
  const normalizedAgentPhone = normalizePhoneToE164(cfg.agentPhone) || cfg.agentPhone;
  const normalizedUserPhone = normalizePhoneToE164(candidatePhone);

  if (!normalizedUserPhone) {
    const err = new Error('Candidate phone number is invalid. Provide a valid 10-digit Indian or E.164 phone number.');
    err.statusCode = 400;
    throw err;
  }

  // Sarvam /outbounds/v1 requires `webhook_config.url` when webhook_config is provided
  let webhookConfig = null;
  if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
    webhookConfig = {
      url: webhookUrl,
      ...(metadata ? { metadata } : {}),
    };
  }

  const url = `${SARVAM_APPS_BASE}/outbounds/v1/orgs/${encodeURIComponent(cfg.orgId)}/workspaces/${encodeURIComponent(cfg.workspaceId)}/outbounds`;

  const sendOutboundRequest = async (varsMap) => {
    const payload = {
      app_config: {
        app_id: chosenAppId,
        app_version: chosenAppVersion,
        connection_config: {
          connection_id: cfg.connectionId,
          agent_phone_number: normalizedAgentPhone,
        },
        agent_variables: varsMap || {},
      },
      user_config: {
        user_phone_number: normalizedUserPhone,
      },
      webhook_config: webhookConfig,
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'X-API-Key': cfg.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const text = await response.text().catch(() => '');
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { response, text, data };
  };

  let currentVars = { ...(agentVariables || {}) };
  let attempt = await sendOutboundRequest(currentVars);

  // If the published Sarvam agent version only declares a subset of variables (e.g. v1 before publishing v3),
  // prune only the unconfigured keys and let the on_start hook inject the full context cleanly.
  if (!attempt.response.ok && attempt.response.status >= 400 && attempt.response.status < 500) {
    const errText = extractSarvamErrorMessage(attempt.data, attempt.text, attempt.response.status);
    const unknownKeys = parseUnknownAgentVariablesFromError(errText);
    const hasPrunableKeys = Object.keys(currentVars).some((k) => unknownKeys.has(k));

    if (hasPrunableKeys) {
      currentVars = Object.fromEntries(
        Object.entries(currentVars).filter(([k]) => !unknownKeys.has(k))
      );
      attempt = await sendOutboundRequest(currentVars);
    }
  }

  const { response, text, data } = attempt;

  if (!response.ok) {
    const errMsg = extractSarvamErrorMessage(data, text, response.status);
    const err = new Error(`Sarvam outbound call failed (${response.status}): ${errMsg}`);
    err.statusCode = response.status >= 400 && response.status < 500 ? 422 : 502;
    err.providerResponse = data || text;
    throw err;
  }

  if (!data?.attempt_id) {
    const err = new Error('Sarvam Outbound API succeeded without returning an attempt_id.');
    err.statusCode = 502;
    err.providerResponse = data;
    throw err;
  }

  return {
    attemptId: String(data.attempt_id),
    appId: chosenAppId,
    appVersion: chosenAppVersion,
    raw: data,
  };
}

export function verifySarvamWebhookSignature({
  rawBodyBuffer,
  signatureHeader,
  timestampHeader,
  secret,
  maxAgeSeconds = 300,
}) {
  if (!secret) {
    return { valid: false, reason: 'SARVAM_WEBHOOK_SECRET is not configured.' };
  }
  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: 'Missing Sarvam-Signature or Sarvam-Timestamp header.' };
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, reason: 'Invalid Sarvam-Timestamp header.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > maxAgeSeconds) {
    return { valid: false, reason: 'Webhook timestamp is outside the allowed replay window.' };
  }

  const bodyBuf = Buffer.isBuffer(rawBodyBuffer)
    ? rawBodyBuffer
    : Buffer.from(String(rawBodyBuffer || ''), 'utf8');

  const prefix = Buffer.from(`${timestampHeader}.`, 'utf8');
  const message = Buffer.concat([prefix, bodyBuf]);
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(message)
    .digest('hex');

  const expectedSig = `sha256=${expectedHex}`;
  const incomingSig = String(signatureHeader).trim();

  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const incomingBuf = Buffer.from(incomingSig, 'utf8');

  if (expectedBuf.length !== incomingBuf.length) {
    return { valid: false, reason: 'Signature length mismatch.' };
  }

  const matches = crypto.timingSafeEqual(expectedBuf, incomingBuf);
  return {
    valid: matches,
    reason: matches ? null : 'Invalid webhook HMAC signature.',
  };
}

async function fetchAnalyticsEndpoint(pathSegments, { expectBinary = false, appId = null } = {}) {
  const cfg = assertSarvamConfigured();
  const targetAppId = String(appId || cfg.appId || '').trim() || cfg.appId;
  const baseUrl = `${SARVAM_APPS_BASE}/analytics/v1/${encodeURIComponent(cfg.orgId)}/${encodeURIComponent(cfg.workspaceId)}/${encodeURIComponent(targetAppId)}`;

  const targetUrl = `${baseUrl}/${pathSegments}`;
  const res = await fetch(targetUrl, {
    method: 'GET',
    headers: {
      'X-API-Key': cfg.apiKey,
      ...(expectBinary ? { Accept: 'audio/wav, application/octet-stream, */*' } : { Accept: 'application/json' }),
    },
  });

  if (expectBinary) {
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, status: res.status, errorText: errText };
    }
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    return {
      ok: true,
      status: res.status,
      buffer: buf,
      contentType: res.headers.get('content-type') || 'audio/wav',
    };
  }

  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    ok: res.ok,
    status: res.status,
    data: json,
    errorText: text,
  };
}

function buildInteractionPathVariants(resource, interactionId) {
  const cleanId = String(interactionId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanId) return [];
  const rawPath = `${resource}/${cleanId}`;
  const encodedPath = `${resource}/${encodeURIComponent(cleanId)}`;
  return rawPath === encodedPath ? [rawPath] : [rawPath, encodedPath];
}

export async function fetchSarvamAttempts({ startDatetime, endDatetime, page = 1, pageSize = 50, appId = null }) {
  const params = new URLSearchParams();
  if (startDatetime) params.set('start_datetime', startDatetime);
  if (endDatetime) params.set('end_datetime', endDatetime);
  if (page) params.set('page', String(page));
  if (pageSize) params.set('page_size', String(pageSize));
  const qs = params.toString();
  const result = await fetchAnalyticsEndpoint(`attempts${qs ? `?${qs}` : ''}`, { appId });
  if (!result.ok) {
    const err = new Error(`Sarvam attempts API error (${result.status}): ${result.errorText}`);
    err.statusCode = result.status;
    throw err;
  }
  return result.data;
}

export async function fetchSarvamInteractions({ startDatetime, endDatetime, includeTranscript = true, filterConditions, appId = null }) {
  const params = new URLSearchParams();
  if (startDatetime) params.set('start_datetime', startDatetime);
  if (endDatetime) params.set('end_datetime', endDatetime);
  if (includeTranscript) params.set('include_transcript', 'true');
  if (filterConditions) params.set('filter_conditions', JSON.stringify(filterConditions));
  const qs = params.toString();
  const result = await fetchAnalyticsEndpoint(`interactions${qs ? `?${qs}` : ''}`, { appId });
  if (!result.ok) {
    const err = new Error(`Sarvam interactions API error (${result.status}): ${result.errorText}`);
    err.statusCode = result.status;
    throw err;
  }
  return result.data;
}

export async function fetchSarvamTranscript(interactionId, { appId = null } = {}) {
  const variants = buildInteractionPathVariants('transcripts', interactionId);
  let lastResult = null;
  for (const pathSegment of variants) {
    const res = await fetchAnalyticsEndpoint(pathSegment, { appId });
    lastResult = res;
    if (res.ok) {
      return {
        ready: true,
        status: res.status,
        data: res.data,
      };
    }
    if (res.status !== 404) {
      break;
    }
  }

  if (lastResult && (lastResult.status === 404 || lastResult.status === 202 || lastResult.status === 425)) {
    return { ready: false, status: lastResult.status, data: null };
  }

  const err = new Error(`Sarvam transcript API error (${lastResult?.status || 500}): ${lastResult?.errorText || 'Unknown error'}`);
  err.statusCode = lastResult?.status || 502;
  throw err;
}

export async function fetchSarvamRecording(interactionId, { appId = null } = {}) {
  const variants = buildInteractionPathVariants('recordings', interactionId);
  let lastResult = null;

  for (const pathSegment of variants) {
    const res = await fetchAnalyticsEndpoint(pathSegment, { expectBinary: true, appId });
    lastResult = res;
    if (res.ok && res.buffer && res.buffer.length > 44) {
      return {
        ready: true,
        status: res.status,
        buffer: res.buffer,
        contentType: res.contentType || 'audio/wav',
      };
    }
    if (res.status !== 404) {
      break;
    }
  }

  if (lastResult && (lastResult.status === 404 || lastResult.status === 202 || lastResult.status === 425 || (lastResult.ok && (!lastResult.buffer || lastResult.buffer.length <= 44)))) {
    return {
      ready: false,
      status: lastResult.status,
      buffer: null,
      contentType: null,
    };
  }

  const err = new Error(`Sarvam recording API error (${lastResult?.status || 500}): ${lastResult?.errorText || 'Unknown error'}`);
  err.statusCode = lastResult?.status || 502;
  throw err;
}

export function normalizeSarvamTranscriptTurns(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages
    .map((msg, idx) => {
      if (!msg || typeof msg !== 'object') return null;
      const rawRole = String(msg.role || msg.speaker || '').toLowerCase();
      const speaker = rawRole === 'user' || rawRole === 'candidate' ? 'candidate' : 'ai';
      const originalText = String(msg.content || msg.text || msg.transcript || '').trim();
      if (!originalText) return null;

      const language = msg.language_name || msg.language || null;
      const existingTranslation =
        msg.english_translation ||
        msg.translated_content ||
        msg.translation_en ||
        msg.content_en ||
        null;

      return {
        turn_id: msg.turn_id ?? idx + 1,
        speaker,
        original_text: originalText,
        language: language ? String(language) : null,
        english_translation: existingTranslation ? String(existingTranslation).trim() : null,
        timestamp: msg.timestamp || msg.created_at || null,
      };
    })
    .filter(Boolean);
}

function resolveTranslateCode(languageLabelOrText) {
  const lower = String(languageLabelOrText || '').toLowerCase();
  if (lower.includes('hindi') || lower === 'hi' || lower === 'hi-in') return 'hi-IN';
  if (lower.includes('marathi') || lower === 'mr' || lower === 'mr-in') return 'mr-IN';
  return null;
}

export async function enrichTranscriptTranslations(turns, defaultLanguageLabel = 'English') {
  const cfg = getSarvamConfig();
  if (!Array.isArray(turns) || turns.length === 0 || !cfg.apiKey) return turns;

  const enriched = [];
  for (const turn of turns) {
    if (turn.english_translation) {
      enriched.push(turn);
      continue;
    }

    const langCode = resolveTranslateCode(turn.language || defaultLanguageLabel);
    const hasDevanagari = /[\u0900-\u097F]/.test(turn.original_text);
    const sourceCode = langCode || (hasDevanagari ? resolveTranslateCode(defaultLanguageLabel) || 'hi-IN' : null);

    if (!sourceCode) {
      enriched.push(turn);
      continue;
    }

    try {
      const clipped = turn.original_text.slice(0, 950);
      const res = await fetch(SARVAM_TRANSLATE_URL, {
        method: 'POST',
        headers: {
          'api-subscription-key': cfg.apiKey,
          'X-API-Key': cfg.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          input: clipped,
          source_language_code: sourceCode,
          target_language_code: 'en-IN',
          model: 'mayura:v1',
          mode: 'formal',
        }),
      });

      if (res.ok) {
        const data = await res.json().catch(() => null);
        const translated = data?.translated_text ? String(data.translated_text).trim() : null;
        enriched.push({
          ...turn,
          english_translation: translated || null,
        });
        continue;
      }
    } catch {
      // Gracefully keep original text without translation
    }

    enriched.push(turn);
  }

  return enriched;
}
