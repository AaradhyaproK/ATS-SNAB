import crypto from 'node:crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

function cleanEnv(value) {
  return String(value || '').replace(/^['"]|['"]$/g, '').trim();
}

export function getPrivateS3Config() {
  const accessKeyId = cleanEnv(
    process.env.AWS_S3_ACCESS_KEY_ID ||
      process.env.S3_ACCESS_KEY_ID ||
      process.env.AWS_ACCESS_KEY_ID
  );
  const secretAccessKey = cleanEnv(
    process.env.AWS_S3_SECRET_ACCESS_KEY ||
      process.env.S3_SECRET_ACCESS_KEY ||
      process.env.AWS_SECRET_ACCESS_KEY
  );
  const region = cleanEnv(process.env.AWS_S3_REGION || process.env.AWS_REGION) || 'ap-south-1';
  const bucket =
    cleanEnv(process.env.AWS_S3_BUCKET_NAME || process.env.S3_BUCKET_NAME) ||
    'interviewxpert-storage';

  return {
    accessKeyId,
    secretAccessKey,
    region,
    bucket,
    configured: Boolean(accessKeyId && secretAccessKey && bucket),
  };
}

function createS3Client() {
  const cfg = getPrivateS3Config();
  if (!cfg.configured) {
    const err = new Error('Private S3 storage credentials are not configured on the server.');
    err.statusCode = 500;
    throw err;
  }
  const client = new S3Client({
    region: cfg.region,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
  return { client, cfg };
}

export function parseWavMetadata(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) {
    return { isWav: false, channels: null, sampleRate: null, byteRate: null, durationSeconds: null };
  }

  const riff = buffer.toString('ascii', 0, 4);
  const wave = buffer.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    return { isWav: false, channels: null, sampleRate: null, byteRate: null, durationSeconds: null };
  }

  let offset = 12;
  let channels = null;
  let sampleRate = null;
  let byteRate = null;
  let dataSize = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ' && dataStart + 16 <= buffer.length) {
      channels = buffer.readUInt16LE(dataStart + 2);
      sampleRate = buffer.readUInt32LE(dataStart + 4);
      byteRate = buffer.readUInt32LE(dataStart + 8);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  const durationSeconds =
    byteRate && byteRate > 0 && dataSize && dataSize > 0
      ? Number((dataSize / byteRate).toFixed(2))
      : null;

  return {
    isWav: true,
    channels,
    sampleRate,
    byteRate,
    durationSeconds,
  };
}

export async function uploadPrivateWavRecording({
  teamId,
  screeningId,
  interactionId,
  buffer,
}) {
  const { client, cfg } = createS3Client();
  const safeTeam = String(teamId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeScreening = String(screeningId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeInteraction = String(interactionId || 'call').replace(/[^a-zA-Z0-9_-]/g, '_');

  const key = `ai-screenings/recordings/${safeTeam}/${safeScreening}/${Date.now()}_${safeInteraction}.wav`;
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const wavMeta = parseWavMetadata(buffer);

  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: buffer,
      ContentType: 'audio/wav',
      ServerSideEncryption: 'AES256',
      CacheControl: 'private, no-store',
      Metadata: {
        screening_id: safeScreening,
        interaction_id: safeInteraction,
        sha256,
      },
    })
  );

  return {
    storageKey: key,
    bucket: cfg.bucket,
    region: cfg.region,
    byteSize: buffer.length,
    sha256,
    contentType: 'audio/wav',
    channels: wavMeta.channels || 2,
    sampleRate: wavMeta.sampleRate,
    durationSeconds: wavMeta.durationSeconds,
  };
}

export async function getShortLivedRecordingUrl(
  storageKey,
  { downloadFileName = '', expiresInSeconds = 300 } = {}
) {
  if (!storageKey) {
    const err = new Error('Recording storage key is missing.');
    err.statusCode = 404;
    throw err;
  }

  const { client, cfg } = createS3Client();
  const clampedExpiry = Math.min(300, Math.max(60, Number(expiresInSeconds) || 300));

  const command = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: storageKey,
    ResponseContentType: 'audio/wav',
    ...(downloadFileName
      ? {
          ResponseContentDisposition: `attachment; filename="${downloadFileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`,
        }
      : {}),
  });

  const signedUrl = await getSignedUrl(client, command, { expiresIn: clampedExpiry });
  return {
    signedUrl,
    expiresInSeconds: clampedExpiry,
  };
}

export async function streamPrivateRecordingFromS3(storageKey, rangeHeader) {
  if (!storageKey) {
    const err = new Error('Recording storage key is missing.');
    err.statusCode = 404;
    throw err;
  }

  const { client, cfg } = createS3Client();
  const command = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: storageKey,
    ...(rangeHeader ? { Range: rangeHeader } : {}),
  });

  const s3Response = await client.send(command);
  const chunks = [];
  for await (const chunk of s3Response.Body) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const buffer = Buffer.concat(chunks);

  return {
    buffer,
    contentType: s3Response.ContentType || 'audio/wav',
    contentLength: s3Response.ContentLength ?? buffer.length,
    contentRange: s3Response.ContentRange || null,
    acceptRanges: s3Response.AcceptRanges || 'bytes',
    isPartial: Boolean(s3Response.ContentRange),
  };
}

export async function deletePrivateRecording(storageKey) {
  if (!storageKey) return false;
  const { client, cfg } = createS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: storageKey,
    })
  );
  return true;
}

export function extractOwnedS3KeyFromUrl(rawUrl, expectedBucket = '') {
  const urlStr = String(rawUrl || '').trim();
  if (!urlStr || !/^https?:\/\//i.test(urlStr)) return null;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const bucket = String(expectedBucket || '').trim().toLowerCase();
    if (!bucket || !host.includes('amazonaws.com')) return null;

    const cleanPath = parsed.pathname.replace(/^\/+/, '');
    if (!cleanPath) return null;

    if (host.startsWith(`${bucket}.s3`)) {
      return decodeURIComponent(cleanPath);
    }
    if (cleanPath.toLowerCase().startsWith(`${bucket}/`)) {
      return decodeURIComponent(cleanPath.slice(bucket.length + 1));
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveViewableDocumentUrl(rawUrl, { expiresInSeconds = 900 } = {}) {
  const urlStr = String(rawUrl || '').trim();
  if (!urlStr) return null;
  const cfg = getPrivateS3Config();
  if (!cfg.configured) return urlStr;

  const ownedKey = extractOwnedS3KeyFromUrl(urlStr, cfg.bucket);
  if (!ownedKey) return urlStr;

  try {
    const { client } = createS3Client();
    const clampedExpiry = Math.min(3600, Math.max(60, Number(expiresInSeconds) || 900));
    const command = new GetObjectCommand({
      Bucket: cfg.bucket,
      Key: ownedKey,
      ResponseContentDisposition: 'inline',
    });
    return await getSignedUrl(client, command, { expiresIn: clampedExpiry });
  } catch {
    return urlStr;
  }
}
