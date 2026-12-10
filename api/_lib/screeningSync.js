import crypto from 'node:crypto';
import { getServerTimestamp } from './firebaseServer.js';
import {
  fetchSarvamAttempts,
  fetchSarvamInteractions,
  fetchSarvamTranscript,
  fetchSarvamRecording,
  normalizeSarvamAttemptId,
  normalizeSarvamTranscriptTurns,
  enrichTranscriptTranslations,
} from './sarvamClient.js';
import { uploadPrivateWavRecording } from './s3PrivateStorage.js';
import {
  extractStructuredScreeningResult,
  extractCallbackSuggestionFromTranscript,
  buildDeterministicGroundedScorecard,
  createEmptyExtractedAnswers,
} from './questionGenerator.js';
import {
  getScreeningPolicyConfig,
  getTeamScreeningSettings,
  computeEstimatedCostInr,
  computeNextRetryDelayMs,
  incrementUsageCounters,
} from './screeningPolicy.js';

export const ACTIVE_CALL_STATUSES = new Set([
  'initiated',
  'ringing',
  'in_progress',
  'queued',
]);

export function isActiveCallStatus(status) {
  return ACTIVE_CALL_STATUSES.has(String(status || '').trim().toLowerCase());
}

export function cleanFailureReason(val) {
  const s = String(val || '').trim();
  if (!s || /^(no_?failure_?reason|none|null|n\/a|na|unknown|undefined|-)$/i.test(s)) {
    return null;
  }
  return s;
}

export function mapSarvamStatus(rawStatus, durationSeconds = 0, finalVars = {}, rawPayload = {}) {
  const s = String(rawStatus || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const consentDeclined =
    finalVars?.recording_consent_confirmed === false ||
    String(finalVars?.recording_consent_confirmed || '').toLowerCase() === 'false' ||
    String(finalVars?.call_outcome || '').toLowerCase() === 'consent_declined';

  if (consentDeclined) {
    return 'consent_declined';
  }

  if (
    ['callback_requested', 'callback', 'reschedule_requested', 'call_later'].includes(s) ||
    String(finalVars?.call_outcome || '').toLowerCase() === 'callback_requested'
  ) {
    return 'callback_requested';
  }

  if (['connected', 'completed', 'answered', 'success', 'finished'].includes(s)) {
    const disconnectReason = String(
      rawPayload?.disconnect_reason ||
        rawPayload?.completion_status ||
        finalVars?.call_completion_status ||
        ''
    ).toLowerCase();
    if (
      disconnectReason.includes('dropped') ||
      disconnectReason.includes('disconnected') ||
      disconnectReason.includes('incomplete')
    ) {
      return 'disconnected';
    }
    return 'completed';
  }

  if (
    [
      'no_answer',
      'unanswered',
      'ring_timeout',
      'not_answered',
      'no_response',
      'timeout',
      'missed',
    ].includes(s)
  ) {
    return 'no_answer';
  }
  if (
    [
      'busy',
      'user_busy',
      'line_busy',
      'callee_busy',
      'subscriber_busy',
      '486',
    ].includes(s)
  ) {
    return 'busy';
  }
  if (
    [
      'failed',
      'error',
      'rejected',
      'declined',
      'call_rejected',
      'user_rejected',
      'invalid_number',
      'unreachable',
      'not_reachable',
      'switched_off',
      'network_error',
      'cancelled',
      'canceled',
      'terminated',
      'stopped',
    ].includes(s)
  ) {
    return 'failed';
  }
  if (['dialing', 'calling', 'ringing'].includes(s)) {
    return 'ringing';
  }
  if (['in_progress', 'ongoing', 'started'].includes(s)) {
    return 'in_progress';
  }
  if (['initiated', 'queued'].includes(s)) {
    return s;
  }

  if (durationSeconds > 0) {
    return 'completed';
  }

  return 'failed';
}

export function isConnectedCallStatus(status) {
  return ['completed', 'connected', 'disconnected', 'consent_declined', 'callback_requested'].includes(
    String(status || '').toLowerCase()
  );
}

export async function processCompletedOrUpdatedAttempt({
  db,
  screeningDocRef,
  screeningData,
  sarvamPayload,
  allowShortRecordingWait = true,
}) {
  const policy = getScreeningPolicyConfig();
  const finalVars =
    sarvamPayload?.final_agent_variables ||
    sarvamPayload?.agent_variables ||
    screeningData.final_agent_variables ||
    {};

  const interactionId =
    sarvamPayload?.interaction_id || screeningData.sarvam_interaction_id || null;

  const rawDuration =
    sarvamPayload?.duration ??
    sarvamPayload?.duration_in_seconds ??
    screeningData.call_duration ??
    0;
  const callDuration = Math.max(0, Number(rawDuration) || 0);

  const rawStatus =
    sarvamPayload?.status ||
    sarvamPayload?.connectivity_status ||
    sarvamPayload?.call_status ||
    sarvamPayload?.attempt_status ||
    sarvamPayload?.completion_status ||
    sarvamPayload?.state ||
    screeningData.call_status;

  let callStatus = mapSarvamStatus(rawStatus, callDuration, finalVars, sarvamPayload);
  const connected = isConnectedCallStatus(callStatus);
  const sarvamAppId = screeningData.sarvam_agent_id || null;

  // 1. Resolve transcript (prefer Analytics API when interaction_id is present; fallback to webhook turns)
  let rawTurns = Array.isArray(sarvamPayload?.interaction_transcript)
    ? sarvamPayload.interaction_transcript
    : Array.isArray(sarvamPayload?.transcript)
      ? sarvamPayload.transcript
      : [];

  if (connected && interactionId) {
    try {
      const apiTranscript = await fetchSarvamTranscript(interactionId, { appId: sarvamAppId });
      if (apiTranscript.ready && Array.isArray(apiTranscript.data?.messages)) {
        rawTurns = apiTranscript.data.messages;
      } else if (apiTranscript.ready && Array.isArray(apiTranscript.data?.transcript)) {
        rawTurns = apiTranscript.data.transcript;
      }
    } catch (err) {
      console.warn('[ScreeningSync] Transcript fetch warning:', err?.message);
    }
  }

  let transcriptTurns =
    rawTurns.length > 0
      ? normalizeSarvamTranscriptTurns(rawTurns)
      : Array.isArray(screeningData.transcript_json)
        ? screeningData.transcript_json
        : [];

  if (transcriptTurns.length > 0) {
    transcriptTurns = await enrichTranscriptTranslations(
      transcriptTurns,
      screeningData.language || 'English'
    );
  }

  // Detect mid-call disconnect when candidate spoke briefly and most questions went unanswered
  if (
    callStatus === 'completed' &&
    Array.isArray(screeningData.questions_json) &&
    screeningData.questions_json.length >= 6 &&
    transcriptTurns.filter((t) => t.speaker === 'candidate').length > 0 &&
    transcriptTurns.filter((t) => t.speaker === 'candidate').length <= 2 &&
    callDuration < 60
  ) {
    callStatus = 'disconnected';
  }

  // Detect dominant conversation language from transcript turns
  const detectedLangTurn = transcriptTurns.find((t) => t.speaker === 'candidate' && t.language);
  const detectedLanguage =
    detectedLangTurn?.language ||
    finalVars?.preferred_language ||
    screeningData.detected_language ||
    screeningData.language ||
    null;

  // 2. Extract structured answers, summary & 10-point scorecard (never fabricates answers if not connected)
  let extractedAnswers = screeningData.extracted_answers_json || null;
  let screeningSummary = screeningData.screening_summary || '';
  let structuredSummary = screeningData.structured_summary_json || null;
  let scorecard = screeningData.scorecard_json || null;

  const callReferenceMs =
    Number(
      sarvamPayload?.ended_at
        ? Date.parse(sarvamPayload.ended_at)
        : sarvamPayload?.end_datetime
          ? Date.parse(sarvamPayload.end_datetime)
          : 0
    ) ||
    screeningData.created_at_ms ||
    Date.now();

  if (!connected || transcriptTurns.length > 0 || !extractedAnswers || !scorecard) {
    const extraction = await extractStructuredScreeningResult({
      callStatus,
      transcriptTurns,
      finalAgentVariables: finalVars,
      questions: screeningData.questions_json || [],
      candidateContext: screeningData.sanitized_context_json || {},
      preferredLanguage: detectedLanguage || screeningData.language,
      callReferenceMs,
    });
    extractedAnswers = extraction.extractedAnswers;
    screeningSummary = extraction.screeningSummary;
    structuredSummary = extraction.structuredSummary;
    scorecard = extraction.scorecard || null;
  }

  // If the candidate picked up only to request a callback before completing the screening,
  // transition status to callback_requested and mark scorecard Not Evaluated instead of 0.0/10.
  const answeredPairsCount = Array.isArray(extractedAnswers?.qa_pairs)
    ? extractedAnswers.qa_pairs.filter((p) => p?.answered && p?.candidate_answer).length
    : 0;
  if (
    extractedAnswers?.callback_requested === true &&
    ['connected', 'completed', 'disconnected'].includes(callStatus) &&
    answeredPairsCount <= 1
  ) {
    callStatus = 'callback_requested';
    scorecard = buildDeterministicGroundedScorecard({
      callStatus: 'callback_requested',
      transcriptTurns,
      extractedAnswers,
      candidateContext: screeningData.sanitized_context_json || {},
    });
  }

  // 3. Retrieve and privately store WAV recording ONLY if call was connected and interaction_id exists
  let recordingStorageKey = screeningData.recording_storage_key || null;
  let recordingStatus = screeningData.recording_status || 'pending';
  let recordingDurationSeconds = screeningData.recording_duration_seconds || null;
  let recordingSizeBytes = screeningData.recording_size_bytes || null;
  let recordingChannels = screeningData.recording_channels || null;
  let recordingSha256 = screeningData.recording_sha256 || null;
  let recordingRetryCount = Number(screeningData.recording_retry_count || 0);
  let recordingNextRetryAtMs = screeningData.recording_next_retry_at_ms || null;
  let recordingRetentionUntil = screeningData.recording_retention_until || null;
  let recordingError = null;

  if (!connected || !interactionId) {
    recordingStatus = 'not_applicable';
    recordingNextRetryAtMs = null;
  } else if (recordingStorageKey && recordingStatus === 'available') {
    // Already downloaded & stored safely
  } else if (recordingStatus === 'deleted') {
    // Respect authorized deletion
  } else {
    try {
      let rec = await fetchSarvamRecording(interactionId, { appId: sarvamAppId });

      // Brief inline retry if Sarvam is still finalizing stitched WAV audio
      if (!rec.ready && allowShortRecordingWait) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        rec = await fetchSarvamRecording(interactionId, { appId: sarvamAppId });
      }

      if (rec.ready && rec.buffer) {
        const stored = await uploadPrivateWavRecording({
          teamId: screeningData.team_id || screeningData.recruiter_id,
          screeningId: screeningDocRef.id,
          interactionId,
          buffer: rec.buffer,
        });
        recordingStorageKey = stored.storageKey;
        recordingStatus = 'available';
        recordingDurationSeconds = stored.durationSeconds ?? (callDuration || null);
        recordingSizeBytes = stored.byteSize;
        recordingChannels = stored.channels;
        recordingSha256 = stored.sha256;
        recordingNextRetryAtMs = null;
        recordingRetentionUntil = new Date(
          Date.now() + policy.retentionDays * 24 * 60 * 60 * 1000
        ).toISOString();
      } else {
        recordingRetryCount += 1;
        if (recordingRetryCount >= policy.maxRecordingRetries) {
          recordingStatus = 'failed';
          recordingNextRetryAtMs = null;
          recordingError = `Recording not ready after ${recordingRetryCount} retrieval attempts (HTTP ${rec.status || 404}).`;
        } else {
          recordingStatus = 'processing';
          recordingNextRetryAtMs = Date.now() + computeNextRetryDelayMs(recordingRetryCount - 1);
        }
      }
    } catch (err) {
      console.warn('[ScreeningSync] Recording retrieval error:', err?.message);
      recordingRetryCount += 1;
      recordingError = err?.message || 'Recording fetch failed.';
      if (recordingRetryCount >= policy.maxRecordingRetries) {
        recordingStatus = 'failed';
        recordingNextRetryAtMs = null;
      } else {
        recordingStatus = 'processing';
        recordingNextRetryAtMs = Date.now() + computeNextRetryDelayMs(recordingRetryCount - 1);
      }
    }
  }

  // 4. Cost & usage accounting (idempotent via usage_recorded flag)
  const cost = computeEstimatedCostInr(connected ? callDuration : 0);
  const shouldRecordUsage =
    !screeningData.usage_finalized &&
    !['initiated', 'ringing', 'in_progress', 'queued'].includes(callStatus);

  const normalizedDirection =
    String(sarvamPayload?.channel_direction || screeningData.call_direction || '')
      .trim()
      .toLowerCase() === 'inbound'
      ? 'inbound'
      : 'outbound';
  const isNewCallerCall = Boolean(screeningData.is_new_caller);
  const resolvedAttemptId = normalizeSarvamAttemptId(
    sarvamPayload?.attempt_id ?? screeningData.sarvam_attempt_id
  );

  const isGenericCallerName = (val) => {
    const s = String(val || '').trim();
    return !s || /^(candidate|unknown caller|inbound caller|new inbound caller(\s*\(.*\))?)$/i.test(s);
  };
  const isGenericIntakeTitle = (val) => {
    const s = String(val || '').trim();
    return !s || /^(general screening|inbound screening intake|inbound inquiry|general role inquiry)$/i.test(s);
  };

  const resolvedCandidateName =
    extractedAnswers?.candidate_name &&
    (normalizedDirection === 'inbound' || isNewCallerCall || isGenericCallerName(screeningData.candidate_name))
      ? isGenericCallerName(screeningData.candidate_name) || isNewCallerCall
        ? extractedAnswers.candidate_name
        : screeningData.candidate_name
      : screeningData.candidate_name;

  const resolvedJobTitle =
    extractedAnswers?.desired_job_role &&
    (isNewCallerCall || !screeningData.job_id || isGenericIntakeTitle(screeningData.job_title))
      ? extractedAnswers.desired_job_role
      : screeningData.job_title;

  const expectedPay =
    extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation || null;
  const intakeDetailsSnapshot =
    normalizedDirection === 'inbound' ||
    extractedAnswers?.desired_job_role ||
    extractedAnswers?.current_salary ||
    extractedAnswers?.current_work_summary
      ? {
          caller_name:
            extractedAnswers?.candidate_name ||
            (!isGenericCallerName(resolvedCandidateName) ? resolvedCandidateName : null),
          desired_job_role: extractedAnswers?.desired_job_role || null,
          total_experience: extractedAnswers?.total_experience || null,
          relevant_experience: extractedAnswers?.relevant_experience || null,
          current_company: extractedAnswers?.current_company || null,
          current_work_summary: extractedAnswers?.current_work_summary || null,
          current_location: extractedAnswers?.current_location || null,
          current_salary: extractedAnswers?.current_salary || null,
          expected_salary: expectedPay,
          notice_period: extractedAnswers?.notice_period || null,
          preferred_language:
            extractedAnswers?.preferred_language || detectedLanguage || null,
          call_summary: screeningSummary || extractedAnswers?.screening_summary || null,
        }
      : screeningData.intake_details_json || null;

  const updatePayload = {
    call_direction: normalizedDirection,
    ...(typeof screeningData.is_new_caller === 'boolean'
      ? { is_new_caller: screeningData.is_new_caller }
      : {}),
    ...(resolvedCandidateName ? { candidate_name: resolvedCandidateName } : {}),
    ...(resolvedJobTitle ? { job_title: resolvedJobTitle } : {}),
    ...(intakeDetailsSnapshot ? { intake_details_json: intakeDetailsSnapshot } : {}),
    sarvam_attempt_id: resolvedAttemptId,
    sarvam_interaction_id: interactionId,
    ...(sarvamPayload?.deployment_id || screeningData.sarvam_deployment_id
      ? {
          sarvam_deployment_id:
            sarvamPayload?.deployment_id || screeningData.sarvam_deployment_id,
        }
      : {}),
    ...(sarvamPayload?.app_version || screeningData.sarvam_app_version
      ? {
          sarvam_app_version:
            Number(sarvamPayload?.app_version) || screeningData.sarvam_app_version || null,
        }
      : {}),
    ...(sarvamPayload?.ended_by || screeningData.ended_by
      ? { ended_by: sarvamPayload?.ended_by || screeningData.ended_by }
      : {}),
    ...(sarvamPayload?.bot_contact_identifier || screeningData.bot_contact_identifier
      ? {
          bot_contact_identifier:
            sarvamPayload?.bot_contact_identifier || screeningData.bot_contact_identifier,
        }
      : {}),
    call_status: callStatus,
    call_duration: callDuration,
    call_started_at:
      sarvamPayload?.started_at ||
      sarvamPayload?.start_datetime ||
      screeningData.call_started_at ||
      null,
    call_ended_at:
      sarvamPayload?.ended_at ||
      sarvamPayload?.end_datetime ||
      screeningData.call_ended_at ||
      new Date().toISOString(),
    failure_reason: cleanFailureReason(
      sarvamPayload?.failure_reason ||
        sarvamPayload?.disconnect_reason ||
        sarvamPayload?.error_message ||
        sarvamPayload?.reason ||
        screeningData.failure_reason
    ),
    needs_analytics_verify: Boolean(sarvamPayload?.needs_analytics_verify),
    callback_requested: Boolean(extractedAnswers?.callback_requested),
    callback_time_text: extractedAnswers?.callback_time_text || null,
    callback_suggested_iso: extractedAnswers?.callback_suggested_iso || null,
    callback_suggested_ms: extractedAnswers?.callback_suggested_ms || null,
    callback_checked: true,
    intake_checked: true,
    detected_language: detectedLanguage,
    transcript_json: transcriptTurns,
    final_agent_variables: finalVars,
    extracted_answers_json: extractedAnswers || createEmptyExtractedAnswers(detectedLanguage),
    screening_summary: screeningSummary,
    structured_summary_json: structuredSummary,
    scorecard_json: scorecard,
    recording_storage_key: recordingStorageKey,
    recording_status: recordingStatus,
    recording_duration_seconds: recordingDurationSeconds,
    recording_size_bytes: recordingSizeBytes,
    recording_channels: recordingChannels,
    recording_sha256: recordingSha256,
    recording_retry_count: recordingRetryCount,
    recording_next_retry_at_ms: recordingNextRetryAtMs,
    recording_retention_until: recordingRetentionUntil,
    recording_error: recordingError,
    consent_status:
      callStatus === 'consent_declined'
        ? 'declined'
        : finalVars?.recording_consent_confirmed === true ||
            String(finalVars?.recording_consent_confirmed || '').toLowerCase() === 'true'
          ? 'granted'
          : screeningData.consent_status || 'pending',
    estimated_cost_inr: cost.totalCostInr,
    estimated_cost_breakdown: cost,
    ...(shouldRecordUsage ? { usage_finalized: true } : {}),
    updated_at: getServerTimestamp(),
    updated_at_ms: Date.now(),
  };

  await screeningDocRef.set(updatePayload, { merge: true });

  // Auto-schedule follow-up call when candidate requested a specific future callback time
  let autoSchedulePatch = {};
  if (
    callStatus === 'callback_requested' &&
    extractedAnswers?.callback_suggested_ms &&
    !screeningData.rescheduled_to_id &&
    !screeningData.superseded_by_inbound_id &&
    !screeningData.auto_scheduled_from_callback_id &&
    screeningData.candidate_id &&
    screeningData.candidate_id !== 'inbound_caller' &&
    screeningData.job_id &&
    screeningData.team_id
  ) {
    const cbMs = Number(extractedAnswers.callback_suggested_ms);
    const cbNowMs = Date.now();
    const maxCbMs = cbNowMs + 14 * 24 * 60 * 60 * 1000;
    if (Number.isFinite(cbMs) && cbMs > cbNowMs + 90_000 && cbMs <= maxCbMs) {
      try {
        const teamSettings = await getTeamScreeningSettings(db, screeningData.team_id);
        if (teamSettings.auto_schedule_callbacks !== false) {
          const autoSchedId = `scr_cb_${screeningDocRef.id}`;
          const existingForCand = await db
            .collection('ai_screenings')
            .where('candidate_id', '==', String(screeningData.candidate_id))
            .limit(20)
            .get();

          const alreadyQueued = existingForCand.docs.some((d) => {
            if (d.id === autoSchedId || d.id === screeningDocRef.id) return false;
            const r = d.data() || {};
            return (
              r.job_id === String(screeningData.job_id) &&
              ['scheduled', 'initiated', 'ringing', 'in_progress', 'queued'].includes(r.call_status)
            );
          });

          if (!alreadyQueued) {
            const cbIso = new Date(cbMs).toISOString();
            const langPref =
              extractedAnswers?.preferred_language ||
              screeningData.language ||
              'Auto';
            const autoRecord = {
              id: autoSchedId,
              call_direction: 'outbound',
              candidate_id: String(screeningData.candidate_id),
              candidate_email: String(screeningData.candidate_email || '').toLowerCase(),
              candidate_name: resolvedCandidateName || screeningData.candidate_name || 'Candidate',
              candidate_phone: screeningData.candidate_phone || '',
              candidate_resume_url: screeningData.candidate_resume_url || null,
              candidate_resume_file_name: screeningData.candidate_resume_file_name || null,
              candidate_resume_text: screeningData.candidate_resume_text || null,
              job_id: String(screeningData.job_id),
              job_title: resolvedJobTitle || screeningData.job_title || '',
              company_name: screeningData.company_name || '',
              recruiter_id: screeningData.recruiter_id || screeningData.team_id,
              recruiter_name: screeningData.recruiter_name || 'Auto Scheduler',
              team_id: screeningData.team_id,
              share_token: crypto.randomBytes(16).toString('hex'),
              share_enabled: true,
              sarvam_attempt_id: null,
              sarvam_interaction_id: null,
              sarvam_agent_id: null,
              sarvam_app_version: null,
              language: langPref,
              detected_language: langPref,
              max_duration_seconds: Number(screeningData.max_duration_seconds) || 180,
              questions_json: Array.isArray(screeningData.questions_json)
                ? screeningData.questions_json
                : [],
              sanitized_context_json: screeningData.sanitized_context_json || {},
              call_status: 'scheduled',
              call_duration: 0,
              call_started_at: null,
              call_ended_at: null,
              scheduled_for: cbIso,
              scheduled_for_ms: cbMs,
              rescheduled_from_id: screeningDocRef.id,
              reschedule_note: extractedAnswers.callback_time_text
                ? `Auto-scheduled callback: ${extractedAnswers.callback_time_text}`
                : 'Auto-scheduled from candidate callback request',
              auto_scheduled_from_callback: true,
              auto_scheduled_from_callback_id: screeningDocRef.id,
              attempt_number: Number(screeningData.attempt_number || 1) + 1,
              transcript_json: [],
              extracted_answers_json: createEmptyExtractedAnswers(langPref),
              screening_summary: '',
              structured_summary_json: null,
              recording_storage_key: null,
              recording_status: 'pending',
              consent_status: screeningData.consent_status || 'granted',
              consent_record_id: screeningData.consent_record_id || null,
              match_score: screeningData.match_score ?? null,
              prescreen_status: screeningData.prescreen_status || null,
              bypass_match_gate: true,
              bypass_prescreen_gate: true,
              recruiter_decision: null,
              recruiter_notes: '',
              estimated_cost_inr: 0,
              usage_finalized: false,
              created_at: getServerTimestamp(),
              updated_at: getServerTimestamp(),
              created_at_ms: cbNowMs,
              updated_at_ms: cbNowMs,
            };

            await db.collection('ai_screenings').doc(autoSchedId).set(autoRecord, { merge: true });
            autoSchedulePatch = {
              rescheduled_to_id: autoSchedId,
              rescheduled_for: cbIso,
              rescheduled_for_ms: cbMs,
              auto_scheduled_callback: true,
            };
            await screeningDocRef.set(autoSchedulePatch, { merge: true });
          }
        }
      } catch (autoErr) {
        console.warn('[ScreeningSync] Auto-schedule callback warning:', autoErr?.message);
      }
    }
  }

  if (shouldRecordUsage && screeningData.team_id) {
    await incrementUsageCounters(db, screeningData.team_id, {
      callsConnected: connected ? 1 : 0,
      callsFailed: connected ? 0 : 1,
      durationSeconds: connected ? callDuration : 0,
      estimatedCostInr: cost.totalCostInr,
    }).catch((err) => console.warn('[ScreeningSync] Usage update warning:', err?.message));
  }

  return {
    id: screeningDocRef.id,
    ...screeningData,
    ...updatePayload,
    ...autoSchedulePatch,
  };
}

export async function syncScreeningWithSarvamIfNeeded(
  db,
  screeningDoc,
  forceSync = false,
  options = {}
) {
  const data = screeningDoc.data();
  if (!data) return null;

  const status = String(data.call_status || '').toLowerCase();
  const recStatus = String(data.recording_status || '').toLowerCase();
  const nowMs = Date.now();
  const appId = data.sarvam_agent_id || null;
  const elapsedMs = Math.max(0, nowMs - (data.created_at_ms || nowMs));
  const lastTouchMs = data.updated_at_ms || data.created_at_ms || 0;
  const isActive = ACTIVE_CALL_STATUSES.has(status);
  const staleThresholdMs =
    status === 'in_progress'
      ? Math.max(180_000, Number(data.max_duration_seconds || 180) * 1000) + 180_000
      : 180_000;

  const needsCallSync =
    forceSync ||
    (isActive && nowMs - lastTouchMs >= 2_500) ||
    (Boolean(data.needs_analytics_verify) &&
      elapsedMs < 30 * 60_000 &&
      nowMs - lastTouchMs >= 3_000);

  const needsRecordingRetry =
    isConnectedCallStatus(status) &&
    data.sarvam_interaction_id &&
    recStatus === 'processing' &&
    (forceSync || !data.recording_next_retry_at_ms || nowMs >= data.recording_next_retry_at_ms);

  const needsScorecardBackfill =
    isConnectedCallStatus(status) &&
    Array.isArray(data.transcript_json) &&
    data.transcript_json.length > 0 &&
    !data.scorecard_json;

  const needsCallbackBackfill =
    isConnectedCallStatus(status) &&
    status !== 'callback_requested' &&
    Array.isArray(data.transcript_json) &&
    data.transcript_json.length > 0 &&
    data.callback_checked !== true;

  const needsIntakeBackfill =
    isConnectedCallStatus(status) &&
    String(data.call_direction || '').toLowerCase() === 'inbound' &&
    data.intake_checked !== true &&
    Array.isArray(data.transcript_json) &&
    data.transcript_json.some((t) => t?.speaker === 'candidate') &&
    !data.intake_details_json;

  if (!needsCallSync && !needsRecordingRetry && !needsScorecardBackfill && !needsCallbackBackfill && !needsIntakeBackfill) {
    return { id: screeningDoc.id, ...data };
  }

  // Case A-0: Opportunistically extract candidate callback suggestion from existing transcripts
  if (needsCallbackBackfill && !needsCallSync && !needsRecordingRetry && !needsScorecardBackfill) {
    const cb = extractCallbackSuggestionFromTranscript(
      data.transcript_json,
      data.final_agent_variables || {},
      Number(data.ended_at ? Date.parse(data.ended_at) : 0) ||
        Number(data.call_ended_at ? Date.parse(data.call_ended_at) : 0) ||
        data.created_at_ms ||
        nowMs
    );
    const existingAnswered = Array.isArray(data.extracted_answers_json?.qa_pairs)
      ? data.extracted_answers_json.qa_pairs.filter((p) => p?.answered && p?.candidate_answer).length
      : 0;
    const convertToCallbackStatus =
      cb.callback_requested && (Number(data.call_duration || 0) <= 60 || existingAnswered <= 1);
    const updatedAnswers = {
      ...(data.extracted_answers_json || createEmptyExtractedAnswers(data.language)),
      callback_requested: cb.callback_requested,
      callback_time_text: cb.callback_time_text,
      callback_suggested_iso: cb.callback_suggested_iso,
      callback_suggested_ms: cb.callback_suggested_ms,
    };
    const patch = {
      callback_checked: true,
      callback_requested: cb.callback_requested,
      callback_time_text: cb.callback_time_text,
      callback_suggested_iso: cb.callback_suggested_iso,
      callback_suggested_ms: cb.callback_suggested_ms,
      extracted_answers_json: updatedAnswers,
      failure_reason: cleanFailureReason(data.failure_reason),
      ...(convertToCallbackStatus
        ? {
            call_status: 'callback_requested',
            scorecard_json: buildDeterministicGroundedScorecard({
              callStatus: 'callback_requested',
              transcriptTurns: data.transcript_json,
              extractedAnswers: updatedAnswers,
              candidateContext: data.sanitized_context_json || {},
            }),
          }
        : {}),
      updated_at: getServerTimestamp(),
      updated_at_ms: nowMs,
    };
    await screeningDoc.ref.set(patch, { merge: true }).catch(() => {});
    return {
      id: screeningDoc.id,
      ...data,
      ...patch,
    };
  }

  // Case A: We already have interaction_id and only need recording retry, scorecard backfill, or inbound intake backfill
  if ((needsRecordingRetry || needsScorecardBackfill || needsIntakeBackfill) && !needsCallSync) {
    return await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: screeningDoc.ref,
      screeningData: data,
      sarvamPayload: {
        interaction_id: data.sarvam_interaction_id,
        status: data.call_status,
        duration: data.call_duration,
        final_agent_variables: data.final_agent_variables,
        channel_direction: data.call_direction || 'outbound',
      },
      allowShortRecordingWait: false,
    });
  }

  const reconcileStaleCallIfNeeded = async () => {
    if (!isActive || elapsedMs < staleThresholdMs) {
      return { id: screeningDoc.id, ...data };
    }
    const timeoutStatus =
      status === 'in_progress' ? 'disconnected' : status === 'ringing' ? 'no_answer' : 'failed';
    const timeoutReason =
      status === 'in_progress'
        ? 'Call exceeded maximum duration window without final completion webhook.'
        : 'Call timed out after 3 minutes without connecting or receiving final status.';

    return await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: screeningDoc.ref,
      screeningData: data,
      sarvamPayload: {
        attempt_id: data.sarvam_attempt_id || null,
        interaction_id: data.sarvam_interaction_id || null,
        status: timeoutStatus,
        duration: Number(data.call_duration || 0),
        failure_reason: timeoutReason,
        final_agent_variables: data.final_agent_variables || null,
        needs_analytics_verify: false,
      },
      allowShortRecordingWait: false,
    });
  };

  // Case B: Poll Sarvam Analytics attempts/interactions if webhook hasn't arrived yet
  try {
    const createdMs = data.created_at_ms || nowMs - 3600_000;
    const startIso = new Date(createdMs - 120_000).toISOString();
    const endIso = new Date(nowMs + 120_000).toISOString();

    let items = null;
    if (options.preloadedAttemptsByApp instanceof Map) {
      items = options.preloadedAttemptsByApp.get(appId || '__default__') || null;
    } else if (Array.isArray(options.preloadedAttempts)) {
      items = options.preloadedAttempts;
    }

    if (!Array.isArray(items)) {
      const attemptsRes = await fetchSarvamAttempts({
        startDatetime: startIso,
        endDatetime: endIso,
        page: 1,
        pageSize: 50,
        appId,
      });
      items = Array.isArray(attemptsRes?.items)
        ? attemptsRes.items
        : Array.isArray(attemptsRes)
          ? attemptsRes
          : [];
    }

    const targetAttemptId = String(normalizeSarvamAttemptId(data.sarvam_attempt_id) || '')
      .trim()
      .toLowerCase();
    const targetInteractionId = String(data.sarvam_interaction_id || '').trim();
    const matchedAttempt =
      items.find((item) => {
        const itemAttempt = normalizeSarvamAttemptId(
          item?.attempt_id || item?.outbound_attempt_id || item?.id
        );
        if (targetAttemptId && itemAttempt && itemAttempt.toLowerCase() === targetAttemptId) {
          return true;
        }
        const itemInteraction = String(item?.interaction_id || '').trim();
        return Boolean(targetInteractionId && itemInteraction && itemInteraction === targetInteractionId);
      }) || null;

    if (!matchedAttempt) {
      return await reconcileStaleCallIfNeeded();
    }

    const rawAttemptStatus =
      matchedAttempt.connectivity_status ||
      matchedAttempt.call_status ||
      matchedAttempt.attempt_status ||
      matchedAttempt.status ||
      matchedAttempt.state ||
      '';

    if (!rawAttemptStatus) {
      return await reconcileStaleCallIfNeeded();
    }

    const mappedAttemptStatus = mapSarvamStatus(
      rawAttemptStatus,
      Number(matchedAttempt.duration ?? matchedAttempt.duration_in_seconds ?? 0),
      matchedAttempt.agent_variables || data.final_agent_variables || {},
      matchedAttempt
    );

    if (ACTIVE_CALL_STATUSES.has(mappedAttemptStatus)) {
      const nextInteractionId = matchedAttempt.interaction_id || data.sarvam_interaction_id || null;
      if (mappedAttemptStatus !== status || nextInteractionId !== (data.sarvam_interaction_id || null)) {
        const livePatch = {
          call_status: mappedAttemptStatus,
          sarvam_interaction_id: nextInteractionId,
          updated_at: getServerTimestamp(),
          updated_at_ms: nowMs,
        };
        await screeningDoc.ref.set(livePatch, { merge: true }).catch(() => {});
        return {
          id: screeningDoc.id,
          ...data,
          ...livePatch,
        };
      }
      return await reconcileStaleCallIfNeeded();
    }

    let matchedInteraction = null;
    if (matchedAttempt.interaction_id) {
      try {
        const interRes = await fetchSarvamInteractions({
          startDatetime: startIso,
          endDatetime: endIso,
          includeTranscript: true,
          appId,
        });
        const interItems = Array.isArray(interRes?.items) ? interRes.items : [];
        matchedInteraction =
          interItems.find((it) => it.interaction_id === matchedAttempt.interaction_id) || null;
      } catch {
        // Proceed with attempt record alone
      }
    }

    return await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: screeningDoc.ref,
      screeningData: data,
      sarvamPayload: {
        attempt_id: normalizeSarvamAttemptId(
          matchedAttempt.attempt_id || matchedAttempt.id || data.sarvam_attempt_id
        ),
        interaction_id: matchedAttempt.interaction_id || null,
        channel_direction:
          matchedAttempt.channel_direction || data.call_direction || 'outbound',
        deployment_id: matchedAttempt.deployment_id || data.sarvam_deployment_id || null,
        app_version: matchedAttempt.app_version || data.sarvam_app_version || null,
        ended_by: matchedAttempt.ended_by || data.ended_by || null,
        bot_contact_identifier:
          matchedAttempt.bot_contact_identifier || data.bot_contact_identifier || null,
        status: rawAttemptStatus,
        duration:
          matchedInteraction?.duration_in_seconds ??
          matchedAttempt.duration ??
          matchedAttempt.duration_in_seconds ??
          0,
        failure_reason:
          matchedAttempt.failure_reason ||
          matchedAttempt.disconnect_reason ||
          matchedAttempt.error_message ||
          matchedAttempt.reason ||
          null,
        final_agent_variables:
          matchedInteraction?.final_agent_variables ||
          matchedInteraction?.agent_variables ||
          matchedAttempt?.agent_variables ||
          null,
        interaction_transcript: matchedInteraction?.transcript || null,
        needs_analytics_verify: false,
      },
      allowShortRecordingWait: Boolean(forceSync),
    });
  } catch (err) {
    console.warn('[ScreeningSync] Analytics sync warning:', err?.message);
    return await reconcileStaleCallIfNeeded();
  }
}
