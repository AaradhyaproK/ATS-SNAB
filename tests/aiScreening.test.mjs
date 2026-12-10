import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  getSarvamConfig,
  getSarvamAgentRuntimeInfo,
  clearSarvamDeploymentCacheForTests,
  normalizePhoneToE164,
  normalizeSarvamLanguage,
  createSarvamOutboundCall,
  verifySarvamWebhookSignature,
  normalizeSarvamTranscriptTurns,
} from '../api/_lib/sarvamClient.js';
import {
  buildSanitizedScreeningContext,
  computeResumeJdMatchScore,
  generatePersonalizedScreeningQuestions,
  buildSarvamAgentVariables,
  extractStructuredScreeningResult,
  buildDeterministicGroundedScorecard,
  normalizeScorecard,
  parseCallbackTimeExpressionIst,
  extractCallbackSuggestionFromTranscript,
} from '../api/_lib/questionGenerator.js';
import {
  computeEstimatedCostInr,
  computeNextRetryDelayMs,
  evaluatePreScreenDisqualifiers,
  parseNoticeDays,
  parseSalaryBudgetInrLpa,
  validateCallEligibility,
} from '../api/_lib/screeningPolicy.js';
import {
  cleanFailureReason,
  mapSarvamStatus,
  isConnectedCallStatus,
  processCompletedOrUpdatedAttempt,
  syncScreeningWithSarvamIfNeeded,
} from '../api/_lib/screeningSync.js';
import { canAccessRecord } from '../api/_lib/firebaseServer.js';
import {
  parseWavMetadata,
  extractOwnedS3KeyFromUrl,
  resolveViewableDocumentUrl,
} from '../api/_lib/s3PrivateStorage.js';
import {
  resolveOnStartScreeningDoc,
  locateScreeningForWebhook,
  locatePublicScreeningByToken,
  serializePublicSharedScreening,
  enrichScreeningWithResumeData,
  executeRescheduleAction,
  executeDueScheduledScreenings,
  reconcileUnsignedAttemptWebhook,
  saveScheduledScreeningRecord,
  serializeScreeningForList,
} from '../api/ai-screening.js';
import {
  buildInboundDocId,
  handleInboundOnStartFallback,
  ingestRecentInboundSarvamAttempts,
  parseSarvamDatetimeMs,
  upsertInboundScreeningFromSarvamPayload,
} from '../api/_lib/inboundScreening.js';
import { normalizeSarvamAttemptId as normSarvamAttemptId } from '../api/_lib/sarvamClient.js';

function createMockWavBuffer(durationSec = 2, channels = 2, sampleRate = 16000) {
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const dataSize = Math.floor(byteRate * durationSec);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE((channels * bitsPerSample) / 8, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function createInMemoryDb(initialCollections = {}) {
  const store = new Map();
  for (const [col, docs] of Object.entries(initialCollections)) {
    const colMap = new Map();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, { ...data });
    }
    store.set(col, colMap);
  }

  const ensureCol = (col) => {
    if (!store.has(col)) store.set(col, new Map());
    return store.get(col);
  };

  const makeSnap = (col, id) => {
    const data = ensureCol(col).get(id);
    return {
      id,
      exists: Boolean(data),
      data: () => (data ? { ...data } : undefined),
      ref: {
        id,
        set: async (payload, opts) => {
          const map = ensureCol(col);
          const prev = map.get(id) || {};
          map.set(id, opts?.merge ? { ...prev, ...payload } : { ...payload });
        },
        delete: async () => {
          ensureCol(col).delete(id);
        },
      },
    };
  };

  return {
    _store: store,
    collection(col) {
      return {
        doc: (id) => ({
          id,
          get: async () => makeSnap(col, id),
          set: async (payload, opts) => {
            const map = ensureCol(col);
            const prev = map.get(id) || {};
            map.set(id, opts?.merge ? { ...prev, ...payload } : { ...payload });
          },
          delete: async () => {
            ensureCol(col).delete(id);
          },
        }),
        add: async (payload) => {
          const id = `auto_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
          ensureCol(col).set(id, { ...payload });
          return { id };
        },
        where(field, op, value) {
          const filters = [{ field, op, value }];
          const queryObj = {
            where(f2, op2, v2) {
              filters.push({ field: f2, op: op2, value: v2 });
              return queryObj;
            },
            limit() {
              return queryObj;
            },
            get: async () => {
              const map = ensureCol(col);
              const docs = [];
              for (const [id, docData] of map.entries()) {
                const match = filters.every((f) => f.op === '==' && docData[f.field] === f.value);
                if (match) docs.push(makeSnap(col, id));
              }
              return { empty: docs.length === 0, docs };
            },
          };
          return queryObj;
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        get: async (ref) => ref.get(),
        set: (ref, payload, opts) => ref.set(payload, opts),
      };
      return await fn(tx);
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Scenarios 1, 2, 3: English, Hindi, Marathi language normalization & transcripts
// ──────────────────────────────────────────────────────────────────────────────
test('Scenarios 1-3: Supports English, Hindi, and Marathi language config & transcript normalization', () => {
  assert.deepEqual(normalizeSarvamLanguage('Auto'), { label: 'Auto', code: 'en-IN' });
  assert.deepEqual(normalizeSarvamLanguage('English'), { label: 'English', code: 'en-IN' });
  assert.deepEqual(normalizeSarvamLanguage('hindi'), { label: 'Hindi', code: 'hi-IN' });
  assert.deepEqual(normalizeSarvamLanguage('mr-IN'), { label: 'Marathi', code: 'mr-IN' });

  const turns = normalizeSarvamTranscriptTurns([
    { turn_id: 1, role: 'assistant', content: 'नमस्कार, मी InterviewXpert मधून बोलत आहे.', language_name: 'Marathi' },
    { turn_id: 2, role: 'user', content: 'हो, मला ४ वर्षांचा अनुभव आहे.', language_name: 'Marathi' },
    { turn_id: 3, role: 'user', content: 'मेरा notice period 30 days है।', language_name: 'Hindi' },
  ]);

  assert.equal(turns.length, 3);
  assert.equal(turns[0].speaker, 'ai');
  assert.equal(turns[1].speaker, 'candidate');
  assert.equal(turns[1].language, 'Marathi');
  assert.equal(turns[2].language, 'Hindi');
});

// ──────────────────────────────────────────────────────────────────────────────
// Scenarios 4, 5, 6: Experience levels (2y, 8y) & missing resume grounding
// ──────────────────────────────────────────────────────────────────────────────
test('Scenarios 4-6: Grounded question generation for 2y, 8y, and missing resume without fabrication', async () => {
  const prevBedrock = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.BEDROCK_API_KEY;

  try {
    const job = {
      id: 'job_react',
      title: 'Senior React Developer',
      companyName: 'Acme Digital',
      skills: ['React', 'Next.js', 'TypeScript', 'MongoDB'],
      minExperience: 4,
      location: 'Pune',
      description: 'Build performant Next.js applications and resilient REST integrations.',
    };

    // 2 years experience
    const cand2y = {
      id: 'c_2y',
      name: 'Rohan Sharma',
      email: 'rohan@example.com',
      phone: '9876543210',
      totalExperienceYears: 2,
      currentTitle: 'Frontend Developer',
      currentCompanyName: 'PixelWorks',
      skills: ['React', 'TypeScript'],
      projects: [{ name: 'E-commerce Checkout Flow', description: 'Built payment retry state' }],
    };
    const res2y = await generatePersonalizedScreeningQuestions(cand2y, job, 'English');
    assert.ok(res2y.questions.length >= 6);
    assert.ok(res2y.questions.some((q) => q.question.includes('PixelWorks')));
    assert.ok(res2y.questions.some((q) => q.question.includes('E-commerce Checkout Flow')));
    assert.ok(res2y.questions.some((q) => q.category === 'notice_period'));
    assert.ok(res2y.questions.some((q) => q.category === 'current_location'));
    assert.ok(res2y.questions.some((q) => q.category === 'salary_expectation'));

    // 8 years experience
    const cand8y = {
      id: 'c_8y',
      name: 'Meera Kulkarni',
      totalExperienceYears: 8,
      currentTitle: 'Staff Frontend Engineer',
      currentCompanyName: 'CloudScale India',
      skills: ['React', 'Next.js', 'TypeScript'],
    };
    const res8y = await generatePersonalizedScreeningQuestions(cand8y, job, 'Marathi');
    assert.ok(res8y.questions.some((q) => q.question.includes('CloudScale India')));

    // Missing resume info (Scenario 6) - must NOT invent companies or projects
    const candMissing = {
      id: 'c_missing',
      name: 'Anita Verma',
      phone: '9876543211',
      skills: [],
      resumeText: '',
    };
    const resMissing = await generatePersonalizedScreeningQuestions(candMissing, job, 'Hindi');
    assert.equal(resMissing.context.resume_analysis_status, 'missing');
    assert.ok(resMissing.questions.length >= 6);
    assert.ok(!resMissing.questions.some((q) => /ABC|Google|Microsoft/i.test(q.question)));

    // Privacy check: buildSarvamAgentVariables must NEVER leak full email or raw PII
    const vars = buildSarvamAgentVariables({
      screeningId: 'scr_1',
      ctx: res2y.context,
      questions: res2y.questions,
      preferredLanguage: 'English',
      maxDurationSeconds: 420,
    });
    assert.equal(vars.candidate_email, undefined);
    assert.ok(!JSON.stringify(vars).includes('rohan@example.com'));
  } finally {
    if (prevBedrock) process.env.ANTHROPIC_API_KEY = prevBedrock;
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// Scenarios 7, 8, 9: No answer, consent rejected, mid-call disconnect
// ──────────────────────────────────────────────────────────────────────────────
test('Scenarios 7-9: Handles no_answer, consent_declined, and mid-call disconnect without fabricating answers', async () => {
  // Scenario 7: Candidate does not answer
  const noAnsDb = createInMemoryDb({
    ai_screenings: {
      scr_noans: {
        id: 'scr_noans',
        team_id: 'team_1',
        recruiter_id: 'rec_1',
        call_status: 'initiated',
        recording_status: 'pending',
        questions_json: [{ id: 'q1', category: 'experience', question: 'Tell me about your work?' }],
      },
    },
  });

  const noAnsDoc = await noAnsDb.collection('ai_screenings').doc('scr_noans').get();
  const updatedNoAns = await processCompletedOrUpdatedAttempt({
    db: noAnsDb,
    screeningDocRef: noAnsDoc.ref,
    screeningData: noAnsDoc.data(),
    sarvamPayload: {
      attempt_id: 'att_noans',
      status: 'no_answer',
      interaction_id: null,
      duration: 0,
    },
    allowShortRecordingWait: false,
  });
  assert.equal(updatedNoAns.call_status, 'no_answer');
  assert.equal(updatedNoAns.recording_status, 'not_applicable');
  assert.equal(updatedNoAns.extracted_answers_json.notice_period, null);

  // Scenario 8: Candidate rejects recording consent on call
  const declinedStatus = mapSarvamStatus('connected', 18, {
    recording_consent_confirmed: false,
    call_outcome: 'consent_declined',
  });
  assert.equal(declinedStatus, 'consent_declined');

  const declinedExtract = await extractStructuredScreeningResult({
    callStatus: 'consent_declined',
    transcriptTurns: [{ turn_id: 1, speaker: 'candidate', original_text: 'No, I do not want recording.' }],
    finalAgentVariables: { recording_consent_confirmed: false },
    questions: [],
    candidateContext: {},
    preferredLanguage: 'English',
  });
  assert.equal(declinedExtract.extractedAnswers.notice_period, null);
  assert.equal(declinedExtract.extractedAnswers.salary_expectation, null);

  // Scenario 9: Candidate disconnects mid-call
  const disconnectedStatus = mapSarvamStatus('connected', 45, {}, { disconnect_reason: 'caller_disconnected' });
  assert.equal(disconnectedStatus, 'disconnected');
  assert.equal(isConnectedCallStatus('disconnected'), true);
});

// ──────────────────────────────────────────────────────────────────────────────
// Scenario 10: Webhook HMAC verification & duplicate delivery idempotency
// ──────────────────────────────────────────────────────────────────────────────
test('Scenario 10: Verifies Sarvam HMAC-SHA256 webhook signature and rejects tampered payloads', () => {
  const secret = 'whsec_test_secret_123456';
  const ts = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(
    JSON.stringify({ attempt_id: 'att_1', status: 'connected', interaction_id: '20261203/abc' }),
    'utf8'
  );

  const hex = crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), rawBody]))
    .digest('hex');

  const validRes = verifySarvamWebhookSignature({
    rawBodyBuffer: rawBody,
    signatureHeader: `sha256=${hex}`,
    timestampHeader: ts,
    secret,
  });
  assert.equal(validRes.valid, true);

  const invalidRes = verifySarvamWebhookSignature({
    rawBodyBuffer: Buffer.from('{"tampered":true}', 'utf8'),
    signatureHeader: `sha256=${hex}`,
    timestampHeader: ts,
    secret,
  });
  assert.equal(invalidRes.valid, false);
});

// ──────────────────────────────────────────────────────────────────────────────
// Scenario 11: Recording delayed backoff & WAV header verification
// ──────────────────────────────────────────────────────────────────────────────
test('Scenario 11: Computes controlled exponential backoff for delayed recordings and parses dual-channel WAV metadata', () => {
  assert.equal(computeNextRetryDelayMs(0), 15_000);
  assert.equal(computeNextRetryDelayMs(1), 45_000);
  assert.equal(computeNextRetryDelayMs(2), 120_000);
  assert.equal(computeNextRetryDelayMs(3), 300_000);
  assert.equal(computeNextRetryDelayMs(4), 600_000);

  const wavBuf = createMockWavBuffer(4, 2, 16000);
  const meta = parseWavMetadata(wavBuf);
  assert.equal(meta.isWav, true);
  assert.equal(meta.channels, 2);
  assert.equal(meta.sampleRate, 16000);
  assert.equal(meta.durationSeconds, 4);
});

// ──────────────────────────────────────────────────────────────────────────────
// Scenario 12: Authorization, consent gate, duplicate prevention & cost controls
// ──────────────────────────────────────────────────────────────────────────────
test('Scenario 12 & Security: Blocks cross-recruiter access, missing consent, invalid phone, and duplicate calls', async () => {
  const screening = {
    id: 'scr_99',
    recruiter_id: 'rec_owner_1',
    team_id: 'team_alpha',
  };

  assert.equal(
    canAccessRecord({ uid: 'rec_owner_1', teamId: 'team_alpha', isAdmin: false }, screening),
    true
  );
  assert.equal(
    canAccessRecord({ uid: 'rec_teammate', teamId: 'team_alpha', isAdmin: false }, screening),
    true
  );
  assert.equal(
    canAccessRecord({ uid: 'rec_other', teamId: 'team_beta', isAdmin: false }, screening),
    false
  );
  assert.equal(
    canAccessRecord({ uid: 'admin_1', teamId: 'admin_team', isAdmin: true }, screening),
    true
  );

  // Phone normalization
  assert.equal(normalizePhoneToE164('9876543210'), '+919876543210');
  assert.equal(normalizePhoneToE164('09876543210'), '+919876543210');
  assert.equal(normalizePhoneToE164('12345'), null);

  // Eligibility blocks without consent and duplicate calls
  const db = createInMemoryDb({
    ai_screenings: {
      scr_active: {
        id: 'scr_active',
        candidate_id: 'cand_dup',
        job_id: 'job_1',
        call_status: 'in_progress',
        created_at_ms: Date.now(),
      },
    },
  });

  // Default behavior: pending candidates meeting JD match are eligible pre-call (verbal consent captured on call),
  // while declined/revoked candidates remain blocked.
  const qualifiedPendingCandidate = {
    id: 'cand_1',
    name: 'Pending Consent',
    phone: '9876543210',
    skills: ['React'],
    totalExperienceYears: 3,
    matchScore: 75,
    aiCallConsentStatus: 'pending',
  };
  const reactJob = { id: 'job_1', title: 'React Dev', skills: ['React'] };

  const pendingAllowed = await validateCallEligibility({
    db,
    actor: { uid: 'rec_1', teamId: 'team_1' },
    candidate: qualifiedPendingCandidate,
    candidateId: 'cand_1',
    job: reactJob,
    jobId: 'job_1',
  });
  assert.equal(pendingAllowed.e164Phone, '+919876543210');
  assert.equal(pendingAllowed.consent.status, 'pending');

  await assert.rejects(
    validateCallEligibility({
      db,
      actor: { uid: 'rec_1', teamId: 'team_1' },
      candidate: { id: 'cand_declined', name: 'Declined', phone: '9876543210', aiCallConsentStatus: 'declined' },
      candidateId: 'cand_declined',
      job: reactJob,
      jobId: 'job_1',
    }),
    (err) => err.code === 'CONSENT_DECLINED'
  );

  // Strict pre-call consent mode still blocks pending candidates when enabled
  const prevStrictConsent = process.env.SARVAM_REQUIRE_PRECALL_CONSENT;
  process.env.SARVAM_REQUIRE_PRECALL_CONSENT = 'true';
  try {
    await assert.rejects(
      validateCallEligibility({
        db,
        actor: { uid: 'rec_1', teamId: 'team_1' },
        candidate: qualifiedPendingCandidate,
        candidateId: 'cand_1',
        job: reactJob,
        jobId: 'job_1',
      }),
      (err) => err.code === 'CONSENT_REQUIRED'
    );
  } finally {
    if (prevStrictConsent === undefined) {
      delete process.env.SARVAM_REQUIRE_PRECALL_CONSENT;
    } else {
      process.env.SARVAM_REQUIRE_PRECALL_CONSENT = prevStrictConsent;
    }
  }

  await assert.rejects(
    validateCallEligibility({
      db,
      actor: { uid: 'rec_1', teamId: 'team_1' },
      candidate: {
        id: 'cand_dup',
        name: 'Active Call',
        phone: '9876543210',
        skills: ['React'],
        matchScore: 80,
        aiCallConsentStatus: 'granted',
      },
      candidateId: 'cand_dup',
      job: reactJob,
      jobId: 'job_1',
    }),
    (err) => err.code === 'DUPLICATE_ACTIVE_CALL'
  );

  // Cost estimation (₹3.50 AI + ₹0.40 telephony = ₹3.90 base + ₹2.00 profit = ₹5.90/min)
  const costZero = computeEstimatedCostInr(0);
  assert.equal(costZero.totalCostInr, 0);

  const cost = computeEstimatedCostInr(125); // 3 billable minutes
  assert.equal(cost.billableMinutes, 3);
  assert.equal(cost.sarvamCostInr, 10.5);
  assert.equal(cost.telephonyCostInr, 1.2);
  assert.equal(cost.baseCostInr, 11.7);
  assert.equal(cost.marginInr, 6);
  assert.equal(cost.totalCostInr, 17.7);

  const cost5m = computeEstimatedCostInr(300); // 5 billable minutes
  assert.equal(cost5m.billableMinutes, 5);
  assert.equal(cost5m.marginInr, 10);
  assert.equal(cost5m.totalCostInr, 29.5);
});

test('Scenario 13: Sarvam outbound payload includes webhook_config.url and surfaces 422 details cleanly', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
    SARVAM_WEBHOOK_ID: process.env.SARVAM_WEBHOOK_ID,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_1';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';
  process.env.SARVAM_WEBHOOK_ID = 'wh_123';

  let sentBody = null;
  try {
    global.fetch = async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ attempt_id: 'att_success_1' }),
      };
    };

    const res = await createSarvamOutboundCall({
      candidatePhone: '9876543210',
      agentVariables: { candidate_name: 'Aaradhya' },
      webhookUrl: 'https://www.interviewxpert.in/api/ai-screening/webhook',
      metadata: { screening_id: 'scr_test_1' },
    });

    assert.equal(res.attemptId, 'att_success_1');
    assert.equal(sentBody.webhook_config.url, 'https://www.interviewxpert.in/api/ai-screening/webhook');
    assert.equal(sentBody.webhook_config.webhook_id, undefined);
    assert.equal(sentBody.user_config.user_phone_number, '+919876543210');

    global.fetch = async () => ({
      ok: false,
      status: 422,
      text: async () =>
        JSON.stringify({
          error: {
            message: '(422) Invalid Parameter',
            type: 'invalid_parameter',
            code: 422,
            data: { details: 'app_config.agent_variables: Invalid parameter details' },
          },
        }),
    });

    await assert.rejects(
      createSarvamOutboundCall({
        candidatePhone: '9876543210',
        agentVariables: {},
        webhookUrl: 'https://www.interviewxpert.in/api/ai-screening/webhook',
      }),
      (err) => err.statusCode === 422 && err.message.includes('Invalid parameter details')
    );
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 14: On-start hook resolves active screening via user_identifier phone fallback', async () => {
  const now = Date.now();
  const db = createInMemoryDb({
    ai_screenings: {
      scr_old: {
        id: 'scr_old',
        candidate_phone: '+919876543210',
        call_status: 'completed',
        created_at_ms: now - 300_000,
      },
      scr_active_latest: {
        id: 'scr_active_latest',
        candidate_phone: '+919876543210',
        call_status: 'initiated',
        created_at_ms: now - 15_000,
      },
    },
  });

  const matchedByPhone = await resolveOnStartScreeningDoc(db, { user_identifier: '9876543210' });
  assert.equal(matchedByPhone?.id, 'scr_active_latest');

  const matchedById = await resolveOnStartScreeningDoc(db, { screening_id: 'scr_old', user_identifier: '9876543210' });
  assert.equal(matchedById?.id, 'scr_old');
});

test('Scenario 15: Sarvam outbound retries once after pruning unconfigured agent_variables on 422', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_1';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';

  const bodies = [];
  try {
    global.fetch = async (_url, opts) => {
      const parsed = JSON.parse(opts.body);
      bodies.push(parsed);
      if (bodies.length === 1) {
        return {
          ok: false,
          status: 422,
          text: async () =>
            JSON.stringify({
              detail: "Agent variables '{'screening_id', 'candidate_name'}' not found in agent variables of app 'app_1'",
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ attempt_id: 'att_pruned_1' }),
      };
    };

    const res = await createSarvamOutboundCall({
      candidatePhone: '9876543210',
      agentVariables: {
        screening_id: 'scr_1',
        candidate_name: 'Aaradhya',
        user_name: 'Aaradhya',
        job_title: 'React Dev',
        job_location: 'Pune',
      },
      webhookUrl: 'https://www.interviewxpert.in/api/ai-screening/webhook',
    });

    assert.equal(res.attemptId, 'att_pruned_1');
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1].app_config.agent_variables, {
      user_name: 'Aaradhya',
      job_title: 'React Dev',
      job_location: 'Pune',
    });
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 16: Webhook lookup matches attempt_id for unsigned wake-up & rejects mismatched IDs', async () => {
  const db = createInMemoryDb({
    ai_screenings: {
      scr_real_1: {
        id: 'scr_real_1',
        sarvam_attempt_id: 'att_real_999',
        sarvam_interaction_id: null,
        call_status: 'initiated',
      },
    },
  });

  const matched = await locateScreeningForWebhook(db, {
    metadataScreeningId: 'scr_real_1',
    attemptId: 'att_real_999',
    interactionId: null,
  });
  assert.equal(matched?.id, 'scr_real_1');

  const unmatched = await locateScreeningForWebhook(db, {
    metadataScreeningId: 'scr_unknown',
    attemptId: 'att_fake',
    interactionId: null,
  });
  assert.equal(unmatched, null);
});

test('Scenario 17: Grounded 10-point scorecard evaluates connected Q&A + resume matches without fabricating failed calls', async () => {
  const noAnswerCard = buildDeterministicGroundedScorecard({
    callStatus: 'no_answer',
    transcriptTurns: [],
    extractedAnswers: null,
    candidateContext: { required_skills: ['React', 'Node.js'] },
  });
  assert.equal(noAnswerCard.overall_score, 0);
  assert.equal(noAnswerCard.score_band, 'Not Evaluated');
  assert.equal(noAnswerCard.scorer, 'not_evaluated');
  assert.deepEqual(noAnswerCard.dimensions, []);

  const connectedCard = buildDeterministicGroundedScorecard({
    callStatus: 'completed',
    transcriptTurns: [
      { speaker: 'ai', original_text: 'Tell me about your React and Node experience.' },
      {
        speaker: 'candidate',
        original_text:
          'I built production React, TypeScript, and Node.js backend services with PostgreSQL over 3 years at ABC Corp.',
      },
      { speaker: 'ai', original_text: 'What is your notice period and location?' },
      {
        speaker: 'candidate',
        original_text: 'My notice period is 15 days and I am based in Pune. Expecting 12 LPA.',
      },
    ],
    extractedAnswers: {
      notice_period: '15 days',
      current_location: 'Pune',
      total_experience: '3 years',
      current_company: 'ABC Corp',
      technical_skills: ['React', 'TypeScript', 'Node.js'],
      project_experience: ['ATS Platform'],
      salary_expectation: '12 LPA',
      job_interest: 'Yes, very interested',
      preferred_language: 'English',
      qa_pairs: [
        {
          question: 'Tell me about React and Node experience.',
          candidate_answer: '3 years building React, TypeScript, and Node.js APIs.',
          answered: true,
        },
        {
          question: 'What is your notice period and location?',
          candidate_answer: '15 days notice, Pune.',
          answered: true,
        },
      ],
    },
    candidateContext: {
      resume_analysis_status: 'analyzed',
      total_experience_years: 3,
      current_company: 'ABC Corp',
      technical_skills: ['React', 'TypeScript', 'Node.js'],
      projects: ['ATS Platform'],
      required_skills: ['React', 'TypeScript', 'Node.js'],
    },
  });

  assert.equal(connectedCard.max_score, 10);
  assert.equal(connectedCard.dimensions.length, 5);
  assert.ok(connectedCard.overall_score >= 7.5 && connectedCard.overall_score <= 10);
  assert.equal(connectedCard.score_band, 'Strong Match');
  assert.equal(
    connectedCard.dimensions.reduce((s, d) => s + d.weight_percent, 0),
    100
  );

  const normalized = normalizeScorecard({
    overall_score: 99,
    dimensions: [{ key: 'resume_match', score: 8.4, rationale: 'Aligned resume.', evidence: ['ABC Corp'] }],
  });
  assert.equal(normalized.dimensions.length, 5);
  assert.ok(normalized.overall_score >= 0 && normalized.overall_score <= 10);
});

test('Scenario 18: Public share token lookup and read-only serialization strip recruiter controls and costs', async () => {
  const db = createInMemoryDb({
    ai_screenings: {
      scr_shared_1: {
        id: 'scr_shared_1',
        candidate_name: 'Aaradhya',
        job_title: 'Full Stack Developer',
        team_id: 'team_secret',
        recruiter_id: 'rec_secret',
        sarvam_attempt_id: 'att_secret',
        estimated_cost_inr: 17.1,
        recruiter_decision: 'Shortlist',
        recruiter_notes: 'Private internal note',
        recording_storage_key: 'ai-screenings/recordings/test.wav',
        recording_status: 'available',
        share_token: 'abc123def4567890fedcba0987654321',
        share_enabled: true,
        scorecard_json: { overall_score: 8.1, max_score: 10, score_band: 'Strong Match', dimensions: [] },
      },
      scr_disabled_1: {
        id: 'scr_disabled_1',
        share_token: 'disabled1234567890abcdef12345678',
        share_enabled: false,
      },
    },
  });

  const found = await locatePublicScreeningByToken(db, 'abc123def4567890fedcba0987654321');
  assert.equal(found?.data?.id, 'scr_shared_1');

  const disabled = await locatePublicScreeningByToken(db, 'disabled1234567890abcdef12345678');
  assert.equal(disabled, null);

  const shortRejected = await locatePublicScreeningByToken(db, 'short');
  assert.equal(shortRejected, null);

  const sanitized = serializePublicSharedScreening(found.data);
  assert.equal(sanitized.is_public_shared, true);
  assert.equal(sanitized.candidate_name, 'Aaradhya');
  assert.equal(sanitized.has_recording, true);
  assert.equal(sanitized.scorecard_json.overall_score, 8.1);
  assert.equal(sanitized.recruiter_decision, null);
  assert.equal(sanitized.recruiter_notes, '');
  assert.equal(sanitized.estimated_cost_inr, undefined);
  assert.equal(sanitized.team_id, undefined);
  assert.equal(sanitized.recruiter_id, undefined);
  assert.equal(sanitized.recording_storage_key, undefined);
});

test('Scenario 19: Question count scales down strictly for 3-min/5-min caps and selects strict duration agent variables', async () => {
  const prevBedrock = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.BEDROCK_API_KEY;

  try {
    const job = {
      id: 'job_1',
      title: 'Full Stack Developer',
      skills: ['React', 'Node.js', 'TypeScript', 'PostgreSQL'],
      salaryRange: '6 - 10 LPA',
      location: 'Pune',
    };
    const cand = {
      id: 'cand_1',
      name: 'Priya Nair',
      totalExperienceYears: 3,
      currentCompanyName: 'FinStack',
      skills: ['React', 'Node.js', 'TypeScript'],
    };

    const res3m = await generatePersonalizedScreeningQuestions(cand, job, 'Auto', {
      maxDurationSeconds: 180,
      preScreenPassed: false,
    });
    assert.ok(res3m.questions.length <= 4 && res3m.questions.length >= 3);

    const res3mPreScreened = await generatePersonalizedScreeningQuestions(
      {
        ...cand,
        preScreenStatus: 'passed',
        noticePeriod: '15 Days',
        expectedCTC: '8',
      },
      job,
      'Auto',
      { maxDurationSeconds: 180, preScreenPassed: true }
    );
    assert.ok(res3mPreScreened.questions.length <= 3);
    assert.ok(!res3mPreScreened.questions.some((q) => q.category === 'salary_expectation'));

    const res5m = await generatePersonalizedScreeningQuestions(cand, job, 'English', {
      maxDurationSeconds: 300,
    });
    assert.ok(res5m.questions.length <= 6);

    const vars3m = buildSarvamAgentVariables({
      screeningId: 'scr_3m',
      ctx: res3m.context,
      questions: res3m.questions,
      preferredLanguage: 'Auto',
      maxDurationSeconds: 180,
    });
    assert.equal(vars3m.max_duration_seconds, '180');
    assert.equal(vars3m.target_duration_minutes, '3');
    assert.equal(vars3m.soft_wrap_up_seconds, '145');
    assert.ok(vars3m.opening_greeting.includes('Is this a good time to talk, and which language are you comfortable with — English, Hindi, or Marathi?'));
    assert.ok(vars3m.strict_time_limit_prompt.includes('end_call'));
    assert.ok(vars3m.screening_questions.includes('STRICT 3-MINUTE BUDGET (180s MAX)'));
  } finally {
    if (prevBedrock) process.env.ANTHROPIC_API_KEY = prevBedrock;
  }

  // Test optional duration-specific Sarvam agent routing (SARVAM_APP_ID_3M / 5M)
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_APP_ID_3M: process.env.SARVAM_APP_ID_3M,
    SARVAM_APP_ID_5M: process.env.SARVAM_APP_ID_5M,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_default';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_APP_ID_3M = 'app_3m_strict';
  process.env.SARVAM_APP_ID_5M = 'app_5m_strict';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';

  const seenAppIds = [];
  try {
    global.fetch = async (_url, opts) => {
      const parsed = JSON.parse(opts.body);
      seenAppIds.push(parsed.app_config.app_id);
      return { ok: true, status: 200, text: async () => JSON.stringify({ attempt_id: 'att_dur_1' }) };
    };
    await createSarvamOutboundCall({ candidatePhone: '9876543210', agentVariables: {}, maxDurationSeconds: 180 });
    await createSarvamOutboundCall({ candidatePhone: '9876543210', agentVariables: {}, maxDurationSeconds: 300 });
    assert.deepEqual(seenAppIds, ['app_3m_strict', 'app_5m_strict']);
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 20-21: Auto-screen blocks <60% match and CTC/Notice/Location disqualifiers unless WhatsApp pre-screen passed', async () => {
  assert.equal(parseSalaryBudgetInrLpa('6 - 10 LPA'), 10);
  assert.equal(parseSalaryBudgetInrLpa('80,000 / month'), 9.6);
  assert.equal(parseSalaryBudgetInrLpa('1200000'), 12);
  assert.equal(parseNoticeDays('2 months'), 60);
  assert.equal(parseNoticeDays('Immediate'), 0);

  const job = {
    id: 'job_fs',
    title: 'Senior React TypeScript Engineer',
    skills: ['React', 'TypeScript', 'Next.js', 'GraphQL'],
    minExperience: 3,
    salaryRange: '6 - 8 LPA',
    maxNoticeDays: 30,
    location: 'Pune',
  };

  // Disqualifier check: candidate expects 2x budget (16 LPA vs 8 LPA) -> disqualified
  const budgetFail = evaluatePreScreenDisqualifiers({
    answers: {
      current_ctc_lpa: '12',
      expected_ctc_lpa: '16',
      notice_period_days: 15,
      current_location: 'Pune',
      open_to_relocate: 'yes',
      willing_ai_call: true,
    },
    job,
  });
  assert.equal(budgetFail.passed, false);
  assert.ok(budgetFail.reasons.some((r) => r.includes('exceeds job budget')));

  const noticeFail = evaluatePreScreenDisqualifiers({
    answers: {
      expected_ctc_lpa: '7.5',
      notice_period_days: 60,
      current_location: 'Pune',
      open_to_relocate: 'yes',
      willing_ai_call: true,
    },
    job,
  });
  assert.equal(noticeFail.passed, false);
  assert.ok(noticeFail.reasons.some((r) => r.includes('exceeds limit')));

  const goodPreScreen = evaluatePreScreenDisqualifiers({
    answers: {
      expected_ctc_lpa: '8',
      notice_period_days: 15,
      current_location: 'Pune',
      open_to_relocate: 'yes',
      willing_ai_call: true,
    },
    job,
  });
  assert.equal(goodPreScreen.passed, true);

  // Match threshold gating in validateCallEligibility
  const db = createInMemoryDb({
    ai_prescreens: {
      tok_passed: {
        token: 'tok_passed',
        candidate_id: 'cand_low_but_prescreened',
        job_id: 'job_fs',
        status: 'passed',
        answers: {
          current_ctc_lpa: '5',
          expected_ctc_lpa: '7',
          notice_period_days: 15,
          notice_period_label: '15 Days',
          current_location: 'Pune',
        },
      },
      tok_disqualified: {
        token: 'tok_disqualified',
        candidate_id: 'cand_strong_over_budget',
        job_id: 'job_fs',
        status: 'disqualified',
        disqualification_reasons: ['Expected CTC (₹16 LPA) exceeds job budget (₹8 LPA).'],
      },
    },
  });

  const lowMatch = computeResumeJdMatchScore(
    { id: 'cand_low', skills: ['Java'], totalExperienceYears: 1 },
    job
  );
  assert.ok(lowMatch.overallScore < 60);

  await assert.rejects(
    validateCallEligibility({
      db,
      actor: { uid: 'rec_1', teamId: 'team_1' },
      candidate: { id: 'cand_low', name: 'Java Junior', phone: '9876543210', skills: ['Java'], totalExperienceYears: 1 },
      candidateId: 'cand_low',
      job,
      jobId: 'job_fs',
    }),
    (err) => err.code === 'LOW_MATCH_SCORE'
  );

  // Low-match candidate who passed WhatsApp pre-screen is eligible without manual override
  const allowedViaPreScreen = await validateCallEligibility({
    db,
    actor: { uid: 'rec_1', teamId: 'team_1' },
    candidate: { id: 'cand_low_but_prescreened', name: 'PreScreened Fit', phone: '9876543210', skills: ['Java'], totalExperienceYears: 1 },
    candidateId: 'cand_low_but_prescreened',
    job,
    jobId: 'job_fs',
  });
  assert.equal(allowedViaPreScreen.preScreen.status, 'passed');

  // Strong-match candidate asking 2x budget in WhatsApp pre-screen is blocked BEFORE wasting a call
  await assert.rejects(
    validateCallEligibility({
      db,
      actor: { uid: 'rec_1', teamId: 'team_1' },
      candidate: {
        id: 'cand_strong_over_budget',
        name: 'Expensive Senior',
        phone: '9876543210',
        skills: ['React', 'TypeScript', 'Next.js', 'GraphQL'],
        totalExperienceYears: 5,
      },
      candidateId: 'cand_strong_over_budget',
      job,
      jobId: 'job_fs',
    }),
    (err) => err.code === 'PRESCREEN_DISQUALIFIED'
  );
});

test('Scenario 22: Unanswered / failed calls bypass 15-min cooldown while active and completed calls remain blocked', async () => {
  const job = {
    id: 'job_retry',
    title: 'React Developer',
    skills: ['React', 'TypeScript'],
    recruiterUID: 'rec_1',
    teamId: 'team_1',
  };
  const cand = {
    id: 'cand_retry',
    name: 'Rohan Sharma',
    phone: '9876543210',
    skills: ['React', 'TypeScript'],
    recruiterUID: 'rec_1',
    teamId: 'team_1',
  };
  const actor = { uid: 'rec_1', name: 'Recruiter', teamId: 'team_1' };

  for (const status of ['no_answer', 'busy', 'failed', 'disconnected', 'scheduled', 'cancelled']) {
    const db = createInMemoryDb({
      ai_screenings: {
        scr_prev: {
          id: 'scr_prev',
          candidate_id: 'cand_retry',
          job_id: 'job_retry',
          call_status: status,
          created_at_ms: Date.now() - 30_000,
        },
      },
    });
    const elig = await validateCallEligibility({
      db,
      actor,
      candidate: cand,
      candidateId: 'cand_retry',
      job,
      jobId: 'job_retry',
    });
    assert.equal(elig.e164Phone, '+919876543210', `Expected retryable status ${status} to bypass cooldown`);
  }

  // Completed call within cooldown window still prevents accidental double-billing
  const dbCompleted = createInMemoryDb({
    ai_screenings: {
      scr_done: {
        id: 'scr_done',
        candidate_id: 'cand_retry',
        job_id: 'job_retry',
        call_status: 'completed',
        created_at_ms: Date.now() - 30_000,
      },
    },
  });
  await assert.rejects(
    validateCallEligibility({
      db: dbCompleted,
      actor,
      candidate: cand,
      candidateId: 'cand_retry',
      job,
      jobId: 'job_retry',
    }),
    (err) => err.code === 'DUPLICATE_COOLDOWN'
  );

  // Active call still blocks duplicate call
  const dbActive = createInMemoryDb({
    ai_screenings: {
      scr_ring: {
        id: 'scr_ring',
        candidate_id: 'cand_retry',
        job_id: 'job_retry',
        call_status: 'ringing',
        created_at_ms: Date.now() - 10_000,
      },
    },
  });
  await assert.rejects(
    validateCallEligibility({
      db: dbActive,
      actor,
      candidate: cand,
      candidateId: 'cand_retry',
      job,
      jobId: 'job_retry',
    }),
    (err) => err.code === 'DUPLICATE_ACTIVE_CALL'
  );
});

test('Scenario 23: End-to-end reschedule workflow (schedule, update time, cancel, and dial due/immediate call)', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_default';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918035000000';

  const outboundAttemptIds = [];
  global.fetch = async (url) => {
    const attemptId = `att_resched_${outboundAttemptIds.length + 1}`;
    outboundAttemptIds.push({ url: String(url), attemptId });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ attempt_id: attemptId }),
    };
  };

  try {
    const actor = {
      uid: 'rec_1',
      name: 'Neha HR',
      email: 'neha@example.com',
      role: 'recruiter',
      teamId: 'team_1',
    };
    const nowMs = Date.now();
    const db = createInMemoryDb({
      resumeDumpCandidates: {
        cand_noans: {
          id: 'cand_noans',
          name: 'Amit Kulkarni',
          email: 'amit@example.com',
          phone: '9876501234',
          skills: ['React', 'Node.js'],
          totalExperienceYears: 4,
          recruiterUID: 'rec_1',
          teamId: 'team_1',
        },
      },
      jobs: {
        job_fe: {
          id: 'job_fe',
          title: 'Frontend Engineer',
          companyName: 'InterviewXpert',
          skills: ['React', 'Node.js'],
          recruiterUID: 'rec_1',
          teamId: 'team_1',
        },
      },
      ai_screenings: {
        scr_missed: {
          id: 'scr_missed',
          candidate_id: 'cand_noans',
          candidate_email: 'amit@example.com',
          candidate_name: 'Amit Kulkarni',
          candidate_phone: '+919876501234',
          job_id: 'job_fe',
          job_title: 'Frontend Engineer',
          company_name: 'InterviewXpert',
          recruiter_id: 'rec_1',
          team_id: 'team_1',
          language: 'Auto',
          max_duration_seconds: 180,
          call_status: 'no_answer',
          match_score: 85,
          attempt_number: 1,
          questions_json: [
            { id: 'q_1', category: 'job_specific', question: 'Tell me about your React experience.' },
          ],
          created_at_ms: nowMs - 60_000,
        },
      },
    });

    // Reject past timestamps
    await assert.rejects(
      executeRescheduleAction({
        db,
        actor,
        screeningId: 'scr_missed',
        body: {
          mode: 'schedule',
          scheduledAtIso: new Date(nowMs - 3600_000).toISOString(),
        },
      }),
      (err) => err.code === 'INVALID_SCHEDULE_TIME'
    );

    // 1. Schedule a retry for +2 hours
    const slot1Iso = new Date(nowMs + 2 * 3600_000).toISOString();
    const scheduledRes = await executeRescheduleAction({
      db,
      actor,
      screeningId: 'scr_missed',
      body: {
        mode: 'schedule',
        scheduledAtIso: slot1Iso,
        note: 'Missed ring 1, retry afternoon',
      },
    });

    assert.equal(scheduledRes.success, true);
    assert.equal(scheduledRes.mode, 'schedule');
    assert.equal(scheduledRes.screening.call_status, 'scheduled');
    assert.equal(scheduledRes.screening.rescheduled_from_id, 'scr_missed');
    assert.equal(scheduledRes.screening.attempt_number, 2);
    assert.ok(scheduledRes.whatsappMessage.includes('Amit Kulkarni'));

    const parentSnap = await db.collection('ai_screenings').doc('scr_missed').get();
    assert.equal(parentSnap.data().rescheduled_to_id, scheduledRes.screening.id);
    assert.equal(outboundAttemptIds.length, 0, 'Scheduling later must not place Sarvam call yet');

    // 2. Edit the scheduled slot time in-place without creating duplicate scheduled record
    const slot2Iso = new Date(nowMs + 4 * 3600_000).toISOString();
    const updatedSlot = await executeRescheduleAction({
      db,
      actor,
      screeningId: scheduledRes.screening.id,
      body: {
        mode: 'schedule',
        scheduledAtIso: slot2Iso,
        language: 'Hindi',
      },
    });
    assert.equal(updatedSlot.screening.id, scheduledRes.screening.id);
    assert.equal(updatedSlot.screening.language, 'Hindi');
    assert.equal(updatedSlot.screening.scheduled_for, slot2Iso);

    // 3. Simulate slot becoming due & execute via due processor
    await db.collection('ai_screenings').doc(scheduledRes.screening.id).set(
      { scheduled_for_ms: Date.now() - 5_000 },
      { merge: true }
    );
    const dueRun = await executeDueScheduledScreenings({ db, actor });
    assert.equal(dueRun.totalDueFound, 1);
    assert.equal(dueRun.executedCount, 1);
    assert.equal(dueRun.executed[0].id, scheduledRes.screening.id);
    assert.equal(dueRun.executed[0].call_status, 'initiated');
    assert.equal(dueRun.executed[0].sarvam_attempt_id, 'att_resched_1');
    assert.equal(outboundAttemptIds.length, 1);

    // 4. Active initiated call blocks reschedule until it ends in no_answer
    await assert.rejects(
      executeRescheduleAction({
        db,
        actor,
        screeningId: 'scr_missed',
        body: { mode: 'schedule', scheduledAtIso: new Date(Date.now() + 5 * 3600_000).toISOString() },
      }),
      (err) => err.code === 'DUPLICATE_ACTIVE_CALL'
    );

    // Mark attempt #2 as no_answer, then schedule attempt #3 and cancel it
    await db.collection('ai_screenings').doc(scheduledRes.screening.id).set(
      { call_status: 'no_answer' },
      { merge: true }
    );
    const futureIso = new Date(Date.now() + 5 * 3600_000).toISOString();
    const secondSched = await executeRescheduleAction({
      db,
      actor,
      screeningId: 'scr_missed',
      body: { mode: 'schedule', scheduledAtIso: futureIso },
    });
    const cancelled = await executeRescheduleAction({
      db,
      actor,
      screeningId: secondSched.screening.id,
      method: 'DELETE',
    });
    assert.equal(cancelled.mode, 'cancel');
    assert.equal(cancelled.screening.call_status, 'cancelled');

    // 5. Immediate Call Right Now directly from no_answer
    const dialNowRes = await executeRescheduleAction({
      db,
      actor,
      screeningId: 'scr_missed',
      body: { mode: 'call_now' },
    });
    assert.equal(dialNowRes.mode, 'call_now');
    assert.equal(dialNowRes.screening.call_status, 'initiated');
    assert.equal(dialNowRes.screening.rescheduled_from_id, 'scr_missed');
    assert.equal(outboundAttemptIds.length, 2);
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 24: Unsigned attempt_id webhook applies live ringing and instant busy/failure status even when Analytics lags', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_default';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918035000000';

  // Simulate Analytics API lagging behind live webhook by returning empty items
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ items: [] }),
  });

  try {
    const db = createInMemoryDb({
      ai_screenings: {
        scr_fast_1: {
          id: 'scr_fast_1',
          sarvam_attempt_id: 'att_fast_1',
          sarvam_agent_id: 'app_3m_fast',
          call_status: 'initiated',
          team_id: 'team_1',
          language: 'Auto',
          questions_json: [],
          sanitized_context_json: {},
          created_at_ms: Date.now() - 5_000,
          updated_at_ms: Date.now() - 5_000,
        },
      },
    });

    const snap1 = await db.collection('ai_screenings').doc('scr_fast_1').get();
    const ringRes = await reconcileUnsignedAttemptWebhook({
      db,
      screeningSnap: snap1,
      attemptId: 'att_fast_1',
      webhookBody: { attempt_id: 'att_fast_1', status: 'ringing' },
    });
    assert.equal(ringRes.verifiedVia, 'attempt_id_live_webhook');
    assert.equal(ringRes.synced.call_status, 'ringing');

    const snap2 = await db.collection('ai_screenings').doc('scr_fast_1').get();
    const busyRes = await reconcileUnsignedAttemptWebhook({
      db,
      screeningSnap: snap2,
      attemptId: 'att_fast_1',
      webhookBody: {
        attempt_id: 'att_fast_1',
        status: 'User Busy',
        failure_reason: 'Callee declined / line busy',
      },
    });
    assert.equal(busyRes.verifiedVia, 'attempt_id_fast_webhook');
    assert.equal(busyRes.synced.call_status, 'busy');
    assert.equal(busyRes.synced.failure_reason, 'Callee declined / line busy');
    assert.equal(busyRes.synced.recording_status, 'not_applicable');
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 25: Sync uses screening sarvam_agent_id, emits live intermediate states, and auto-expires hung calls after 3 minutes', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'app_default';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918035000000';

  assert.equal(mapSarvamStatus('User Busy'), 'busy');
  assert.equal(mapSarvamStatus('ring_timeout'), 'no_answer');
  assert.equal(mapSarvamStatus('call_rejected'), 'failed');
  assert.equal(mapSarvamStatus('dialing'), 'ringing');
  assert.equal(mapSarvamStatus('In Progress'), 'in_progress');

  const analyticsUrls = [];
  let mockStatus = 'ringing';
  global.fetch = async (url) => {
    analyticsUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          items: [
            {
              attempt_id: 'att_3m_custom',
              connectivity_status: mockStatus,
            },
          ],
        }),
    };
  };

  try {
    const db = createInMemoryDb({
      ai_screenings: {
        scr_3m_live: {
          id: 'scr_3m_live',
          sarvam_attempt_id: 'att_3m_custom',
          sarvam_agent_id: 'app_3m_specific',
          call_status: 'initiated',
          team_id: 'team_1',
          language: 'Auto',
          max_duration_seconds: 180,
          created_at_ms: Date.now() - 10_000,
          updated_at_ms: Date.now() - 5_000,
        },
        scr_hung_20m: {
          id: 'scr_hung_20m',
          sarvam_attempt_id: 'att_missing_forever',
          sarvam_agent_id: 'app_3m_specific',
          call_status: 'initiated',
          team_id: 'team_1',
          language: 'Auto',
          max_duration_seconds: 180,
          created_at_ms: Date.now() - 20 * 60_000,
          updated_at_ms: Date.now() - 20 * 60_000,
        },
      },
    });

    // 1. Live intermediate progression uses sarvam_agent_id ('app_3m_specific')
    const snapLive = await db.collection('ai_screenings').doc('scr_3m_live').get();
    const afterRing = await syncScreeningWithSarvamIfNeeded(db, snapLive, false);
    assert.equal(afterRing.call_status, 'ringing');
    assert.ok(analyticsUrls.some((u) => u.includes('/app_3m_specific/attempts')));

    // 2. Stuck > 3m call reconciles cleanly instead of lingering 20 minutes
    const snapHung = await db.collection('ai_screenings').doc('scr_hung_20m').get();
    const reconciledHung = await syncScreeningWithSarvamIfNeeded(db, snapHung, false);
    assert.equal(reconciledHung.call_status, 'failed');
    assert.equal(reconciledHung.recording_status, 'not_applicable');
    assert.ok(reconciledHung.failure_reason.includes('timed out'));
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 26: Fresh scheduled call from Start Call creates attempt #1 scheduled slot with scheduled copy', async () => {
  const actor = {
    uid: 'rec_1',
    name: 'Neha HR',
    email: 'neha@example.com',
    role: 'recruiter',
    teamId: 'team_1',
  };
  const candidate = {
    id: 'cand_fresh_1',
    name: 'Kiran Deshmukh',
    email: 'kiran@example.com',
    phone: '9876543210',
    skills: ['React', 'TypeScript', 'Node.js'],
    totalExperienceYears: 4,
    recruiterUID: 'rec_1',
    teamId: 'team_1',
  };
  const job = {
    id: 'job_fe_1',
    title: 'Frontend Engineer',
    companyName: 'InterviewXpert',
    skills: ['React', 'TypeScript'],
    recruiterUID: 'rec_1',
    teamId: 'team_1',
  };
  const db = createInMemoryDb({});
  const scheduledIso = new Date(Date.now() + 90 * 60_000).toISOString();

  const res = await saveScheduledScreeningRecord({
    db,
    actor,
    candidate,
    candidateId: 'cand_fresh_1',
    job,
    jobId: 'job_fe_1',
    normalizedLanguage: 'Auto',
    requestedMaxDuration: 180,
    preferredQuestions: [{ id: 'q_1', category: 'job_specific', question: 'Explain your React hooks patterns.' }],
    scheduledAtRaw: scheduledIso,
  });

  assert.equal(res.success, true);
  assert.equal(res.mode, 'schedule');
  assert.equal(res.screening.call_status, 'scheduled');
  assert.equal(res.screening.attempt_number, 1);
  assert.equal(res.screening.rescheduled_from_id, null);
  assert.equal(res.screening.scheduled_for, scheduledIso);
  assert.ok(res.whatsappMessage.includes('has scheduled your short AI phone screening call'));
});

test('Scenario 27: Callback suggestion extraction resolves English, Hindi, and Marathi times in IST', async () => {
  const IST_OFFSET_MS = 330 * 60_000;
  // Use a future-safe IST anchor at 10:00 AM IST on a fixed date for deterministic time parsing
  const refMs = Date.parse('2030-05-10T04:30:00.000Z'); // 2030-05-10 10:00 AM IST
  const istParts = (ms) => {
    const d = new Date(ms + IST_OFFSET_MS);
    return {
      date: d.toISOString().slice(0, 10),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
    };
  };

  // 1. English transcript ("call me tomorrow at 11:30 am")
  const enExtracted = extractCallbackSuggestionFromTranscript(
    [
      { speaker: 'ai', original_text: 'Hi Aaradhya, is now a good time for a 3-minute screening?' },
      { speaker: 'candidate', original_text: 'I am driving right now, please call me tomorrow at 11:30 am.' },
    ],
    {},
    refMs
  );
  assert.equal(enExtracted.callback_requested, true);
  assert.ok(enExtracted.callback_suggested_ms > refMs);
  assert.deepEqual(istParts(enExtracted.callback_suggested_ms), {
    date: '2030-05-11',
    hour: 11,
    minute: 30,
  });

  // 2. Hindi Devanagari transcript ("मैं मीटिंग में हूँ, आज शाम 5 बजे कॉल करें")
  const hiExtracted = extractCallbackSuggestionFromTranscript(
    [
      { speaker: 'ai', original_text: 'नमस्ते, क्या अभी बात करने का सही समय है?' },
      { speaker: 'candidate', original_text: 'मैं मीटिंग में हूँ, आज शाम 5 बजे कॉल करें।' },
    ],
    {},
    refMs
  );
  assert.equal(hiExtracted.callback_requested, true);
  assert.deepEqual(istParts(hiExtracted.callback_suggested_ms), {
    date: '2030-05-10',
    hour: 17,
    minute: 0,
  });

  // 3. Hinglish relative offset ("baad me 2 ghante baad call karo") & Devanagari relative ("2 घंटे बाद")
  const hinglish = parseCallbackTimeExpressionIst('baad me 2 ghante baad call karo', refMs);
  assert.equal(hinglish.ms, refMs + 2 * 3600_000);
  const hiRel = parseCallbackTimeExpressionIst('2 घंटे बाद कॉल करें', refMs);
  assert.equal(hiRel.ms, refMs + 2 * 3600_000);

  // 4. Marathi Devanagari numerals ("उद्या सकाळी १० वाजता कॉल करा")
  const mrExtracted = extractCallbackSuggestionFromTranscript(
    [
      { speaker: 'ai', original_text: 'नमस्कार, आपण आता बोलू शकतो का?' },
      { speaker: 'candidate', original_text: 'मी आता कामात आहे, उद्या सकाळी १० वाजता कॉल करा.' },
    ],
    {},
    refMs
  );
  assert.equal(mrExtracted.callback_requested, true);
  assert.deepEqual(istParts(mrExtracted.callback_suggested_ms), {
    date: '2030-05-11',
    hour: 10,
    minute: 0,
  });
});

test('Scenario 28: Short callback calls transition to callback_requested, scrub NO_FAILURE_REASON, backfill legacy docs, and allow recall', async () => {
  const futureBaseMs = Date.now() + 2 * 3600_000;
  const db = createInMemoryDb({
    resumeDumpCandidates: {
      cand_cb_1: {
        id: 'cand_cb_1',
        name: 'Aaradhya',
        email: 'aaradhya@example.com',
        phone: '+919511779317',
        skills: ['Quality Control', 'ISO 9001'],
        totalExperienceYears: 4,
        aiCallConsentStatus: 'granted',
        recruiterUID: 'rec_1',
        teamId: 'team_1',
      },
      cand_done_1: {
        id: 'cand_done_1',
        name: 'Brijesh Shah',
        email: 'brijesh@example.com',
        phone: '+919373339823',
        skills: ['Quality Control', 'ISO 9001'],
        totalExperienceYears: 5,
        aiCallConsentStatus: 'granted',
        recruiterUID: 'rec_1',
        teamId: 'team_1',
      },
    },
    jobs: {
      job_qc: {
        id: 'job_qc',
        title: 'Quality Control Engineer',
        companyName: 'InterviewXpert',
        skills: ['Quality Control', 'ISO 9001'],
        recruiterUID: 'rec_1',
        teamId: 'team_1',
      },
    },
    ai_screenings: {
      scr_cb_1: {
        id: 'scr_cb_1',
        candidate_id: 'cand_cb_1',
        candidate_email: 'aaradhya@example.com',
        candidate_name: 'Aaradhya',
        candidate_phone: '+919511779317',
        job_id: 'job_qc',
        job_title: 'Quality Control Engineer',
        company_name: 'InterviewXpert',
        language: 'Auto',
        max_duration_seconds: 180,
        call_status: 'in_progress',
        attempt_id: 'att_cb_1',
        recruiter_id: 'rec_1',
        recruiter_uid: 'rec_1',
        team_id: 'team_1',
        questions_json: [
          { id: 'q_1', category: 'job_specific', question: 'Explain your QC inspection workflow.' },
        ],
        created_at_ms: Date.now() - 60_000,
      },
      // Legacy already-saved completed 24s call with NO_FAILURE_REASON and 0.0/10
      scr_legacy_24s: {
        id: 'scr_legacy_24s',
        candidate_id: 'cand_cb_1',
        candidate_email: 'aaradhya@example.com',
        candidate_name: 'Aaradhya',
        candidate_phone: '+919511779317',
        job_id: 'job_qc',
        job_title: 'Quality Control Engineer',
        company_name: 'InterviewXpert',
        language: 'Auto',
        call_status: 'completed',
        call_duration: 24,
        failure_reason: 'NO_FAILURE_REASON',
        recording_status: 'available',
        transcript_json: [
          { speaker: 'ai', original_text: 'Hello Aaradhya, is now a good time for the screening call?' },
          { speaker: 'candidate', original_text: 'Busy right now, please call me tomorrow at 5 pm.' },
        ],
        extracted_answers_json: {
          candidate_name: 'Aaradhya',
          qa_pairs: [],
        },
        scorecard_json: {
          overall_score: 0,
          score_band: 'Weak Match',
          dimensions: [],
        },
        recruiter_id: 'rec_1',
        recruiter_uid: 'rec_1',
        team_id: 'team_1',
        created_at_ms: Date.now() - 120_000,
      },
      // Full completed non-callback interview must remain blocked from reschedule
      scr_full_done: {
        id: 'scr_full_done',
        candidate_id: 'cand_done_1',
        candidate_email: 'brijesh@example.com',
        candidate_name: 'Brijesh Shah',
        candidate_phone: '+919373339823',
        job_id: 'job_qc',
        job_title: 'Quality Control Engineer',
        company_name: 'InterviewXpert',
        language: 'English',
        call_status: 'completed',
        call_duration: 180,
        failure_reason: 'NO_FAILURE_REASON',
        extracted_answers_json: {
          callback_requested: false,
          qa_pairs: [
            { question: 'Q1', candidate_answer: 'Ans 1', answered: true },
            { question: 'Q2', candidate_answer: 'Ans 2', answered: true },
          ],
        },
        recruiter_id: 'rec_1',
        recruiter_uid: 'rec_1',
        team_id: 'team_1',
        created_at_ms: Date.now() - 180_000,
      },
    },
  });

  // Clean helper strips Sarvam placeholder
  assert.equal(cleanFailureReason('NO_FAILURE_REASON'), null);
  assert.equal(cleanFailureReason('user_busy'), 'user_busy');

  // 1. Live webhook/attempt completion transitions callback-only call to callback_requested
  const snap1 = await db.collection('ai_screenings').doc('scr_cb_1').get();
  const updated1 = await processCompletedOrUpdatedAttempt({
    db,
    screeningDocRef: snap1.ref,
    screeningData: snap1.data(),
    sarvamPayload: {
      attempt_id: 'att_cb_1',
      status: 'completed',
      duration: 24,
      failure_reason: 'NO_FAILURE_REASON',
      transcript: [
        { role: 'agent', text: 'Hi Aaradhya, can we talk for 3 minutes?' },
        { role: 'user', text: 'Call me tomorrow at 4 pm please.' },
      ],
    },
    allowShortRecordingWait: false,
  });

  assert.equal(updated1.call_status, 'callback_requested');
  assert.equal(isConnectedCallStatus(updated1.call_status), true);
  assert.equal(updated1.failure_reason, null);
  assert.equal(updated1.callback_requested, true);
  assert.ok(updated1.callback_suggested_iso);
  assert.ok(updated1.callback_suggested_ms > Date.now());
  assert.equal(updated1.scorecard_json.score_band, 'Not Evaluated');

  // 2. Zero-API backfill on legacy 24s completed call
  const snapLegacy = await db.collection('ai_screenings').doc('scr_legacy_24s').get();
  const backfilled = await syncScreeningWithSarvamIfNeeded(db, snapLegacy, false);
  assert.equal(backfilled.call_status, 'callback_requested');
  assert.equal(backfilled.failure_reason, null);
  assert.equal(backfilled.callback_requested, true);
  assert.equal(backfilled.callback_checked, true);
  assert.ok(backfilled.callback_suggested_ms);
  assert.equal(backfilled.scorecard_json.score_band, 'Not Evaluated');

  // 3. Recruiter can schedule recall on callback_requested doc using suggested time
  const actor = {
    uid: 'rec_1',
    name: 'Neha HR',
    email: 'neha@example.com',
    role: 'recruiter',
    teamId: 'team_1',
  };
  const recallRes = await executeRescheduleAction({
    db,
    actor,
    screeningId: 'scr_cb_1',
    body: {
      mode: 'schedule',
      scheduledAtIso: new Date(futureBaseMs).toISOString(),
      note: 'Candidate suggested: tomorrow at 4 pm',
    },
  });
  assert.equal(recallRes.success, true);
  assert.equal(recallRes.screening.call_status, 'scheduled');
  assert.equal(recallRes.screening.rescheduled_from_id, 'scr_cb_1');

  // 4. Full completed non-callback interview cannot be rescheduled without explicit allowCompletedRecall
  await assert.rejects(
    executeRescheduleAction({
      db,
      actor,
      screeningId: 'scr_full_done',
      body: {
        mode: 'schedule',
        scheduledAtIso: new Date(futureBaseMs).toISOString(),
      },
    }),
    (err) => err.code === 'CALL_ALREADY_COMPLETED'
  );
});

test('Scenario 29: SARVAM_APP_VERSION=auto or unset resolves latest active deployment automatically (v4 -> v5) and flags outdated pin', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_DEPLOYMENT_ID: process.env.SARVAM_DEPLOYMENT_ID,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test_key';
  process.env.SARVAM_ORG_ID = 'org_1';
  process.env.SARVAM_WORKSPACE_ID = 'ws_1';
  process.env.SARVAM_APP_ID = 'Interviewxp-124d046f-f932';
  process.env.SARVAM_DEPLOYMENT_ID = 'InterviewXp-bc4ddb62-7900';
  process.env.SARVAM_CONNECTION_ID = 'conn_1';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';
  delete process.env.SARVAM_APP_VERSION;

  let deployedVer = 4;
  const outboundPayloads = [];

  global.fetch = async (url, opts) => {
    const urlStr = String(url);
    if (urlStr.includes('/deployments')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              deployment_id: 'InterviewXp-bc4ddb62-7900',
              app_id: 'Interviewxp-124d046f-f932',
              app_version: deployedVer,
              status: 'active',
              name: 'InterviewXpert Screening Line',
            },
          ],
        }),
        text: async () => '',
      };
    }
    const parsed = JSON.parse(opts.body);
    outboundPayloads.push(parsed);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ attempt_id: `att_v_${parsed.app_config.app_version}` }),
    };
  };

  try {
    clearSarvamDeploymentCacheForTests();
    const cfgUnset = getSarvamConfig();
    assert.equal(cfgUnset.configured, true);
    assert.equal(cfgUnset.appVersionMode, 'auto');

    // 1. Unset SARVAM_APP_VERSION resolves live deployed v4 automatically
    const call1 = await createSarvamOutboundCall({
      candidatePhone: '9876543210',
      agentVariables: { candidate_name: 'Aaradhya' },
    });
    assert.equal(call1.appVersion, 4);
    assert.equal(outboundPayloads[0].app_config.app_version, 4);

    // 2. When Sarvam deployment bumps to v5 with SARVAM_APP_VERSION=auto, new calls auto-pick v5
    process.env.SARVAM_APP_VERSION = 'auto';
    clearSarvamDeploymentCacheForTests();
    deployedVer = 5;
    const call2 = await createSarvamOutboundCall({
      candidatePhone: '9876543210',
      agentVariables: { candidate_name: 'Aaradhya' },
    });
    assert.equal(call2.appVersion, 5);
    assert.equal(outboundPayloads[1].app_config.app_version, 5);

    const runtimeAuto = await getSarvamAgentRuntimeInfo();
    assert.equal(runtimeAuto.activeVersion, 5);
    assert.equal(runtimeAuto.deployedVersion, 5);
    assert.equal(runtimeAuto.versionMode, 'auto');
    assert.equal(runtimeAuto.isOutdatedPin, false);

    // 3. Stale manual pin (e.g. SARVAM_APP_VERSION=1) surfaces isOutdatedPin alert
    process.env.SARVAM_APP_VERSION = '1';
    const runtimeStale = await getSarvamAgentRuntimeInfo();
    assert.equal(runtimeStale.versionMode, 'pinned');
    assert.equal(runtimeStale.activeVersion, 1);
    assert.equal(runtimeStale.deployedVersion, 5);
    assert.equal(runtimeStale.isOutdatedPin, true);
  } finally {
    clearSarvamDeploymentCacheForTests();
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Scenario 30: Report detail enrichment attaches candidate resume URL, text, and profile snapshot (including legacy screenings & shared view)', async () => {
  assert.equal(
    extractOwnedS3KeyFromUrl(
      'https://interviewxpert-storage.s3.ap-south-1.amazonaws.com/resumes/1700_aaradhya%20cv.pdf',
      'interviewxpert-storage'
    ),
    'resumes/1700_aaradhya cv.pdf'
  );
  assert.equal(
    extractOwnedS3KeyFromUrl(
      'https://res.cloudinary.com/demo/raw/upload/resume.pdf',
      'interviewxpert-storage'
    ),
    null
  );
  assert.equal(
    await resolveViewableDocumentUrl('https://res.cloudinary.com/demo/raw/upload/resume.pdf'),
    'https://res.cloudinary.com/demo/raw/upload/resume.pdf'
  );

  const db = createInMemoryDb({
    resumeDumpCandidates: {
      cand_res_1: {
        id: 'cand_res_1',
        name: 'Aaradhya Pathak',
        email: 'aaradhya@example.com',
        phone: '+919511779317',
        resumeUrl: 'https://res.cloudinary.com/demo/raw/upload/aaradhya_qc_cv.pdf',
        resumeFileName: 'aaradhya_qc_cv.pdf',
        resumeText: 'Quality Control Engineer with 3 years experience in ISO 9001 audits and CAPA.',
        designation: 'QC Analyst',
        currentCompanyName: 'Precision Labs',
        currentCity: 'Pune',
        qualificationBasic: 'B.E. Mechanical',
        totalExperienceYears: 3,
        totalExperienceMonths: 4,
        skills: ['ISO 9001', 'Six Sigma', 'Root Cause Analysis'],
      },
    },
  });

  const legacyDoc = {
    id: 'scr_1796523465538_1be4d342',
    candidate_id: 'cand_res_1',
    candidate_email: 'aaradhya@example.com',
    candidate_name: 'Aaradhya Pathak',
    candidate_phone: '+919511779317',
    job_id: 'job_qc',
    job_title: 'Quality Control Engineer',
    sanitized_context_json: {
      technical_skills: ['ISO 9001', 'Six Sigma'],
      required_skills: ['ISO 9001'],
      projects: [{ name: 'Line Defect Reduction' }],
    },
  };

  const enriched = await enrichScreeningWithResumeData(db, legacyDoc);
  assert.equal(
    enriched.candidate_resume_url,
    'https://res.cloudinary.com/demo/raw/upload/aaradhya_qc_cv.pdf'
  );
  assert.equal(enriched.candidate_resume_file_name, 'aaradhya_qc_cv.pdf');
  assert.ok(enriched.candidate_resume_text.includes('ISO 9001 audits'));
  assert.equal(enriched.candidate_profile_snapshot.current_role, 'QC Analyst');
  assert.equal(enriched.candidate_profile_snapshot.current_company, 'Precision Labs');
  assert.equal(enriched.candidate_profile_snapshot.current_city, 'Pune');
  assert.equal(enriched.candidate_profile_snapshot.qualification, 'B.E. Mechanical');
  assert.equal(enriched.candidate_profile_snapshot.total_experience_years, 3);
  assert.deepEqual(enriched.candidate_profile_snapshot.projects, ['Line Defect Reduction']);

  // Verify shared public serializer preserves candidate resume for Compare Resume on shared reports
  const publicSerialized = serializePublicSharedScreening(enriched);
  assert.equal(
    publicSerialized.candidate_resume_url,
    'https://res.cloudinary.com/demo/raw/upload/aaradhya_qc_cv.pdf'
  );
  assert.equal(publicSerialized.recruiter_decision, null);

  // Structured education object { degree, institution, year } must flatten to a safe string (never raw object)
  await db.collection('resumeDumpCandidates').doc('cand_obj_edu').set({
    id: 'cand_obj_edu',
    name: 'Aaradhya Object Edu',
    email: 'obj@example.com',
    education: { degree: 'B.Tech ME', institution: 'COEP', year: 2023 },
  });
  const enrichedObjEdu = await enrichScreeningWithResumeData(db, {
    id: 'scr_obj_edu',
    candidate_id: 'cand_obj_edu',
    candidate_email: 'obj@example.com',
  });
  assert.equal(typeof enrichedObjEdu.candidate_profile_snapshot.qualification, 'string');
  assert.equal(
    enrichedObjEdu.candidate_profile_snapshot.qualification,
    'B.Tech ME · COEP · (2023)'
  );
});


test('Scenario 31: Inbound on-start distinguishes new callers vs DB candidates without NO_JOB_ID collision', async () => {
  assert.equal(normSarvamAttemptId('NO_JOB_ID'), null);
  assert.equal(normSarvamAttemptId('att_real_99'), 'att_real_99');

  const utcMs = parseSarvamDatetimeMs('2026-12-06T07:30:23');
  assert.equal(new Date(utcMs).toISOString(), '2026-12-06T07:30:23.000Z');

  const nowMs = Date.now();
  const db = createInMemoryDb({
    ai_screenings: {
      scr_old_outbound: {
        id: 'scr_old_outbound',
        call_direction: 'outbound',
        candidate_id: 'cand_aaradhya',
        candidate_name: 'Aaradhya Pathak',
        candidate_phone: '+919511779317',
        job_id: 'job_fe_1',
        job_title: 'Frontend Engineer',
        call_status: 'completed',
        team_id: 'team_rec_1',
        recruiter_id: 'rec_1',
        questions_json: [{ id: 'q1', category: 'core_skills', question: 'Tell me about your React work?' }],
        created_at_ms: nowMs - 10 * 60_000,
      },
    },
    resumeDumpCandidates: {
      cand_aaradhya: {
        id: 'cand_aaradhya',
        name: 'Aaradhya Pathak',
        email: 'aaradhya@example.com',
        phone: '+919511779317',
        jobId: 'job_fe_1',
        teamId: 'team_rec_1',
        recruiterUID: 'rec_1',
        skills: ['React', 'TypeScript', 'Next.js'],
        experienceYears: 3,
      },
    },
    jobs: {
      job_fe_1: {
        id: 'job_fe_1',
        title: 'Frontend Engineer',
        companyName: 'InterviewXpert',
        requiredSkills: ['React', 'TypeScript'],
        location: 'Nashik',
      },
    },
  });

  // 1. Unknown/new caller phone on inbound line -> does NOT 404; returns new_caller intake context
  const newOnStartBody = {
    channel_direction: 'inbound',
    attempt_id: 'NO_JOB_ID',
    interaction_id: '20261206/inb-new-caller-1',
    user_contact: '+919988776655',
    bot_contact_identifier: '+918064265512',
    app_version: 6,
  };
  const resolvedNew = await resolveOnStartScreeningDoc(db, newOnStartBody, {});
  assert.equal(resolvedNew, null);

  const inboundNewRes = await handleInboundOnStartFallback({
    db,
    body: newOnStartBody,
    query: {},
  });
  assert.equal(inboundNewRes.success, true);
  assert.equal(inboundNewRes.callDirection, 'inbound');
  assert.equal(inboundNewRes.isNewCaller, true);
  assert.equal(inboundNewRes.callerKnown, false);
  assert.equal(inboundNewRes.agentVariables.is_new_caller, 'true');
  assert.equal(inboundNewRes.agentVariables.caller_known, 'false');
  assert.equal(inboundNewRes.agentVariables.user_name, '');

  const newDocId = buildInboundDocId('20261206/inb-new-caller-1');
  const savedNewSnap = await db.collection('ai_screenings').doc(newDocId).get();
  assert.equal(savedNewSnap.exists, true);
  assert.equal(savedNewSnap.data().call_direction, 'inbound');
  assert.equal(savedNewSnap.data().is_new_caller, true);
  assert.equal(savedNewSnap.data().sarvam_attempt_id, null);

  // 2. Existing candidate in DB calls inbound -> routes to their assigned screening & creates separate inbound record
  const knownOnStartBody = {
    channel_direction: 'inbound',
    attempt_id: 'NO_JOB_ID',
    interaction_id: '20261206/inb-known-caller-2',
    user_contact: '+919511779317',
    app_version: 6,
  };
  const resolvedKnown = await resolveOnStartScreeningDoc(db, knownOnStartBody, {});
  assert.equal(resolvedKnown, null, 'Inbound call must not hijack old completed outbound screening doc');

  const inboundKnownRes = await handleInboundOnStartFallback({
    db,
    body: knownOnStartBody,
    query: {},
  });
  assert.equal(inboundKnownRes.success, true);
  assert.equal(inboundKnownRes.isNewCaller, false);
  assert.equal(inboundKnownRes.callerKnown, true);
  assert.equal(inboundKnownRes.agentVariables.is_new_caller, 'false');
  assert.equal(inboundKnownRes.agentVariables.caller_known, 'true');
  assert.equal(inboundKnownRes.agentVariables.candidate_name, 'Aaradhya');
  assert.equal(inboundKnownRes.agentVariables.job_title, 'Frontend Engineer');

  // Verify old outbound doc remained untouched while inbound doc was created cleanly
  const oldOutboundSnap = await db.collection('ai_screenings').doc('scr_old_outbound').get();
  assert.equal(oldOutboundSnap.data().call_direction, 'outbound');
  const knownDocId = buildInboundDocId('20261206/inb-known-caller-2');
  const savedKnownSnap = await db.collection('ai_screenings').doc(knownDocId).get();
  assert.equal(savedKnownSnap.exists, true);
  assert.equal(savedKnownSnap.data().call_direction, 'inbound');
  assert.equal(savedKnownSnap.data().is_new_caller, false);
  assert.equal(savedKnownSnap.data().team_id, 'team_rec_1');
});

test('Scenario 32: Inbound Analytics ingestion saves full new-caller intake fields idempotently', async () => {
  const savedEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
  };
  const originalFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test-sarvam-key';
  process.env.SARVAM_ORG_ID = 'org-test';
  process.env.SARVAM_WORKSPACE_ID = 'ws-test';
  process.env.SARVAM_APP_ID = 'app-inbound-test';
  process.env.SARVAM_APP_VERSION = 'auto';
  process.env.SARVAM_CONNECTION_ID = 'conn-test';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';

  const sampleTranscript = {
    messages: [
      { role: 'assistant', content: 'Hi! May I know your full name and what job role you are looking for?', language_name: 'English' },
      { role: 'user', content: 'My name is Rohan Sharma and I am looking for a Backend Node.js Engineer role.', language_name: 'English' },
      { role: 'assistant', content: 'Great, how much experience do you have and what do you do at your current company?', language_name: 'English' },
      { role: 'user', content: 'I have 4 years experience at FinStack Pvt Ltd in Pune, where I build Node.js payment APIs.', language_name: 'English' },
      { role: 'assistant', content: 'What is your current salary and expected salary?', language_name: 'English' },
      { role: 'user', content: 'Current is 14 LPA and I expect 18 LPA.', language_name: 'English' },
    ],
  };

  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/attempts')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              attempt_id: 'NO_JOB_ID',
              interaction_id: '20261206/inb-analytics-99',
              connectivity_status: 'connected',
              failure_reason: 'NO_FAILURE_REASON',
              ended_by: 'USER_ENDS',
              duration_in_seconds: 94.2,
              start_datetime: '2026-12-06T08:15:00',
              end_datetime: '2026-12-06T08:16:34',
              language_name: 'English',
              channel_direction: 'inbound',
              user_contact: '+919111222333',
              bot_contact_identifier: '+918064265512',
              deployment_id: 'InterviewXp-bc4ddb62-7900',
              app_version: 6,
              agent_variables: {
                user_name: 'Rohan Sharma',
                desired_job_role: 'Backend Node.js Engineer',
                total_experience: '4 years',
                current_company: 'FinStack Pvt Ltd',
                current_work_summary: 'Builds Node.js payment webhook APIs and PostgreSQL services',
                current_location: 'Pune',
                current_salary: '14 LPA',
                expected_salary: '18 LPA',
                salary_expectation: '18 LPA',
                notice_period_availability: '30 days',
                call_summary: 'Experienced Node.js backend engineer based in Pune seeking 18 LPA.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('/transcripts/')) {
      return new Response(JSON.stringify(sampleTranscript), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/recordings/')) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    const db = createInMemoryDb({});
    const ingested = await ingestRecentInboundSarvamAttempts({
      db,
      actorTeamId: 'team_rec_1',
      existingDocs: [],
      force: true,
    });

    assert.equal(ingested.length, 1);
    const record = ingested[0];
    assert.equal(record.call_direction, 'inbound');
    assert.equal(record.is_new_caller, true);
    assert.equal(record.sarvam_attempt_id, null);
    assert.equal(record.sarvam_interaction_id, '20261206/inb-analytics-99');
    assert.equal(record.sarvam_app_version, 6);
    assert.equal(record.candidate_phone, '+919111222333');
    assert.equal(record.candidate_name, 'Rohan Sharma');
    assert.equal(record.job_title, 'Backend Node.js Engineer');
    assert.equal(record.failure_reason, null);
    assert.equal(record.team_id, 'team_rec_1');

    assert.equal(record.intake_details_json.caller_name, 'Rohan Sharma');
    assert.equal(record.intake_details_json.desired_job_role, 'Backend Node.js Engineer');
    assert.equal(record.intake_details_json.total_experience, '4 years');
    assert.equal(record.intake_details_json.current_company, 'FinStack Pvt Ltd');
    assert.match(record.intake_details_json.current_work_summary, /payment webhook APIs/i);
    assert.equal(record.intake_details_json.current_location, 'Pune');
    assert.equal(record.intake_details_json.current_salary, '14 LPA');
    assert.equal(record.intake_details_json.expected_salary, '18 LPA');
    assert.equal(record.extracted_answers_json.current_salary, '14 LPA');
    assert.equal(record.extracted_answers_json.expected_salary, '18 LPA');
    assert.equal(record.extracted_answers_json.salary_expectation, '18 LPA');
    assert.ok(record.scorecard_json && record.scorecard_json.overall_score > 0);
    assert.equal(record.scorecard_json.score_band !== 'Not Evaluated', true);

    // Calling upsert again with same interaction_id stays single-doc idempotent
    await upsertInboundScreeningFromSarvamPayload({
      db,
      sarvamPayload: {
        attempt_id: 'NO_JOB_ID',
        interaction_id: '20261206/inb-analytics-99',
        channel_direction: 'inbound',
        connectivity_status: 'connected',
        user_contact: '+919111222333',
        duration_in_seconds: 94.2,
      },
      defaultTeamId: 'team_rec_1',
    });
    assert.equal(db._store.get('ai_screenings').size, 1);
  } finally {
    global.fetch = originalFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});


test('Scenario 33: Callback auto-schedules follow-up call, cron executes due slot + sweeps analysis, and inbound caller supersedes pending slot', async () => {
  const prevEnv = {
    SARVAM_API_KEY: process.env.SARVAM_API_KEY,
    SARVAM_ORG_ID: process.env.SARVAM_ORG_ID,
    SARVAM_WORKSPACE_ID: process.env.SARVAM_WORKSPACE_ID,
    SARVAM_APP_ID: process.env.SARVAM_APP_ID,
    SARVAM_APP_VERSION: process.env.SARVAM_APP_VERSION,
    SARVAM_CONNECTION_ID: process.env.SARVAM_CONNECTION_ID,
    SARVAM_AGENT_PHONE: process.env.SARVAM_AGENT_PHONE,
    CRON_SECRET: process.env.CRON_SECRET,
  };
  const prevFetch = global.fetch;

  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SARVAM_ORG_ID = 'org-1';
  process.env.SARVAM_WORKSPACE_ID = 'ws-1';
  process.env.SARVAM_APP_ID = 'app-1';
  process.env.SARVAM_APP_VERSION = '1';
  process.env.SARVAM_CONNECTION_ID = 'conn-1';
  process.env.SARVAM_AGENT_PHONE = '+918064265512';
  process.env.CRON_SECRET = 'cron-secret-xyz';

  const dialedPhones = [];
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('/outbounds')) {
      const payload = JSON.parse(opts.body || '{}');
      dialedPhones.push(payload?.user_config?.user_phone_number);
      return new Response(JSON.stringify({ attempt_id: `att_auto_${dialedPhones.length}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/attempts')) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/transcripts/')) {
      return new Response(
        JSON.stringify({
          messages: [
            { role: 'assistant', content: 'Hi Aaradhya, shall we proceed with your Frontend Engineer screening?', language_name: 'English' },
            { role: 'user', content: 'Yes, I have 3 years of React and TypeScript experience at SNAB Innovations in Nashik, 30 days notice, expecting 12 LPA.', language_name: 'English' },
            { role: 'assistant', content: 'Great, tell me about a key React optimization you built.', language_name: 'English' },
            { role: 'user', content: 'I migrated our PDF tool to WebAssembly workers which cut render latency by half.', language_name: 'English' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('/recordings/')) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };

  try {
    const db = createInMemoryDb({
      resumeDumpCandidates: {
        cand_auto_1: {
          id: 'cand_auto_1',
          name: 'Aaradhya Pathak',
          email: 'aaradhya@example.com',
          phone: '+919511779317',
          jobId: 'job_fe',
          teamId: 'team_1',
          recruiterUID: 'rec_1',
          aiCallConsentStatus: 'granted',
          skills: ['React', 'TypeScript'],
          experienceYears: 3,
        },
        cand_cron_due: {
          id: 'cand_cron_due',
          name: 'Neha Joshi',
          email: 'neha@example.com',
          phone: '+919822334455',
          jobId: 'job_fe',
          teamId: 'team_1',
          recruiterUID: 'rec_1',
          aiCallConsentStatus: 'granted',
          skills: ['React', 'Next.js'],
          experienceYears: 4,
        },
      },
      jobs: {
        job_fe: {
          id: 'job_fe',
          title: 'Frontend Engineer',
          companyName: 'InterviewXpert',
          requiredSkills: ['React', 'TypeScript'],
          recruiterUID: 'rec_1',
          teamId: 'team_1',
        },
      },
      ai_screenings: {
        scr_init_cb: {
          id: 'scr_init_cb',
          call_direction: 'outbound',
          candidate_id: 'cand_auto_1',
          candidate_email: 'aaradhya@example.com',
          candidate_name: 'Aaradhya',
          candidate_phone: '+919511779317',
          job_id: 'job_fe',
          job_title: 'Frontend Engineer',
          company_name: 'InterviewXpert',
          language: 'Marathi',
          max_duration_seconds: 180,
          call_status: 'in_progress',
          attempt_number: 1,
          consent_status: 'granted',
          recruiter_id: 'rec_1',
          recruiter_name: 'Recruiter',
          team_id: 'team_1',
          questions_json: [
            { id: 'q_fe_1', category: 'technical', question: 'Describe your React optimization project.' },
          ],
          sanitized_context_json: {
            candidate_name: 'Aaradhya',
            job_title: 'Frontend Engineer',
            required_skills: ['React', 'TypeScript'],
          },
          created_at_ms: Date.now() - 30_000,
        },
        scr_due_slot: {
          id: 'scr_due_slot',
          call_direction: 'outbound',
          candidate_id: 'cand_cron_due',
          candidate_email: 'neha@example.com',
          candidate_name: 'Neha',
          candidate_phone: '+919822334455',
          job_id: 'job_fe',
          job_title: 'Frontend Engineer',
          company_name: 'InterviewXpert',
          language: 'English',
          max_duration_seconds: 180,
          call_status: 'scheduled',
          scheduled_for_ms: Date.now() - 5_000,
          bypass_match_gate: true,
          bypass_prescreen_gate: true,
          attempt_number: 1,
          consent_status: 'granted',
          recruiter_id: 'rec_1',
          recruiter_name: 'Auto Scheduler',
          team_id: 'team_1',
          questions_json: [
            { id: 'q_fe_1', category: 'technical', question: 'Walk me through your Next.js architecture.' },
          ],
          created_at_ms: Date.now() - 60_000,
        },
      },
    });

    // 1. Candidate says "Call me tomorrow at 3 pm" -> automatically schedules a follow-up call slot
    const initSnap = await db.collection('ai_screenings').doc('scr_init_cb').get();
    const afterCallback = await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: initSnap.ref,
      screeningData: initSnap.data(),
      sarvamPayload: {
        attempt_id: 'att_init_1',
        status: 'completed',
        duration: 22,
        failure_reason: 'NO_FAILURE_REASON',
        transcript: [
          { role: 'assistant', text: 'Hi Aaradhya, is now good for your Frontend Engineer screening?' },
          { role: 'user', text: 'Call me tomorrow at 3 pm please.' },
        ],
      },
      allowShortRecordingWait: false,
    });

    assert.equal(afterCallback.call_status, 'callback_requested');
    assert.equal(afterCallback.auto_scheduled_callback, true);
    assert.equal(afterCallback.rescheduled_to_id, 'scr_cb_scr_init_cb');

    const autoSchedSnap = await db.collection('ai_screenings').doc('scr_cb_scr_init_cb').get();
    assert.equal(autoSchedSnap.exists, true);
    assert.equal(autoSchedSnap.data().call_status, 'scheduled');
    assert.equal(autoSchedSnap.data().auto_scheduled_from_callback, true);
    assert.ok(autoSchedSnap.data().scheduled_for_ms > Date.now());

    // 2. If Aaradhya herself calls our inbound agent at 3 PM, it supersedes the pending scheduled slot
    // and runs her assigned Frontend Engineer screening with personalized questions!
    const inboundRes = await handleInboundOnStartFallback({
      db,
      body: {
        channel_direction: 'inbound',
        attempt_id: 'NO_JOB_ID',
        interaction_id: '20261206/inb-callback-3pm',
        user_contact: '+919511779317',
      },
      query: {},
    });
    assert.equal(inboundRes.isNewCaller, false);
    assert.equal(inboundRes.callerKnown, true);
    assert.equal(inboundRes.agentVariables.job_title, 'Frontend Engineer');
    assert.equal(inboundRes.questions[0].question, 'Describe your React optimization project.');

    const supersededSnap = await db.collection('ai_screenings').doc('scr_cb_scr_init_cb').get();
    assert.equal(supersededSnap.data().call_status, 'cancelled');
    assert.equal(supersededSnap.data().completed_via_inbound_id, inboundRes.screeningId);

    // Completing her inbound call evaluates Q&A and produces a full scorecard just like an outbound call
    const completedInbound = await upsertInboundScreeningFromSarvamPayload({
      db,
      sarvamPayload: {
        attempt_id: 'NO_JOB_ID',
        interaction_id: '20261206/inb-callback-3pm',
        channel_direction: 'inbound',
        connectivity_status: 'connected',
        user_contact: '+919511779317',
        duration_in_seconds: 145,
      },
      defaultTeamId: 'team_1',
    });
    assert.equal(completedInbound.call_direction, 'inbound');
    assert.equal(completedInbound.call_status, 'completed');
    assert.ok(completedInbound.scorecard_json && completedInbound.scorecard_json.overall_score > 0);
    assert.equal(completedInbound.scorecard_json.score_band !== 'Not Evaluated', true);

    // 3. Cron/unattended execution dials only overdue scr_due_slot (NOT the superseded slot!)
    const cronPayload = await executeDueScheduledScreenings({ db, actor: null, req: null });
    assert.equal(cronPayload.totalDueFound, 1);
    assert.equal(cronPayload.executedCount, 1);
    assert.deepEqual(dialedPhones, ['+919822334455']);
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});


test('Scenario 34: Sarvam agent variables pass complete JD salary, company info, perks/customFields, and pause/no-jump patience guardrails', () => {
  const candidate = {
    id: 'cand_jd_full',
    name: 'Siddharth Verma',
    totalExperienceYears: 4,
    skills: ['React', 'Node.js', 'AWS'],
    currentCompany: 'CloudCraft',
  };

  const fullJob = {
    id: 'job_jd_full',
    title: 'Senior Full-Stack Engineer',
    companyName: 'Apex Precision Systems Pvt. Ltd.',
    companyDetails:
      'Founded in 2016, 250+ engineers, SaaS + industrial automation across Pune and Bengaluru. Reach hr@apex.example.com or 9876543210.',
    salaryRange: '14 - 20 LPA',
    location: 'Pune',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    department: 'Engineering',
    qualifications: 'B.E. / B.Tech in CS/IT',
    minExperience: 3,
    maxExperience: 6,
    skills: ['React', 'Node.js', 'TypeScript', 'PostgreSQL'],
    description:
      'Build real-time telemetry dashboards and scalable microservices. Lead code reviews and mentor junior developers.',
    customFields: [
      { key: 'Shift Timing', value: '10 AM - 7 PM IST' },
      { key: 'Perks', value: 'Health Insurance + Hybrid flexibility + Annual bonus' },
    ],
    deadline: '2026-12-31',
  };

  const ctx = buildSanitizedScreeningContext(candidate, fullJob);
  assert.equal(ctx.company_name, 'Apex Precision Systems Pvt. Ltd.');
  assert.ok(ctx.company_details.includes('250+ engineers'));
  assert.ok(!ctx.company_details.includes('hr@apex.example.com'), 'Email PII must be scrubbed');
  assert.ok(!ctx.company_details.includes('9876543210'), 'Phone PII must be scrubbed');
  assert.equal(ctx.salary_range, '14 - 20 LPA');
  assert.equal(ctx.employment_type, 'Full-time');
  assert.equal(ctx.work_mode, 'Hybrid');
  assert.equal(ctx.department, 'Engineering');
  assert.equal(ctx.qualifications, 'B.E. / B.Tech in CS/IT');
  assert.equal(ctx.custom_fields.length, 2);
  assert.ok(ctx.job_full_brief.includes('Salary/CTC: 14 - 20 LPA'));
  assert.ok(ctx.job_full_brief.includes('Shift Timing: 10 AM - 7 PM IST'));

  const vars = buildSarvamAgentVariables({
    screeningId: 'scr_jd_full',
    ctx,
    questions: [
      { id: 'q1', category: 'core_skills', question: 'Tell me about your React and Node.js architecture experience.' },
    ],
    preferredLanguage: 'Auto',
    maxDurationSeconds: 180,
  });

  // Explicit 6 Sarvam Agent JD variables requested for v7 + full context aliases
  assert.equal(vars.user_name, 'Siddharth');
  assert.equal(vars.candidate_name, 'Siddharth');
  assert.equal(vars.salary_range, '14 - 20 LPA');
  assert.ok(vars.company_overview.includes('Apex Precision Systems Pvt. Ltd.'));
  assert.ok(vars.company_overview.includes('250+ engineers'));
  assert.equal(vars.experience_required, '3-6 years');
  assert.ok(vars.job_responsibilities.includes('telemetry dashboards'));
  assert.ok(vars.required_skills.includes('React'));
  assert.ok(vars.benefits_perks.includes('Health Insurance'));
  assert.ok(vars.benefits_perks.includes('10 AM - 7 PM IST'));
  assert.equal(vars.work_arrangement, 'Hybrid · Full-time');
  assert.equal(vars.required_qualifications, 'B.E. / B.Tech in CS/IT');
  assert.ok(vars.resume_summary.includes('4y exp'));
  assert.ok(vars.screening_questions.includes('[JOB & COMPANY DETAILS:'));

  // Missing JD salary passes empty string so agent safely defers to recruitment team
  const minimalCtx = buildSanitizedScreeningContext(candidate, {
    id: 'job_min',
    title: 'Support Engineer',
    companyName: 'CloudCraft Partners',
  });
  const minimalVars = buildSarvamAgentVariables({
    screeningId: 'scr_min',
    ctx: minimalCtx,
    questions: [{ id: 'q1', category: 'general', question: 'Walk me through your support experience.' }],
    preferredLanguage: 'English',
    maxDurationSeconds: 180,
  });
  assert.equal(minimalVars.salary_range, '');
  assert.equal(minimalVars.benefits_perks, '');
  assert.equal(minimalVars.company_overview, 'CloudCraft Partners');

  // Patience / pause & no-question-jumping guardrails present without harsh rushing phrase
  assert.ok(vars.strict_time_limit_prompt.includes('Never jump to the next question'));
  assert.ok(vars.strict_time_limit_prompt.includes('2 to 4 second pauses'));
  assert.ok(!vars.strict_time_limit_prompt.includes('under 18 words'));
  assert.ok(vars.language_check_prompt.includes('never interrupt 2-3s thinking pauses'));
});


test('Scenario 35: serializeScreeningForList keeps table/filter/intake fields and strips multi-MB blobs for fast load', () => {
  const heavyDoc = {
    id: 'scr_heavy_1',
    call_direction: 'inbound',
    is_new_caller: true,
    candidate_id: 'cand_1',
    candidate_name: 'Rohan Sharma',
    candidate_phone: '+919111222333',
    candidate_resume_text: 'X'.repeat(18000),
    job_id: 'job_1',
    job_title: 'Backend Engineer',
    call_status: 'completed',
    call_duration: 120,
    estimated_cost_inr: 11.8,
    callback_requested: true,
    callback_suggested_ms: Date.now() + 3600_000,
    questions_json: [{ id: 'q1', question: 'Explain event loop' }],
    transcript_json: Array.from({ length: 20 }, (_, i) => ({
      turn_id: i + 1,
      speaker: i % 2 === 0 ? 'ai' : 'candidate',
      original_text: 'Sample long transcript turn',
    })),
    structured_summary_json: { candidate_experience_summary: 'Very long summary' },
    screening_summary: 'Full narrative',
    scorecard_json: {
      overall_score: 8.2,
      max_score: 10,
      score_band: 'Strong Match',
      verdict_headline: 'Strong backend engineer',
      evaluated_at: '2026-12-10T00:00:00Z',
      scorer: 'bedrock_mantle',
      dimensions: [{ key: 'qa_depth', score: 8.5, rationale: 'Long rationale', evidence: ['a', 'b'] }],
    },
    extracted_answers_json: {
      candidate_name: 'Rohan Sharma',
      desired_job_role: 'Backend Engineer',
      current_location: 'Pune',
      current_salary: '14 LPA',
      expected_salary: '18 LPA',
      preferred_language: 'Hindi',
      qa_pairs: [{ question: 'Q1', candidate_answer: 'Huge answer text', answered: true }],
    },
    intake_details_json: {
      caller_name: 'Rohan Sharma',
      desired_job_role: 'Backend Engineer',
      current_salary: '14 LPA',
      expected_salary: '18 LPA',
    },
    recording_storage_key: 'private-secret-key',
    recording_status: 'available',
    created_at_ms: 1796800000000,
  };

  const compact = serializeScreeningForList(heavyDoc);
  assert.equal(compact.id, 'scr_heavy_1');
  assert.equal(compact.call_direction, 'inbound');
  assert.equal(compact.is_new_caller, true);
  assert.equal(compact.has_recording, true);
  assert.equal(compact.recording_storage_key, undefined);
  assert.equal(compact.candidate_resume_text, undefined);
  assert.equal(compact.transcript_json, undefined);
  assert.equal(compact.questions_json, undefined);
  assert.equal(compact.structured_summary_json, undefined);
  assert.equal(compact.scorecard_json.overall_score, 8.2);
  assert.equal(compact.scorecard_json.score_band, 'Strong Match');
  assert.equal(compact.scorecard_json.dimensions, undefined);
  assert.equal(compact.extracted_answers_json.expected_salary, '18 LPA');
  assert.equal(compact.extracted_answers_json.qa_pairs, undefined);
  assert.equal(compact.intake_details_json.current_salary, '14 LPA');
});
