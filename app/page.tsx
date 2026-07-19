"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { analyzeManuscriptInBrowser } from "@/lib/client-matcher";
import { JournalProfileLookupError, profileJournalInBrowser } from "@/lib/client-journal-profile";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

type ManuscriptInput = {
  title: string;
  abstract: string;
  articleType: string;
};

type AnalyzeResult = {
  query: string;
  manuscript: {
    title: string;
    articleType: string;
    inferredMethods: string[];
    inferredSampleSize: string;
    keyTerms: string[];
  };
  scoringLogic: {
    matchScore: string;
    confidenceScore: string;
    caveat: string;
  };
  totals: { seedWorks: number; candidateJournals: number; recentWorks: number };
  results: JournalResult[];
  report: string;
};

type JournalResult = {
  sourceId: string;
  name: string;
  publisher: string;
  score: number;
  matchScore: number;
  confidenceScore: number;
  lane: string;
  seedCount: number;
  recentWorksCount: number;
  components: Record<string, number>;
  tierSignal: {
    score: number;
    label: string;
    basis: string;
  };
  inferredPaperSignals: {
    methods: string[];
    sampleSize: string;
    designStrength: number;
  };
  comparable: Array<{ title: string; year: number | null; citedBy: number; score: number }>;
  diagnosis: string[];
  scoreNotes: string[];
};

type JournalProfileInput = {
  journalName: string;
  startYear: number;
  endYear: number;
  includeYtd: boolean;
};

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";
const STATIC_EXPORT = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";

type JournalSuggestion = {
  name: string;
  publisher: string;
  issnL: string | null;
  issn: string[];
  worksCount: number | null;
};

type JournalProfileResult = {
  publicationListAuthority: {
    provider: string;
    status: "authoritative" | "unavailable";
    note: string;
  };
  selectedJournal: {
    name: string;
    publisher: string;
    issnL: string | null;
    worksCount: number | null;
  };
  journalIndex: JournalIndex;
  alternatives: Array<{ name: string; publisher: string; worksCount: number | null }>;
  years: { start: number; end: number; currentYtd: number | null };
  connectorStatus: Array<{ name: string; status: string; role: string }>;
  totals: { completeWindowPapers: number; ytdPapers: number; allProfiledPapers: number };
  coverage: {
    total: number;
    recommendedPublicationCount: number;
    recommendedCountLabel: string;
    recommendedCountSource: string;
    countConfidence: string;
    countAuditNotes: string[];
    countValidationSources: Array<{ name: string; status: string; count: number | null; matchedDoiCount?: number; note: string }>;
    publicationCountTotal: number;
    publicationWithAbstract: number;
    publicationWithFullText: number;
    publicationTitleOnly: number;
    issueContainerRecords: number;
    preferenceProfileTotal: number;
    excludedFromPreferenceProfile: number;
    preferenceWithAbstract: number;
    preferenceWithFullText: number;
    withTitleOnly: number;
    withAbstract: number;
    withFullText: number;
    missingAbstract: number;
    missingFullText: number;
    abstractOnly: number;
    fullTextOrOa: number;
    sourceBreakdown: Array<{ label: string; count: number }>;
    articleTypeBreakdown: Array<{ label: string; count: number }>;
    excludedRecords: Array<{ title: string; date: string | null; doi: string | null; type: string; reason: string | null }>;
  };
  topicProfile: {
    topTopics: Array<{ label: string; count: number }>;
    keywordClusters: Array<{ label: string; count: number }>;
    byYear: Array<{ year: number; count: number; topTopics: Array<{ label: string; count: number }> }>;
    emerging: Array<{ label: string; change: number }>;
    declining: Array<{ label: string; change: number }>;
  };
  methodProfile: {
    methodCounts: Array<{ label: string; count: number }>;
    byYear: Array<{ year: number; count: number; methods: Array<{ label: string; count: number }> }>;
    methodDiversityScore: number;
    experimentFriendlinessScore: number;
    computationalMomentumScore: number;
  };
  publicationCalendar: {
    totalMonths: number;
    activeMonths: number;
    cadence: string;
    busiestMonths: Array<{ month: string; count: number }>;
    months: Array<{
      month: string;
      count: number;
      papers: Array<{
        id: string;
        title: string;
        abstract: string;
        abstractSource: string | null;
        hasAbstract: boolean;
        date: string | null;
        year: number | null;
        doi: string | null;
        articleTypeLabel: string;
        methodSummary: string;
        evidencePool: "fullTextOrOa" | "abstractOnly" | "titleOnly";
        issueLabel: string | null;
        officialUrl: string | null;
      }>;
    }>;
  };
  geography: Array<{ country: string; count: number; share: number }>;
  trend: { interpretation: string[]; dominantTopics: string[]; emergingTopics: string[]; dominantMethods: string[] };
  evidencePools: {
    fullTextOrOa: ProfilePaper[];
    abstractOnly: ProfilePaper[];
    titleOnly: ProfilePaper[];
  };
  papers: ProfilePaper[];
  report: string;
};

type JournalIndex = {
  provider: "Clarivate Web of Science Journals API";
  status: "not_configured" | "found" | "not_found" | "error";
  message: string;
  jcrYear: number | null;
  journalId: string | null;
  journalName: string | null;
  issn: string | null;
  eIssn: string | null;
  ssciQuartile: string;
  impactFactor: string;
  jci: string;
  jciQuartile: string;
  categories: Array<{ name: string; edition: string; rank?: string; quartile?: string; percentile?: number }>;
  totalCites: number | null;
  fiveYearImpactFactor: number | null;
  immediacyIndex: number | null;
  citedHalfLife: number | string | null;
  source: string;
};

type ProfilePaper = {
  id: string;
  title: string;
  openAlexType: string | null;
  articleType: string;
  articleTypeLabel: string;
  includedInPublicationCount: boolean;
  includedInPreferenceProfile: boolean;
  exclusionReason: string | null;
  year: number | null;
  date: string | null;
  doi: string | null;
  citedBy: number;
  abstract: string;
  abstractSource: string | null;
  hasAbstract: boolean;
  hasFullText: boolean;
  fullTextSource: string | null;
  evidencePool: "fullTextOrOa" | "abstractOnly" | "titleOnly";
  topics: string[];
  methods: string[];
  methodSummary: string;
  countries: string[];
  metadataSources: string[];
  publicationListSource: string;
  officialUrl: string | null;
  issueLabel: string | null;
};

const INITIAL_INPUT: ManuscriptInput = {
  title: "Stereotype threat, social evaluation, and inequality reproduction in algorithm-assisted hiring",
  abstract:
    "This study examines how stereotype threat and social evaluation shape perceived competence, anxiety, and opportunity allocation in algorithm-assisted hiring. Across two preregistered survey experiments with adult job seekers, participants evaluated equivalent candidate profiles that varied by gender, class background, and rural-urban origin. We estimate treatment effects using regression models and test whether anxiety and perceived fit mediate biased evaluations. The findings connect social psychological mechanisms with sociological theories of status, stigma, and inequality reproduction in emerging AI-mediated institutions.",
  articleType: "Empirical article"
};

const CURRENT_YEAR = new Date().getFullYear();
const INITIAL_PROFILE_INPUT: JournalProfileInput = {
  journalName: "Journal of Social Issues",
  startYear: CURRENT_YEAR,
  endYear: CURRENT_YEAR,
  includeYtd: false
};

async function readApiPayload(response: Response) {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const fallback = response.ok
      ? "The server returned an unreadable response."
      : `The server returned ${response.status}: ${text.slice(0, 140)}`;
    return { error: fallback };
  }
}

export default function Home() {
  const [mode, setMode] = useState<"match" | "intelligence">("intelligence");
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [input, setInput] = useState<ManuscriptInput>(INITIAL_INPUT);
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysisNotice, setAnalysisNotice] = useState<string | null>(null);
  const [profileInput, setProfileInput] = useState<JournalProfileInput>(INITIAL_PROFILE_INPUT);
  const [profile, setProfile] = useState<JournalProfileResult | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileSuggestions, setProfileSuggestions] = useState<JournalSuggestion[]>([]);

  const selected = useMemo(() => {
    if (!analysis?.results.length) return null;
    return analysis.results.find((result) => result.sourceId === selectedSourceId) || analysis.results[0];
  }, [analysis, selectedSourceId]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(display-mode: standalone)");
    const standalone = mediaQuery.matches || Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
    setIsStandalone(standalone);

    function handleBeforeInstallPrompt(event: Event) {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    return () => window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
  }, []);

  async function analyze(event?: FormEvent) {
    event?.preventDefault();
    setLoading(true);
    setError(null);
    setAnalysisNotice(null);
    try {
      if (STATIC_EXPORT) {
        const fallback = (await analyzeManuscriptInBrowser(input)) as AnalyzeResult;
        setAnalysis(fallback);
        setSelectedSourceId(fallback.results?.[0]?.sourceId || null);
        setAnalysisNotice("JournalFit completed this ranking in your browser using OpenAlex public metadata.");
        return;
      }

      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      });
      const payload = await readApiPayload(response);
      if (!response.ok) throw new Error(String(payload.error || "Analysis failed"));
      setAnalysis(payload as AnalyzeResult);
      const results = Array.isArray(payload.results) ? payload.results : [];
      setSelectedSourceId((results[0] as JournalResult | undefined)?.sourceId || null);
    } catch (err) {
      try {
        const fallback = (await analyzeManuscriptInBrowser(input)) as AnalyzeResult;
        setAnalysis(fallback);
        setSelectedSourceId(fallback.results?.[0]?.sourceId || null);
        setAnalysisNotice("The hosted API route was unavailable, so JournalFit completed this ranking in your browser using OpenAlex public metadata.");
      } catch (fallbackError) {
        setError(fallbackError instanceof Error ? fallbackError.message : err instanceof Error ? err.message : "Analysis failed");
      }
    } finally {
      setLoading(false);
    }
  }

  async function profileJournal(event?: FormEvent) {
    event?.preventDefault();
    setProfileLoading(true);
    setProfileError(null);
    setProfileNotice(null);
    setProfileSuggestions([]);
    try {
      if (STATIC_EXPORT) {
        const fallback = (await profileJournalInBrowser(profileInput)) as JournalProfileResult;
        setProfile(fallback);
        setProfileSuggestions([]);
        setProfileNotice("JournalFit completed this profile in your browser using OpenAlex public metadata.");
        return;
      }

      const response = await fetch("/api/journal-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profileInput)
      });
      const payload = await readApiPayload(response);
      if (!response.ok) {
        setProfile(null);
        setProfileSuggestions(Array.isArray(payload.suggestions) ? payload.suggestions : []);
        throw new Error(String(payload.message || payload.error || "Journal profile failed"));
      }
      setProfile(payload as JournalProfileResult);
    } catch (err) {
      try {
        const fallback = (await profileJournalInBrowser(profileInput)) as JournalProfileResult;
        setProfile(fallback);
        setProfileSuggestions([]);
        setProfileNotice("The hosted journal-profile API route was unavailable, so JournalFit completed this profile in your browser using OpenAlex public metadata.");
      } catch (fallbackError) {
        setProfile(null);
        if (fallbackError instanceof JournalProfileLookupError) {
          setProfileSuggestions(fallbackError.suggestions);
        }
        setProfileError(fallbackError instanceof Error ? fallbackError.message : err instanceof Error ? err.message : "Journal profile failed");
      }
    } finally {
      setProfileLoading(false);
    }
  }

  function update<K extends keyof ManuscriptInput>(key: K, value: ManuscriptInput[K]) {
    setInput((current) => ({ ...current, [key]: value }));
  }

  function updateProfile<K extends keyof JournalProfileInput>(key: K, value: JournalProfileInput[K]) {
    setProfileInput((current) => ({ ...current, [key]: value }));
  }

  async function copyReport() {
    const report = mode === "intelligence" ? profile?.report : analysis?.report;
    if (!report) return;
    await navigator.clipboard.writeText(report);
  }

  async function installApp() {
    if (!installPrompt) {
      setInstallHelpOpen(true);
      return;
    }
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setInstallPrompt(null);
      setIsStandalone(true);
    } else {
      setInstallHelpOpen(true);
    }
  }

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#product" aria-label="JournalFit home">
          <span className="mark" aria-hidden="true">
            <img src={`${BASE_PATH}/icons/journalfit-mark.svg`} alt="" />
          </span>
          <span>
            <strong>JournalFit</strong>
            <small>Journal strategy intelligence</small>
          </span>
        </a>
        <div className="top-actions">
          <button className="ghost" onClick={installApp} disabled={isStandalone}>
            {isStandalone ? "Installed" : "Install app"}
          </button>
          <button className="ghost" onClick={copyReport} disabled={mode === "intelligence" ? !profile?.report : !analysis?.report}>
            Copy report
          </button>
        </div>
      </header>

      {installHelpOpen ? (
        <div className="install-overlay" role="dialog" aria-modal="true" aria-labelledby="install-title">
          <section className="install-dialog">
            <div>
              <p className="kicker">Install JournalFit</p>
              <h2 id="install-title">Add JournalFit to your device</h2>
              <p>
                If your browser does not show a native install prompt, use the browser menu to add JournalFit to your home screen or dock.
              </p>
            </div>
            <div className="install-grid">
              <article>
                <strong>Chrome or Edge</strong>
                <span>Open the browser menu and choose Install app, or look for the install icon in the address bar.</span>
              </article>
              <article>
                <strong>iPhone or iPad</strong>
                <span>Open this site in Safari, tap Share, then choose Add to Home Screen.</span>
              </article>
              <article>
                <strong>Mac Safari</strong>
                <span>Use File, then Add to Dock. The app will open in its own window.</span>
              </article>
            </div>
            <button className="primary-button" type="button" onClick={() => setInstallHelpOpen(false)}>
              Got it
            </button>
          </section>
        </div>
      ) : null}

      <section className="hero" id="product">
        <div className="hero-copy">
          <p className="kicker">Publication insights for researchers</p>
          <h1>Journal Strategy Intelligence</h1>
          <p>
            JournalFit reads recent article records month by month, surfaces abstracts and method signals, and ranks journals for your manuscript using traceable public metadata.
          </p>
          <div className="hero-actions">
            <a className="primary-link" href="#analyzer">
              Start analysis
            </a>
          </div>
        </div>
        <div className="hero-panel" aria-label="JournalFit workflows">
          <div>
            <span>01</span>
            <strong>Journal Intelligence</strong>
            <p>Month-by-month publication lists with titles, dates, article types, methods, and abstracts.</p>
          </div>
          <div>
            <span>02</span>
            <strong>Journal Matcher</strong>
            <p>Paste a title and abstract to rank the top 30 journal matches with fit and publication-confidence signals.</p>
          </div>
          <div>
            <span>03</span>
            <strong>Transparent Scoring</strong>
            <p>See the topic, method, comparable-paper, tier, and evidence components behind each recommendation.</p>
          </div>
        </div>
      </section>

      <div className="mode-switch" id="analyzer">
        <button className={mode === "intelligence" ? "mode-button active" : "mode-button"} type="button" onClick={() => setMode("intelligence")}>
          Journal Intelligence
        </button>
        <button className={mode === "match" ? "mode-button active" : "mode-button"} type="button" onClick={() => setMode("match")}>
          Journal Matcher
        </button>
      </div>

      {mode === "match" ? (
        <ManuscriptJournalMatcher
          input={input}
          update={update}
          analyze={analyze}
          loading={loading}
          error={error}
          notice={analysisNotice}
          analysis={analysis}
          selected={selected}
          setSelectedSourceId={setSelectedSourceId}
        />
      ) : (
        <JournalIntelligence
          profileInput={profileInput}
          updateProfile={updateProfile}
          profileJournal={profileJournal}
          loading={profileLoading}
          error={profileError}
          notice={profileNotice}
          suggestions={profileSuggestions}
          profile={profile}
        />
      )}

    </main>
  );
}

function ManuscriptJournalMatcher({
  input,
  update,
  analyze,
  loading,
  error,
  notice,
  analysis,
  selected,
  setSelectedSourceId
}: {
  input: ManuscriptInput;
  update: <K extends keyof ManuscriptInput>(key: K, value: ManuscriptInput[K]) => void;
  analyze: (event?: FormEvent) => Promise<void>;
  loading: boolean;
  error: string | null;
  notice: string | null;
  analysis: AnalyzeResult | null;
  selected: JournalResult | null;
  setSelectedSourceId: (id: string) => void;
}) {
  return (
    <section className="workspace">
      <form className="panel form-panel" onSubmit={analyze}>
        <div className="panel-head">
          <h2>Manuscript journal matcher</h2>
          <p>Paste the core manuscript information. Methods, sample signals, and topic terms are inferred from the abstract.</p>
        </div>
        <label>
          Title
          <input value={input.title} onChange={(event) => update("title", event.target.value)} />
        </label>
        <label>
          Abstract
          <textarea value={input.abstract} onChange={(event) => update("abstract", event.target.value)} />
        </label>
        <label>
          Article type
          <select value={input.articleType} onChange={(event) => update("articleType", event.target.value)}>
            <option>Empirical article</option>
            <option>Brief report</option>
            <option>Registered report</option>
            <option>Review article</option>
            <option>Methods paper</option>
            <option>Theoretical article</option>
          </select>
        </label>
        <button className="primary-button" disabled={loading} type="submit">
          {loading ? "Ranking journals..." : "Rank top journals"}
        </button>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
      </form>

      <section className="results">
        <div className="metrics">
          <Stat label="seed works" value={analysis?.totals.seedWorks ?? 0} />
          <Stat label="candidate journals" value={analysis?.totals.candidateJournals ?? 0} />
          <Stat label="recent works profiled" value={analysis?.totals.recentWorks ?? 0} />
          <Stat label="top match score" value={analysis?.results[0]?.matchScore ?? 0} />
        </div>
        {analysis && (
          <div className="three-col">
            <InfoCard title="Inferred methods" text={analysis.manuscript.inferredMethods.join(", ") || "No clear method signal detected from the abstract."} />
            <InfoCard title="Inferred sample" text={analysis.manuscript.inferredSampleSize} />
            <InfoCard title="Score caveat" text={analysis.scoringLogic.caveat} />
          </div>
        )}
        <div className="rank-area">
          <section className="panel">
            <div className="panel-head">
              <h2>Top 30 journal matches</h2>
              <p>{analysis ? `Search query: ${analysis.query}. Badge: match score above, publication confidence below.` : "Run the matcher to fetch live OpenAlex candidates."}</p>
            </div>
            <div className="journal-list">
              {(analysis?.results || []).map((journal, index) => (
                <button className={selected?.sourceId === journal.sourceId ? "journal selected" : "journal"} key={journal.sourceId} onClick={() => setSelectedSourceId(journal.sourceId)}>
                  <span className="rank">{index + 1}</span>
                  <span className="journal-main">
                    <strong>{journal.name}</strong>
                    <small>
                      {journal.publisher} · {journal.lane} · {journal.tierSignal.label}
                    </small>
                  </span>
                  <span className="dual-score">
                    <strong>{journal.matchScore}</strong>
                    <small>{journal.confidenceScore}</small>
                  </span>
                </button>
              ))}
              {!analysis && <p className="empty">No report yet. The first run may take 15-30 seconds because it profiles live journal data for up to 30 recommendations.</p>}
            </div>
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>{selected?.name || "Journal evidence"}</h2>
              <p>{selected ? `${selected.publisher} · match ${selected.matchScore}/100 · confidence ${selected.confidenceScore}/100` : "Select a journal to inspect component scores."}</p>
            </div>
            {selected ? (
              <div className="detail-grid">
                <MetricBar label="Topic fit" value={selected.components.topicFit} />
                <MetricBar label="Comparable papers" value={selected.components.comparableFit} />
                <MetricBar label="Method fit" value={selected.components.methodFit} />
                <MetricBar label="Article type" value={selected.components.articleTypeFit} />
                <MetricBar label="Tier realism" value={selected.components.tierFit} />
                <MetricBar label="Evidence depth" value={selected.components.evidenceDepth} />
                <EvidenceList title="Comparable recent papers" items={selected.comparable.slice(0, 4).map((paper) => `${paper.title} (${paper.year || "n.d."}) · similarity ${paper.score}/100`)} />
                <EvidenceList title="Score diagnosis" items={selected.diagnosis} />
                <EvidenceList title="Underlying logic" items={analysis?.scoringLogic ? [analysis.scoringLogic.matchScore, analysis.scoringLogic.confidenceScore, ...selected.scoreNotes] : selected.scoreNotes} />
              </div>
            ) : (
              <p className="empty padded">Evidence will appear after analysis.</p>
            )}
          </section>
        </div>
        <ReportPanel title="Generated journal matcher report" subtitle="Top-30 journal recommendations with transparent scoring logic." report={analysis?.report || "Run the matcher to generate a report."} />
      </section>
    </section>
  );
}

function JournalIntelligence({
  profileInput,
  updateProfile,
  profileJournal,
  loading,
  error,
  notice,
  suggestions,
  profile
}: {
  profileInput: JournalProfileInput;
  updateProfile: <K extends keyof JournalProfileInput>(key: K, value: JournalProfileInput[K]) => void;
  profileJournal: (event?: FormEvent) => Promise<void>;
  loading: boolean;
  error: string | null;
  notice: string | null;
  suggestions: JournalSuggestion[];
  profile: JournalProfileResult | null;
}) {
  return (
    <section className="workspace journal-workspace">
      <form className="panel form-panel" onSubmit={profileJournal}>
        <div className="panel-head">
          <h2>Journal profile</h2>
          <p>Resolve a journal and profile its recent topic, method, coverage, and trend signals.</p>
        </div>
        <label>
          Journal name
          <input value={profileInput.journalName} onChange={(event) => updateProfile("journalName", event.target.value)} />
        </label>
        <div className="two-col">
          <label>
            Start year
            <input type="number" value={profileInput.startYear} min={1990} max={CURRENT_YEAR} onChange={(event) => updateProfile("startYear", Number(event.target.value))} />
          </label>
          <label>
            End year
            <input type="number" value={profileInput.endYear} min={1990} max={CURRENT_YEAR} onChange={(event) => updateProfile("endYear", Number(event.target.value))} />
          </label>
        </div>
        <label className="toggle-row">
          <input type="checkbox" checked={profileInput.includeYtd} onChange={(event) => updateProfile("includeYtd", event.target.checked)} />
          Include current-year YTD separately
        </label>
        <button className="primary-button" disabled={loading} type="submit">
          {loading ? "Profiling journal..." : "Profile journal"}
        </button>
        {notice && <p className="notice">{notice}</p>}
        {error && (
          <div className="error">
            <strong>Journal not verified</strong>
            <p>{error}</p>
            {suggestions.length > 0 && (
              <div className="suggestions">
                <span>You may be looking for:</span>
                {suggestions.map((suggestion) => (
                  <button key={`${suggestion.name}-${suggestion.issnL || suggestion.publisher}`} type="button" onClick={() => updateProfile("journalName", suggestion.name)}>
                    <strong>{suggestion.name}</strong>
                    <small>
                      {suggestion.publisher}
                      {suggestion.issnL ? ` · ISSN-L ${suggestion.issnL}` : ""}
                    </small>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </form>

      <section className="results">
        <div className="metrics">
          <Stat label="papers listed" value={profile?.coverage.publicationCountTotal ?? 0} />
          <Stat label="with abstracts" value={profile?.coverage.publicationWithAbstract ?? 0} />
          <Stat label="OA/full text" value={profile?.coverage.publicationWithFullText ?? 0} />
          <Stat label="active months" value={profile?.publicationCalendar.activeMonths ?? 0} />
        </div>

        {profile ? (
          <>
            <MonthlyPublicationList calendar={profile.publicationCalendar} />
            <details className="panel audit-panel">
              <summary>Count and coverage check</summary>
              <div className="detail-grid">
                <InfoCard title="Publication rhythm" text={`${profile.publicationCalendar.cadence}. Active months: ${profile.publicationCalendar.activeMonths}/${profile.publicationCalendar.totalMonths}.`} />
                <InfoCard title="Paper pool" text={`${profile.coverage.publicationCountTotal} publisher article records, ${profile.coverage.publicationWithAbstract} with abstracts, ${profile.coverage.publicationWithFullText} with OA/full-text signals.`} />
                <EvidenceList
                  title="Audit"
                  items={[
                    `Recommended count: ${profile.coverage.recommendedPublicationCount} ${profile.coverage.recommendedCountLabel}`,
                    `Count confidence: ${profile.coverage.countConfidence}`,
                    `Publisher article records: ${profile.coverage.publicationCountTotal}`,
                    `Issue/volume/supplement records removed from count: ${profile.coverage.issueContainerRecords}`,
                    ...profile.coverage.countValidationSources.map((source) => `${source.name}: ${source.status}; count ${source.count ?? "not available"}`),
                    ...profile.coverage.articleTypeBreakdown.map((item) => `${item.label}: ${item.count}`)
                  ]}
                />
              </div>
            </details>
          </>
        ) : (
          <section className="panel">
            <div className="panel-head">
              <h2>Month-by-month publication list</h2>
              <p>Type a journal name and run the profile to list papers from the newest months first.</p>
            </div>
            <p className="empty padded">No journal has been profiled yet.</p>
          </section>
        )}

        {profile && <ReportPanel title="Exportable publication list report" subtitle="Plain text version of the month-by-month publication list." report={profile.report} />}
      </section>
    </section>
  );
}

function MonthlyPublicationList({ calendar }: { calendar: JournalProfileResult["publicationCalendar"] }) {
  const activeMonths = calendar.months.filter((month) => month.count > 0);
  const [openAbstracts, setOpenAbstracts] = useState<Record<string, boolean>>({});
  function toggleAbstract(id: string) {
    setOpenAbstracts((current) => ({ ...current, [id]: !current[id] }));
  }
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Month-by-month publication list</h2>
        <p>Newest publication months first. Titles, dates, article types, issue labels, method signals, and DOI are listed directly.</p>
      </div>
      <div className="month-list">
        {activeMonths.map((month) => (
          <div className="month-block" key={month.month}>
            <h3>
              {month.month}
              <span>{month.count} articles</span>
            </h3>
            <div className="paper-table compact-table">
              {month.papers.map((paper) => (
                <div className="paper-row paper-disclosure" key={paper.id}>
                  <button className="abstract-toggle" type="button" onClick={() => toggleAbstract(paper.id)}>
                    {openAbstracts[paper.id] ? "Hide abstract" : "Show abstract"}
                  </button>
                  <div className="paper-row-main">
                    <strong>{paper.title}</strong>
                    <span>
                      {paper.articleTypeLabel} · {paper.issueLabel || "issue n/a"} · {paper.date || "date n/a"} · methods: {paper.methodSummary}
                      {paper.doi ? ` · DOI ${paper.doi}` : ""}
                    </span>
                  </div>
                  {openAbstracts[paper.id] && (
                    <div className="abstract-box">
                      <h4>Abstract</h4>
                      <p>{paper.hasAbstract && paper.abstract ? paper.abstract : "Abstract not available from the connected metadata sources."}</p>
                      {paper.abstractSource && <small>Source: {paper.abstractSource}</small>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
        {!activeMonths.length && <p className="empty padded">No dated publication months were found for this window.</p>}
      </div>
    </section>
  );
}

function MetricBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="metric-bar">
      <span>{label}</span>
      <i>
        <b style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </i>
      <strong>{value}</strong>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function EvidenceList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3>{title}</h3>
      <ul className="mini-list">
        {items.length ? items.map((item) => <li key={item}>{item}</li>) : <li>No signal available.</li>}
      </ul>
    </div>
  );
}

function EvidencePool({ title, papers, count }: { title: string; papers: ProfilePaper[]; count: number }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        <p>{count} papers in this pool</p>
      </div>
      <div className="journal-list compact-list">
        {papers.slice(0, 5).map((paper) => (
          <div className="paper-mini" key={paper.id}>
            <strong>{paper.title}</strong>
            <span>{paper.year || "n.d."} · {paper.articleTypeLabel || paper.evidencePool} · {paper.metadataSources.join(", ")}</span>
          </div>
        ))}
        {!papers.length && <p className="empty">No papers in this evidence pool.</p>}
      </div>
    </section>
  );
}

function ReportPanel({ title, subtitle, report }: { title: string; subtitle: string; report: string }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <pre className="report">{report}</pre>
    </section>
  );
}

function InfoCard({ title, text, featured = false }: { title: string; text: string; featured?: boolean }) {
  return (
    <article className={featured ? "info-card featured" : "info-card"}>
      <h3>{title}</h3>
      <p>{text}</p>
    </article>
  );
}
