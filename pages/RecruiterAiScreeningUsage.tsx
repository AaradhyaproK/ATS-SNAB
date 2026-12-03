import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  DollarSign,
  ExternalLink,
  FileAudio,
  Loader2,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  AiScreeningUsageResponse,
  getAiScreeningUsage,
} from '../services/aiScreeningService';

function formatMinutes(seconds = 0) {
  const mins = (Number(seconds) || 0) / 60;
  return `${mins.toFixed(1)} min`;
}

export const RecruiterAiScreeningUsage: React.FC = () => {
  const navigate = useNavigate();
  const [usage, setUsage] = useState<AiScreeningUsageResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');

  const loadUsage = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getAiScreeningUsage();
      setUsage(data);
    } catch (err: any) {
      setError(err?.message || 'Unable to load AI Voice Screening usage metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsage();
  }, []);

  const dailyPct = usage
    ? Math.min(
        100,
        Math.round(((usage.daily?.calls_initiated || 0) / Math.max(1, usage.limits.dailyCallLimit)) * 100)
      )
    : 0;

  const monthlyPct = usage
    ? Math.min(
        100,
        Math.round(((usage.monthly?.calls_initiated || 0) / Math.max(1, usage.limits.monthlyCallLimit)) * 100)
      )
    : 0;

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#F8F9F5] text-[#111215] p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-100 px-2.5 py-0.5 rounded-full border border-emerald-200">
                <PhoneCall size={12} /> Sarvam Pay-as-you-go
              </span>
              <span className="text-[11px] font-mono text-[#73766C]">
                {usage?.monthKey || ''}
              </span>
            </div>
            <h1 className="text-2xl font-black tracking-tight text-[#111215]">
              AI Voice Screening Usage &amp; Cost Controls
            </h1>
            <p className="text-xs text-[#575A51] mt-1">
              Track daily and monthly outbound call quotas, connected minutes, and estimated Sarvam + telephony spend.
            </p>
          </div>

          <button
            type="button"
            onClick={loadUsage}
            disabled={loading}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-xl bg-[#111215] text-white text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh Usage</span>
          </button>
        </div>

        {/* Sarvam Configuration Banner */}
        {usage && !usage.sarvamConfigured && (
          <div className="p-4 rounded-2xl border border-amber-300 bg-amber-50 text-amber-900 flex items-start gap-3 text-xs">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-1">
              <p className="font-bold">Sarvam Voice Agents Server Configuration Incomplete</p>
              <p>
                Add these environment variables on the server to enable live outbound calls:{' '}
                <span className="font-mono font-semibold">{usage.missingSarvamKeys.join(', ')}</span>
              </p>
            </div>
          </div>
        )}

        {usage && usage.sarvamConfigured && (
          <div className="p-3.5 rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-900 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-600" />
              <span className="font-bold">Sarvam Outbound Telephony &amp; Analytics API Configured</span>
            </div>
            <span className="text-[11px] font-mono text-emerald-700">
              Max call: {Math.round(usage.limits.maxDurationSeconds / 60)}m • Duplicate guard: {usage.limits.duplicateWindowMinutes}m • Retention: {usage.limits.retentionDays}d
            </span>
          </div>
        )}

        {error && (
          <div className="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-xs font-semibold">
            {error}
          </div>
        )}

        {loading && !usage ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-[#575A51]">
            <Loader2 size={18} className="animate-spin text-emerald-600" />
            <span>Loading screening usage and cost telemetry...</span>
          </div>
        ) : usage ? (
          <>
            {/* Top Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Daily Calls ({usage.dayKey})</span>
                  <PhoneCall size={15} className="text-emerald-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  {usage.daily.calls_initiated}{' '}
                  <span className="text-xs font-semibold text-[#73766C]">/ {usage.limits.dailyCallLimit}</span>
                </div>
                <div className="h-2 rounded-full bg-[#F1F3EB] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${dailyPct >= 90 ? 'bg-rose-500' : 'bg-emerald-500'}`}
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Monthly Calls ({usage.monthKey})</span>
                  <Activity size={15} className="text-blue-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  {usage.monthly.calls_initiated}{' '}
                  <span className="text-xs font-semibold text-[#73766C]">/ {usage.limits.monthlyCallLimit}</span>
                </div>
                <div className="h-2 rounded-full bg-[#F1F3EB] overflow-hidden">
                  <div className="h-full rounded-full bg-blue-500" style={{ width: `${monthlyPct}%` }} />
                </div>
                <p className="text-[11px] text-[#73766C]">
                  {usage.monthly.calls_connected} connected • {usage.monthly.calls_failed} unconnected
                </p>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Estimated Cost / Candidate</span>
                  <DollarSign size={15} className="text-amber-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  ₹{Number(usage.monthly.avg_cost_per_candidate_inr || 0).toFixed(2)}
                </div>
                <p className="text-[11px] text-[#73766C]">
                  Rate basis: ₹{usage.limits.sarvamCostPerMinInr}/min Sarvam + ₹{usage.limits.telephonyCostPerMinInr}/min telephony
                </p>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Estimated Monthly Expense</span>
                  <Clock size={15} className="text-indigo-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  ₹{Number(usage.monthly.estimated_cost_inr || 0).toFixed(2)}
                </div>
                <p className="text-[11px] text-[#73766C]">
                  Total connected time: {formatMinutes(usage.monthly.total_duration_seconds)}
                </p>
              </div>
            </div>

            {/* Guardrails Summary */}
            <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 flex flex-wrap items-center justify-between gap-4 text-xs shadow-2xs">
              <div className="flex items-center gap-2 font-bold text-[#111215]">
                <ShieldCheck size={16} className="text-emerald-600" />
                <span>Active Cost &amp; Safety Guardrails (Pay-as-you-go)</span>
              </div>
              <div className="flex flex-wrap gap-3 text-[11px] text-[#575A51]">
                <span>• Explicit Recruiter Confirmation Required</span>
                <span>• Documented Candidate Consent Enforced</span>
                <span>• {usage.limits.duplicateWindowMinutes}-Min Duplicate Call Lock</span>
                <span>• Max {usage.limits.maxRecordingRetries} Recording Retries</span>
                <span>• {usage.limits.retentionDays}-Day Recording Retention</span>
              </div>
            </div>

            {/* Recent Calls Table */}
            <div className="rounded-2xl border border-[#E4E7DC] bg-white overflow-hidden shadow-2xs">
              <div className="px-5 py-4 border-b border-[#E4E7DC] flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#111215]">Recent Outbound AI Screening Calls</h2>
                <span className="text-xs text-[#73766C]">{usage.recentCalls.length} recent records</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F8F9F5] border-b border-[#E4E7DC] text-[10px] font-bold uppercase text-[#73766C]">
                      <th className="px-4 py-3">Candidate</th>
                      <th className="px-4 py-3">Job</th>
                      <th className="px-4 py-3">Language</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Score (/10)</th>
                      <th className="px-4 py-3">Duration</th>
                      <th className="px-4 py-3">Recording</th>
                      <th className="px-4 py-3">Decision</th>
                      <th className="px-4 py-3 text-right">Est. Cost</th>
                      <th className="px-4 py-3 text-right">AI Report</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E7DC]">
                    {usage.recentCalls.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center text-[#73766C]">
                          No outbound AI screening calls recorded yet.
                        </td>
                      </tr>
                    ) : (
                      usage.recentCalls.map((call) => {
                        const sc = call.scorecard_json;
                        const evaluated = Boolean(
                          sc && sc.score_band !== 'Not Evaluated' && sc.scorer !== 'not_evaluated'
                        );
                        return (
                          <tr
                            key={call.id}
                            onClick={() => navigate(`/recruiter/ai-screening/${call.id}`)}
                            className="hover:bg-[#F8F9F5] cursor-pointer transition-colors"
                          >
                            <td className="px-4 py-3">
                              <div className="font-bold text-[#111215]">{call.candidate_name}</div>
                              <div className="text-[11px] font-mono text-[#73766C]">{call.candidate_phone}</div>
                            </td>
                            <td className="px-4 py-3 font-medium">{call.job_title}</td>
                            <td className="px-4 py-3">{call.detected_language || call.language}</td>
                            <td className="px-4 py-3 capitalize font-semibold">{call.call_status.replace(/_/g, ' ')}</td>
                            <td className="px-4 py-3">
                              {evaluated && sc ? (
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold border ${
                                    sc.overall_score >= 7.5
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : sc.overall_score >= 5.5
                                        ? 'bg-[#D4F82C]/45 text-[#111215] border-[#a8ca12]'
                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                  }`}
                                >
                                  <Award size={11} />
                                  <span>{sc.overall_score.toFixed(1)}/10</span>
                                </span>
                              ) : (
                                <span className="text-[11px] text-[#73766C]">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3 font-mono">{call.call_duration || 0}s</td>
                            <td className="px-4 py-3">
                              <span className="inline-flex items-center gap-1 text-[11px]">
                                <FileAudio size={12} className="text-emerald-600" />
                                {call.recording_status}
                              </span>
                            </td>
                            <td className="px-4 py-3">{call.recruiter_decision || 'Pending'}</td>
                            <td className="px-4 py-3 text-right font-mono font-bold">
                              ₹{Number(call.estimated_cost_inr || 0).toFixed(2)}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <Link
                                to={`/recruiter/ai-screening/${call.id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-600/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-[11px] font-bold"
                              >
                                <span>Open Report</span>
                                <ExternalLink size={11} />
                              </Link>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
};

export default RecruiterAiScreeningUsage;
