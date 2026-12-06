import admin from 'firebase-admin';
import fs from 'node:fs';
import path from 'node:path';

let cachedInitError = null;

function parseServiceAccountFromEnv() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_KEY || '').trim();
  if (raw) {
    // 1. Direct JSON
    if (raw.startsWith('{')) {
      return JSON.parse(raw);
    }
    // 2. Base64-encoded JSON
    if (!raw.endsWith('.json') && !raw.includes('/') && !raw.includes('\\')) {
      try {
        const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
        if (decoded.startsWith('{')) {
          return JSON.parse(decoded);
        }
      } catch {
        // Fall through to file check
      }
    }
    // 3. File path
    const resolved = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
    if (fs.existsSync(resolved)) {
      return JSON.parse(fs.readFileSync(resolved, 'utf8'));
    }
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ''
  ).trim();

  if (clientEmail && privateKey && projectId) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    };
  }

  return null;
}

export function getFirebaseAdmin() {
  if (admin.apps.length > 0) {
    return admin;
  }

  cachedInitError = null;
  try {
    const serviceAccount = parseServiceAccountFromEnv();
    const projectId =
      serviceAccount?.project_id ||
      process.env.FIREBASE_PROJECT_ID ||
      process.env.VITE_FIREBASE_PROJECT_ID ||
      undefined;

    if (serviceAccount) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        ...(projectId ? { projectId } : {}),
      });
      return admin;
    }

    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        ...(projectId ? { projectId } : {}),
      });
      return admin;
    }

    cachedInitError = new Error(
      'Firebase Admin SDK credentials are not configured on the server. Set FIREBASE_SERVICE_ACCOUNT_KEY or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY.'
    );
    throw cachedInitError;
  } catch (err) {
    cachedInitError = err instanceof Error ? err : new Error(String(err));
    throw cachedInitError;
  }
}

export function getAdminDb() {
  const adm = getFirebaseAdmin();
  return adm.firestore();
}

export function getServerTimestamp() {
  return admin.firestore.FieldValue.serverTimestamp();
}

export function getInitStatus() {
  try {
    getFirebaseAdmin();
    return { configured: true, error: null };
  } catch (err) {
    return { configured: false, error: err?.message || String(err) };
  }
}

export class HttpError extends Error {
  constructor(statusCode, message, code = 'ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function authenticateRecruiterRequest(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
  const idToken = bearerMatch?.[1]?.trim();

  if (!idToken) {
    throw new HttpError(401, 'Authentication required. Missing Bearer ID token.', 'UNAUTHORIZED');
  }

  let adm;
  try {
    adm = getFirebaseAdmin();
  } catch (err) {
    throw new HttpError(500, err.message, 'SERVER_AUTH_NOT_CONFIGURED');
  }

  let decoded;
  try {
    decoded = await adm.auth().verifyIdToken(idToken);
  } catch (err) {
    throw new HttpError(401, 'Invalid or expired Firebase authentication token.', 'INVALID_TOKEN');
  }

  const db = adm.firestore();
  const [userSnap, profileSnap] = await Promise.all([
    db.collection('users').doc(decoded.uid).get(),
    db.collection('profiles').doc(decoded.uid).get(),
  ]);

  const userData = userSnap.exists ? userSnap.data() : {};
  const profileData = profileSnap.exists ? profileSnap.data() : {};
  const merged = { ...userData, ...profileData };

  const email = (decoded.email || merged.email || '').toLowerCase();
  const roleLower = String(merged.role || '').toLowerCase();
  const isAdmin =
    email === 'admin@snab.co.in' ||
    email.includes('admin') ||
    roleLower === 'admin' ||
    roleLower === 'superadmin';

  const isRecruiter =
    (roleLower === 'recruiter' || roleLower === 'primary' || roleLower === 'subrecruiter' || roleLower === 'owner') &&
    merged.adminVerified !== false &&
    merged.accountStatus !== 'disabled';

  if (!isAdmin && !isRecruiter) {
    throw new HttpError(403, 'Forbidden. Recruiter or admin permissions are required.', 'FORBIDDEN');
  }

  const teamId =
    merged.teamId ||
    merged.parentRecruiterId ||
    merged.primaryRecruiterUID ||
    decoded.uid;

  return {
    uid: decoded.uid,
    email,
    name: merged.fullname || merged.name || merged.displayName || decoded.name || email || 'Recruiter',
    role: isAdmin ? 'admin' : 'recruiter',
    isAdmin,
    isRecruiter,
    teamId,
    profile: merged,
  };
}

export function canAccessRecord(actor, record) {
  if (!actor || !record) return false;
  if (actor.isAdmin) return true;

  const ownerUids = [
    record.recruiter_id,
    record.recruiterUID,
    record.createdBy?.uid,
  ].filter(Boolean);

  const teamIds = [
    record.team_id,
    record.teamId,
  ].filter(Boolean);

  if (ownerUids.includes(actor.uid)) return true;
  if (actor.teamId && (teamIds.includes(actor.teamId) || ownerUids.includes(actor.teamId))) return true;
  if (
    record.call_direction === 'inbound' &&
    (!record.team_id || record.team_id === 'inbound_shared') &&
    actor.isRecruiter
  ) {
    return true;
  }
  return false;
}
