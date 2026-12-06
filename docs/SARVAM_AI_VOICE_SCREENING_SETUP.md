# Sarvam AI Personalized Voice Screening — Setup, Configuration & Testing Guide

## 1. Architecture Summary

InterviewXpert extends its existing React + Vite + Vercel Serverless + Cloud Firestore + Private Amazon S3 stack with a dedicated outbound AI phone screening subsystem powered by **Sarvam Voice Agents (Samvaad)**:

- **Single Reusable Sarvam Agent**: One Samvaad voice agent (`SARVAM_APP_ID`, with optional `SARVAM_APP_VERSION=auto` to resolve the latest active deployment automatically) serves all candidates and jobs via dynamic `agent_variables` and an `on_start` context hook (`/api/ai-screening/on-start`).
- **Authenticated Backend Endpoints** (`api/ai-screening.js` + `api/_lib/*`):
  - `POST /api/ai-screening/start` (`dryRun: true` previews eligibility & personalized questions; `confirmed: true` triggers outbound call via Sarvam Instant Outbound API)
  - `POST /api/ai-screening/on-start` (Sarvam `on_start` API hook returning sanitized candidate + JD context)
  - `POST /api/ai-screening/webhook` (HMAC-SHA256 verified using `Sarvam-Signature` and `Sarvam-Timestamp` over raw request bytes, idempotent event logging in `ai_screening_webhook_events`, transcript translation + extraction, and private S3 WAV archival)
  - `GET /api/ai-screening/:id` & `POST /api/ai-screening/:id/sync` (auto-syncs call status & performs controlled exponential-backoff recording retrieval when delayed)
  - `GET /api/ai-screening/:id/transcript`
  - `GET /api/ai-screening/:id/recording` & `DELETE /api/ai-screening/:id/recording` (authenticated recruiter/team-authorized playback via short-lived 5-minute S3 signed URLs or authenticated byte-range streaming; supports retention deletion)
  - `POST /api/ai-screening/:id/review` (`Shortlist`, `Needs review`, `Not proceeding`, `Schedule interview` + recruiter notes)
  - `GET /api/candidates/:id/ai-screenings`
  - `GET /api/ai-screening/usage` & `POST /api/ai-screening/consent`
- **Database Collections (Firestore)**:
  - `ai_screenings` (indexed by `candidate_id`, `job_id`, `team_id`, `sarvam_attempt_id`, `sarvam_interaction_id`)
  - `ai_screening_webhook_events` (immutable server-only delivery log & idempotency guard)
  - `ai_screening_locks` (atomic duplicate-call prevention)
  - `ai_screening_usage` & `ai_screening_usage_daily` (daily/monthly quotas & Pay-as-you-go cost tracking)
  - `candidateConsents` (extended with `consentType: 'ai_voice_screening'` receipts)

---

## 2. Environment Variables (Server-Only — Never Add `VITE_` Prefix)

Add the following variables in `.env` (local) and Vercel **Project Settings → Environment Variables** (production):

```env
# Sarvam Voice Agents (Samvaad)
SARVAM_API_KEY=
SARVAM_ORG_ID=
SARVAM_WORKSPACE_ID=
SARVAM_APP_ID=
SARVAM_APP_VERSION=auto
SARVAM_DEPLOYMENT_ID=
SARVAM_CONNECTION_ID=
SARVAM_AGENT_PHONE=

# Signed Webhook & On-Start Hook Secrets
SARVAM_WEBHOOK_ID=
SARVAM_WEBHOOK_SECRET=
SARVAM_ON_START_SECRET=
SARVAM_WEBHOOK_PUBLIC_URL=https://www.interviewxpert.in/api/ai-screening/webhook

# Firebase Admin SDK (Required for API auth & Firestore writes)
FIREBASE_SERVICE_ACCOUNT_KEY=
# Or individual fields:
FIREBASE_PROJECT_ID=ats-1-7d621
FIREBASE_CLIENT_EMAIL=
FIREBASE_PRIVATE_KEY=

# Private Amazon S3 Storage (WAV Call Recordings)
AWS_S3_ACCESS_KEY_ID=
AWS_S3_SECRET_ACCESS_KEY=
AWS_S3_REGION=ap-south-1
AWS_S3_BUCKET_NAME=interviewxpert-storage

# Cost & Policy Controls (Pay-as-you-go Defaults)
SARVAM_MAX_CALL_DURATION_SEC=420
SARVAM_DAILY_CALL_LIMIT=100
SARVAM_MONTHLY_CALL_LIMIT=2000
SARVAM_DUPLICATE_WINDOW_MINUTES=15
SARVAM_RETENTION_DAYS=90
SARVAM_MAX_RECORDING_RETRIES=5
SARVAM_COST_PER_MIN_INR=4.5
SARVAM_TELEPHONY_COST_PER_MIN_INR=1.2
```

> **Security Reminder**: Never store `SARVAM_*`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_SERVICE_ACCOUNT_KEY`, or `AWS_S3_*` under `VITE_` variables. Ensure your S3 bucket (`interviewxpert-storage`) blocks public read access on `ai-screenings/*`.

---

## 3. Sarvam Samvaad Agent & Webhook Configuration Steps

1. **Create One Reusable Voice Agent in Samvaad (`indus.sarvam.ai/samvaad`)**:
   - **Languages Allowed**: Select **English (`en-IN`)**, **Hindi (`hi-IN`)**, and **Marathi (`mr-IN`)**.
   - **Starting Language**: Set dynamically or default to `English`, and toggle **Switch Language During Call = ON**.
   - **Agent Variables (Inputs)**:
     `screening_id`, `platform_name`, `company_name`, `candidate_name`, `job_title`, `required_experience`, `required_skills`, `job_location`, `job_responsibilities`, `candidate_experience_years`, `candidate_current_role`, `candidate_current_company`, `candidate_previous_companies`, `candidate_skills`, `candidate_projects`, `preferred_language`, `max_duration_seconds`, `screening_questions`.
   - **Agent Variables (Outputs to extract during/at end of call)**:
     `notice_period`, `current_location`, `total_experience`, `relevant_experience`, `current_company`, `technical_skills`, `project_experience`, `salary_expectation`, `job_interest`, `joining_availability`, `preferred_language`, `candidate_questions`, `recording_consent_confirmed`, `call_outcome`, `follow_up_required`.

2. **System Prompt Guidelines for the Samvaad Agent**:
   - Greet `{{candidate_name}}` politely, identify yourself as an AI recruitment assistant calling from `{{platform_name}}` (InterviewXpert) on behalf of `{{company_name}}` regarding the `{{job_title}}` role.
   - Explicitly disclose that the call is being recorded and analyzed by AI for recruitment evaluation, and obtain verbal agreement (`recording_consent_confirmed`) **before** asking screening questions. If declined, thank the candidate politely and end the call (`call_outcome = "consent_declined"`).
   - Offer language choice (English, Hindi, or Marathi — starting in `{{preferred_language}}`) and switch naturally if the candidate speaks in another supported language.
   - Ask **one question at a time** from `{{screening_questions}}`, ask relevant short follow-up questions based on what the candidate says, avoid repeating already-answered questions, handle interruptions naturally, and end politely within `{{max_duration_seconds}}` seconds.

3. **Configure the `on_start` API Hook in Samvaad**:
   - Method & URL: `POST https://www.interviewxpert.in/api/ai-screening/on-start`
   - Header: `X-Sarvam-Hook-Secret: <SARVAM_ON_START_SECRET>`
   - Body: `{"screening_id": "{{screening_id}}"}`
   - Map JSON response fields into Agent Variables.

4. **Create a Signed Webhook Config via Sarvam API**:
   ```bash
   curl -X POST "https://apps.sarvam.ai/api/scheduling/v1/orgs/$SARVAM_ORG_ID/workspaces/$SARVAM_WORKSPACE_ID/webhooks" \
     -H "X-API-Key: $SARVAM_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "InterviewXpert AI Screening Webhook",
       "url": "https://www.interviewxpert.in/api/ai-screening/webhook"
     }'
   ```
   - Save the returned `webhook_id` as `SARVAM_WEBHOOK_ID` and the one-time `signing_secret` (`whsec_...`) as `SARVAM_WEBHOOK_SECRET`.

5. **Deploy Firestore Security Rules & Composite Indexes**:
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes
   ```

---

## 4. Testing Guide

### A. Automated Unit & Integration Tests (All 12 Scenarios)

Run the Node.js verification suite:

```bash
node --test tests/aiScreening.test.mjs
```

Verified automated scenarios include:
1. English, Hindi, and Marathi language normalization & transcript translation handling
2. Grounded question generation for 2-year vs 8-year candidates and missing-resume candidates (verifying no fabricated companies/experience)
3. Candidate non-answer (`no_answer`) and unconnected calls (verifying zero recording fetch and `null` extracted answers)
4. Candidate recording consent rejection (`consent_declined`)
5. Candidate mid-call disconnection (`disconnected`) preserving partial answers and flagging `missing_information`
6. Idempotent handling of duplicate Sarvam webhook deliveries (HMAC-SHA256 verified)
7. Delayed recording retrieval (`404` -> `processing` backoff -> `available`)
8. Cross-recruiter / cross-team access isolation (`403 Forbidden` on recordings and screening details)
9. Phone E.164 normalization, PII stripping from Sarvam agent variables, and duplicate-call / consent / daily-limit enforcement

### B. Live End-to-End Verification Checklist

1. Start local dev or deploy to Vercel (`npm run dev`).
2. Add or onboard a candidate with a valid mobile number and AI voice screening consent opted in (or log documented consent on the candidate profile).
3. Open the candidate profile in **Resume Dump**, **Candidate Responses (Hot Leads)**, or **Pipeline Kanban**.
4. Confirm the **AI VOICE SCREENING** panel displays candidate details, language selector, resume analysis status, and eligibility.
5. Click **Call Candidate**, verify the confirmation dialog displays candidate name, phone, job title, language, consent status, and grounded personalized questions, and click **Confirm & Call Candidate Now**.
6. Answer the live call on your phone (test English, Hindi, Marathi, and language switching).
7. Verify on completion:
   - Status updates to `Completed` with actual duration and Sarvam `interaction_id`
   - Built-in WAV player plays the dual-channel recording and **Download WAV** works
   - Chronological transcript shows original language + English translation + search filter
   - Extracted answers show candidate-stated values (with `null` shown as *"Not provided by candidate"*)
   - Recruiter Decision (`Shortlist`, `Needs review`, `Not proceeding`, `Schedule interview`) and notes persist cleanly.
