export interface Interview {
    id: string;
    title: string;
    description: string;
    department?: string;
    duration: number;
    difficulty: 'Easy' | 'Medium' | 'Hard';
    strictness?: 'Low' | 'Medium' | 'Hard';
    questions: Question[];
    candidateId?: string;
    candidateEmails?: string[];
    recruiterId: string;
    scheduledAt: any; 
    status: 'Pending' | 'Invited' | 'Completed' | 'Cancelled';
    interviewLink?: string;
    accessCode: string;
    report?: InterviewReport;
    createdAt: any;
    updatedAt: any;
  }
  
  export interface Question {
    id: string;
    text: string;
    type: 'Code' | 'Theory';
    expectedOutput?: string;
    constraints?: string[];
  }
  
  export interface InterviewReport {
    id: string;
    interviewId: string;
    candidateId: string;
    score: number;
    feedback: string;
    codeAnalysis: CodeAnalysis[];
    recordingUrl?: string; // URL to the video recording of the interview
    completedAt: any;
  }
  
  export interface CodeAnalysis {
    questionId: string;
    language: string;
    code: string;
    output: string[];
    executionTime: number;
    pass: boolean; // Did the code pass all test cases?
  }
  
  export interface UserProfile {
    uid: string;
    email: string;
    role: 'candidate' | 'recruiter' | 'admin';
    openToApply?: boolean;
    name: string;
    displayName?: string;
    phone?: string;
    phoneNumber?: string;
    contactNumber?: string;
    photoURL?: string;
    company?: string;
    skills?: string[];
    experience?: number;
    resumeUrl?: string;
    domain?: string;
    preferredDomains?: string[];
    parentRecruiterId?: string;
    teamId?: string;
    isSecondary?: boolean;
    designation?: string;
    whatsappSessionId?: string;
    whatsappSessionPasscode?: string;
    customTemplates?: any;
  }

  export interface AuditLog {
    id: string;
    teamId: string;
    action: string;
    details: string;
    performedBy: {
      uid: string;
      name?: string;
      email?: string;
      role?: string;
      designation?: string;
    };
    createdAt: any;
  }
  
  export interface Job {
    id: string;
    recruiterId: string;
    title: string;
    description: string;
    requirements: string[];
    location: string;
    salary: number;
    postedAt: any;
  }
  
  export interface Application {
    id: string;
    jobId: string;
    candidateId: string;
    status: 'Applied' | 'Shortlisted' | 'Rejected' | 'Hired';
    appliedAt: any;
  }
  
  export interface Test {
    id: string;
    title: string;
    description: string;
    duration: number;
    questions: TestQuestion[];
    recruiterId: string;
    accessCode: string;
    passingScore?: number;
    nextInterviewId?: string;
    externalInterviewLink?: string;
    externalAccessCode?: string;
    createdAt: any;
  }
  
  export interface TestQuestion {
    id: string;
    text: string;
    options: string[];
    correctAnswer: number; 
  }
  
  export interface TestResult {
    id: string;
    testId: string;
    candidateId: string;
    score: number;
    answers: number[];
    emailSent?: boolean;
    emailError?: string;
    completedAt: any;
  }
  
export interface InterviewSubmission {
  id: string;
  candidateInfo?: { 
    name: string; 
    email: string; 
    phone?: string;
    gender?: string;
    dob?: string;
    age?: string;
    maritalStatus?: string;
    currentCity?: string;
    nativePlace?: string;
    qualificationBasic?: string;
    qualificationPG?: string;
    totalExperienceYears?: string;
    totalExperienceMonths?: string;
    currentCompanyName?: string;
    designation?: string;
    currentSalary?: string;
    expectedSalary?: string;
    employmentStatus?: string;
    isWorking?: boolean;
    noticePeriod?: string;
    noticePeriodVal?: string;
    noticePeriodUnit?: string;
    noticePeriodDays?: string;
    reasonForJobChange?: string;
    resumeUpdated?: string;
    highlightedSkillsForJob?: string;
    isFresher?: boolean;
    resumeText?: string; 
    language?: string; 
    experienceType?: string;
  };
  score: any;
  resumeScore?: any;
  qnaScore?: any;
  feedback: string;
  submittedAt?: any;
  meta?: { tabSwitchCount?: number; };
  questions?: string[];
  videoURLs?: Array<string | null>;
  transcriptTexts?: Array<string | null>;
  candidateResumeURL?: string;
  status?: 'Completed' | 'Terminated' | 'Shortlist' | 'Reject' | 'Hold';
  visibilitySettings?: {
    hiddenVideos?: Record<string, boolean>;
    hiddenQuestions?: Record<string, boolean>;
  };
  clientAccessExpiresAt?: any;
}

export interface InterviewState {
  jobId?: string;
  jobTitle: string;
  jobDescription: string;
  questions: string[];
  answers: Array<string | null>;
  videoURLs: Array<string | null>;
  transcriptIds: Array<string | null>;
  transcriptTexts?: Array<string | null>;
  candidateResumeURL: string | null;
  candidateResumeMimeType: string | null;
  candidateResumeBase64?: string | null;
  candidateResumeText?: string;
  language: string;
  currentQuestionIndex: number;
  pendingResponseCount?: number;
  isMock?: boolean;
  terminated?: boolean;
  strictness?: 'Low' | 'Medium' | 'Hard';
  fullSessionVideoUrl?: string | null;
  videoBookmarks?: Array<{
    type: 'question' | 'cross_question' | 'wrapup';
    questionIndex: number;
    title: string;
    timestampSec: number;
    formattedTime: string;
  }>;
  speechAnalytics?: {
    averageConfidence?: number;
    fillerWordsDetected?: number;
    sentiment?: string;
    detectedLanguage?: string;
  };
  crossQuestionsSummary?: Array<{
    parentQuestionIndex: number;
    question: string;
    answer: string;
  }>;
}

export interface VoiceInterviewQuestion {
  id: string;
  question: string;
  category: 'relocation' | 'notice_period' | 'salary' | 'skills' | 'experience' | 'general';
  expectedAnswerNotes?: string;
  isCustom?: boolean;
}

export interface VoiceInterview {
  id: string;
  jobId?: string;
  interviewId?: string;
  title: string;
  jobTitle?: string;
  jobDescription?: string;
  companyName?: string;
  location?: string;
  recruiterUID: string;
  teamId?: string;
  questions: VoiceInterviewQuestion[];
  screeningSettings?: {
    askRelocation?: boolean;
    relocationLocation?: string;
    askNoticePeriod?: boolean;
    askSalary?: boolean;
    allowCrossQuestioning?: boolean;
    maxCrossQuestionsPerQuestion?: number;
  };
  status: 'active' | 'paused' | 'archived';
  createdAt: any;
  updatedAt?: any;
}

export interface VoiceInterviewTurn {
  speaker: 'ai' | 'candidate';
  text: string;
  timestamp: string;
  isCrossQuestion?: boolean;
  intent?: 'answer' | 'repeat' | 'skip';
  questionId?: string;
}

export interface ScoringParameter {
  id?: string;
  name: string;
  category: 'Technical & Domain' | 'Communication & Presence' | 'Execution & Readiness';
  score: number; // 0 to 10
  benchmark: string; // e.g. "Exceptional (9.5/10)", "Proficient (8.0/10)"
  description: string;
  evaluation: string;
}

export interface VoiceInterviewResponse {
  id: string;
  voiceInterviewId: string;
  jobId?: string;
  recruiterUID: string;
  candidateInfo: {
    name: string;
    email: string;
    phone: string;
    currentCity?: string;
    resumeUrl?: string;
    resumeFileName?: string;
    resumeText?: string;
  };
  dialogueHistory: VoiceInterviewTurn[];
  answersSummary: Array<{
    question: string;
    answer: string;
    expectedAnswer?: string;
    evaluation?: string;
    crossQuestions?: Array<{ question: string; answer: string }>;
    score?: number;
    notes?: string;
  }>;
  scoringMatrix?: ScoringParameter[];
  screeningReport: {
    overallScore: number; // out of 10
    scoringMatrix?: ScoringParameter[];
    relocationStatus: 'Ready to relocate' | 'Already local' | 'Not willing to relocate' | 'Negotiable' | 'Not applicable';
    relocationDetails?: string; // specific relocation confirmation (e.g. to Nashik)
    noticePeriod: string; // e.g. "Immediate", "15 days", "30 days"
    noticePeriodDetails?: string;
    salaryExpectation: string; // e.g. "Current ₹4.5 LPA, Expected ₹6 LPA"
    salaryFit?: string;
    skillsRating: number; // out of 10
    skillsFeedback?: string; // in-depth technical analysis vs JD
    communicationRating: number; // out of 10
    summary: string;
    strengths: string[];
    concerns: string[];
    recommendation: 'Shortlist' | 'Hold' | 'Reject';
    recommendationReason?: string;
  };
  callDurationSeconds: number;
  audioRecordingUrl?: string;
  videoUrl?: string;
  candidateVideoUrl?: string;
  videoRecordingUrl?: string;
  fullSessionVideoUrl?: string;
  videoBookmarks?: Array<{
    type: 'question' | 'cross_question' | 'wrapup';
    questionIndex: number;
    title: string;
    timestampSec: number;
    formattedTime: string;
  }>;
  score?: string | number;
  resumeScore?: string | number;
  qnaScore?: string | number;
  tabSwitchCount?: number;
  recordingStorageKey?: string;
  candidateResumeUrl?: string;
  candidateResumeFileName?: string;
  status: 'Completed' | 'Terminated' | 'Shortlist' | 'Hold' | 'Reject';
  submittedAt: any;
  speechAnalytics?: {
    transcriptionEngine: string;
    averageConfidence?: number;
    fillerWordsDetected?: number;
    sentiment?: 'positive' | 'neutral' | 'negative';
    detectedLanguage?: string;
  };
}

export type AiScreeningLanguage = 'Auto' | 'English' | 'Hindi' | 'Marathi';

export type AiScreeningCallStatus =
  | 'initiated'
  | 'ringing'
  | 'in_progress'
  | 'connected'
  | 'completed'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'consent_declined'
  | 'disconnected'
  | 'callback_requested'
  | 'scheduled'
  | 'cancelled';

export type AiScreeningRecordingStatus =
  | 'pending'
  | 'processing'
  | 'available'
  | 'not_applicable'
  | 'failed'
  | 'deleted';

export type AiScreeningRecruiterDecision =
  | 'Shortlist'
  | 'Needs review'
  | 'Not proceeding'
  | 'Schedule interview';

export interface AiScreeningQuestionItem {
  id: string;
  category:
    | 'experience'
    | 'job_specific'
    | 'notice_period'
    | 'current_location'
    | 'salary_expectation'
    | 'interest_availability';
  question: string;
  grounded_in?: string;
}

export interface AiScreeningTranscriptTurn {
  turn_id: number | string;
  speaker: 'ai' | 'candidate';
  original_text: string;
  language?: string | null;
  english_translation?: string | null;
  timestamp?: string | null;
}

export interface AiScreeningQAPair {
  question: string;
  candidate_answer: string | null;
  language?: string | null;
  answered: boolean;
}

export interface AiScreeningExtractedAnswers {
  candidate_name?: string | null;
  desired_job_role?: string | null;
  notice_period: string | null;
  current_location: string | null;
  total_experience: string | null;
  relevant_experience: string | null;
  current_company: string | null;
  current_work_summary?: string | null;
  technical_skills: string[];
  project_experience: string[];
  current_salary?: string | null;
  expected_salary?: string | null;
  salary_expectation: string | null;
  job_interest: string | null;
  joining_availability: string | null;
  preferred_language: string | null;
  candidate_questions: string[];
  callback_requested?: boolean;
  callback_time_text?: string | null;
  callback_suggested_iso?: string | null;
  callback_suggested_ms?: number | null;
  screening_summary: string;
  follow_up_required: boolean;
  qa_pairs?: AiScreeningQAPair[];
}

export interface AiScreeningStructuredSummary {
  candidate_experience_summary: string | null;
  jd_relevance: string | null;
  relevant_technical_experience: string | null;
  missing_information: string[];
  potential_follow_up_questions: string[];
}

export interface AiScreeningScoreDimension {
  key: 'resume_match' | 'qa_depth' | 'technical_jd_fit' | 'communication_clarity' | 'logistics_readiness';
  label: string;
  score: number;
  max_score: 10;
  weight_percent: number;
  rationale: string;
  evidence: string[];
}

export interface AiScreeningScorecard {
  overall_score: number;
  max_score: 10;
  score_band: 'Strong Match' | 'Promising' | 'Needs Review' | 'Low Match' | 'Not Evaluated';
  verdict_headline: string;
  dimensions: AiScreeningScoreDimension[];
  evaluated_at: string;
  scorer: 'bedrock_mantle' | 'deterministic_grounded' | 'not_evaluated';
}

export interface AiScreeningTeamSettings {
  min_match_score: number;
  require_prescreen_before_call: boolean;
  auto_schedule_callbacks?: boolean;
  default_max_duration_seconds: number;
}

export interface AiPreScreenSummary {
  token: string | null;
  status: 'sent' | 'passed' | 'disqualified' | string;
  answers?: {
    current_ctc_lpa?: string;
    expected_ctc_lpa?: string;
    notice_period_days?: number | null;
    notice_period_label?: string;
    current_location?: string;
    open_to_relocate?: string;
    preferred_language?: string;
    willing_ai_call?: boolean;
  } | null;
  disqualification_reasons?: string[];
  submitted_at?: string | null;
}

export interface AiScreeningIntakeDetails {
  caller_name?: string | null;
  desired_job_role?: string | null;
  total_experience?: string | null;
  relevant_experience?: string | null;
  current_company?: string | null;
  current_work_summary?: string | null;
  current_location?: string | null;
  current_salary?: string | null;
  expected_salary?: string | null;
  notice_period?: string | null;
  preferred_language?: string | null;
  call_summary?: string | null;
}

export interface AiScreeningRecord {
  id: string;
  call_direction?: 'outbound' | 'inbound';
  is_new_caller?: boolean;
  ended_by?: string | null;
  bot_contact_identifier?: string | null;
  sarvam_deployment_id?: string | null;
  intake_details_json?: AiScreeningIntakeDetails | null;
  candidate_id: string;
  candidate_email?: string;
  candidate_name: string;
  candidate_phone: string;
  job_id: string;
  job_title: string;
  company_name?: string;
  recruiter_id: string;
  recruiter_name?: string;
  team_id: string;
  share_token?: string | null;
  share_enabled?: boolean;
  is_public_shared?: boolean;
  sarvam_attempt_id: string | null;
  sarvam_interaction_id: string | null;
  sarvam_agent_id: string;
  sarvam_app_version?: number | null;
  language: AiScreeningLanguage;
  detected_language?: string | null;
  max_duration_seconds?: number;
  questions_json: AiScreeningQuestionItem[];
  call_status: AiScreeningCallStatus;
  call_duration: number;
  call_started_at?: string | null;
  call_ended_at?: string | null;
  failure_reason?: string | null;
  needs_analytics_verify?: boolean;
  callback_requested?: boolean;
  callback_time_text?: string | null;
  callback_suggested_iso?: string | null;
  callback_suggested_ms?: number | null;
  callback_checked?: boolean;
  transcript_json: AiScreeningTranscriptTurn[];
  extracted_answers_json: AiScreeningExtractedAnswers | null;
  screening_summary: string;
  structured_summary_json?: AiScreeningStructuredSummary | null;
  scorecard_json?: AiScreeningScorecard | null;
  has_recording?: boolean;
  recording_status: AiScreeningRecordingStatus;
  recording_duration_seconds?: number | null;
  recording_size_bytes?: number | null;
  recording_channels?: number | null;
  recording_retention_until?: string | null;
  recording_error?: string | null;
  consent_status: 'granted' | 'pending' | 'declined' | 'revoked';
  consent_record_id?: string | null;
  match_score?: number | null;
  prescreen_status?: string | null;
  scheduled_for?: string | null;
  scheduled_for_ms?: number | null;
  rescheduled_from_id?: string | null;
  rescheduled_to_id?: string | null;
  rescheduled_for?: string | null;
  rescheduled_for_ms?: number | null;
  rescheduled_at?: string | null;
  reschedule_count?: number;
  reschedule_note?: string | null;
  attempt_number?: number;
  auto_scheduled_from_callback?: boolean;
  auto_scheduled_callback?: boolean;
  completed_via_inbound_id?: string | null;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  last_schedule_error?: string | null;
  recruiter_decision: AiScreeningRecruiterDecision | null;
  recruiter_notes: string;
  reviewed_by?: string | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  estimated_cost_inr?: number;
  estimated_cost_breakdown?: {
    billableMinutes: number;
    sarvamCostInr: number;
    telephonyCostInr: number;
    baseCostInr?: number;
    marginInr?: number;
    totalCostInr: number;
  };
  context_summary?: {
    resume_analysis_status: 'analyzed' | 'partial' | 'missing';
    total_experience_years: number | null;
    current_role: string;
    current_company: string;
    candidate_skills?: string[];
    candidate_projects?: string[];
    required_skills?: string[];
    required_experience?: string;
    job_location?: string;
  } | null;
  candidate_resume_url?: string | null;
  candidate_resume_file_name?: string | null;
  candidate_resume_text?: string | null;
  candidate_profile_snapshot?: {
    current_role?: string | null;
    current_company?: string | null;
    current_city?: string | null;
    qualification?: string | null;
    total_experience_years?: number | string | null;
    total_experience_months?: number | string | null;
    is_fresher?: boolean;
    skills?: string[];
    resume_summary?: string | null;
    projects?: string[];
  } | null;
  created_at?: any;
  updated_at?: any;
  created_at_ms?: number;
  updated_at_ms?: number;
}
