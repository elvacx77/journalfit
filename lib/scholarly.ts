export type OpenAlexWork = {
  id: string;
  doi?: string | null;
  display_name?: string | null;
  type?: string | null;
  publication_year?: number;
  publication_date?: string;
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  primary_location?: {
    source?: OpenAlexSource | null;
  } | null;
  locations?: Array<{
    is_oa?: boolean;
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: OpenAlexSource | null;
  }>;
  open_access?: {
    is_oa?: boolean;
    oa_status?: string | null;
    oa_url?: string | null;
  };
  concepts?: Array<{ display_name?: string | null; score?: number }>;
  topics?: Array<{ display_name?: string | null; score?: number }>;
  authorships?: Array<{
    institutions?: Array<{ country_code?: string | null; display_name?: string }>;
    countries?: string[];
  }>;
};

export type OpenAlexSource = {
  id?: string;
  display_name?: string;
  type?: string;
  homepage_url?: string | null;
  host_organization_name?: string;
  is_oa?: boolean;
  is_in_doaj?: boolean;
  works_count?: number;
  oa_works_count?: number;
  cited_by_count?: number;
  summary_stats?: {
    "2yr_mean_citedness"?: number;
    h_index?: number;
    i10_index?: number;
  };
  is_core?: boolean;
  apc_usd?: number | null;
  issn_l?: string | null;
  issn?: string[] | null;
};

type OpenAlexResponse<T> = {
  results?: T[];
  meta?: {
    count?: number;
    page?: number;
    per_page?: number;
    next_cursor?: string;
  };
};

export type JournalCandidate = {
  sourceId: string;
  name: string;
  publisher: string;
  seedCount: number;
  citedBy: number;
  isOpenAccess?: boolean;
  inDoaj?: boolean;
};

export type JournalIndex = {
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
  categories: Array<{
    name: string;
    edition: string;
    rank?: string;
    quartile?: string;
    percentile?: number;
  }>;
  totalCites: number | null;
  fiveYearImpactFactor: number | null;
  immediacyIndex: number | null;
  citedHalfLife: number | string | null;
  source: string;
};

export const METHOD_RULES: Record<string, string[]> = {
  "survey experiment": ["experiment", "experimental", "vignette", "randomized", "treatment", "intervention", "condition"],
  "field experiment": ["field experiment", "audit", "correspondence", "natural experiment"],
  longitudinal: ["longitudinal", "panel", "wave", "cohort", "follow-up"],
  regression: ["regression", "logit", "probit", "model", "estimate", "effect"],
  SEM: ["structural equation", "sem", "latent", "mediation"],
  qualitative: ["interview", "ethnography", "qualitative", "thematic", "case study"],
  "mixed methods": ["mixed methods", "survey and interview", "qualitative and quantitative"],
  computational: ["machine learning", "algorithm", "nlp", "computational", "text analysis", "large language model"],
  "meta-analysis": ["meta-analysis", "systematic review", "effect size"],
  "neuro/physio": ["brain", "neural", "fmri", "eeg", "physiological", "neuroscience"]
};

const STOPWORDS = new Set(
  "the and for with from that this are was were has have had using use across into about after before between among each paper study studies research results findings based test tests examine examines examined through under over their there these those within which while also than then when where what how why can may our its they them adult adults manuscript article evidence journal research analysis data effect effects role roles association associations relationship relationships impact impacts using use new".split(
    " "
  )
);

const OPENALEX_MAILTO = "journalfit@example.com";

export function withMailto(url: string) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}mailto=${OPENALEX_MAILTO}`;
}

export async function fetchOpenAlex<T>(url: string): Promise<OpenAlexResponse<T>> {
  const response = await fetch(withMailto(url), {
    headers: { Accept: "application/json" },
    next: { revalidate: 60 * 60 * 24 }
  });
  if (!response.ok) {
    throw new Error(`OpenAlex request failed (${response.status})`);
  }
  return (await response.json()) as OpenAlexResponse<T>;
}

export async function fetchOpenAlexWorks(url: string): Promise<OpenAlexWork[]> {
  const data = await fetchOpenAlex<OpenAlexWork>(url);
  return data.results || [];
}

export async function resolveJournalSources(journalName: string) {
  const url =
    `https://api.openalex.org/sources?search=${encodeURIComponent(journalName)}` +
    "&filter=type:journal&per-page=8&select=id,display_name,type,homepage_url,host_organization_name,is_oa,is_in_doaj,works_count,oa_works_count,cited_by_count,summary_stats,is_core,apc_usd,issn_l,issn";
  const data = await fetchOpenAlex<OpenAlexSource>(url);
  return (data.results || []).filter((source) => source.id && source.display_name);
}

export async function fetchClarivateJournalIndex(source: OpenAlexSource, preferredYear?: number): Promise<JournalIndex> {
  const key = process.env.CLARIVATE_API_KEY;
  const baseUrl = process.env.CLARIVATE_JOURNALS_API_BASE || "https://api.clarivate.com/apis/wos-journals/v1";
  const currentYear = new Date().getFullYear();
  const firstYear = Number(process.env.CLARIVATE_JCR_YEAR) || preferredYear || currentYear - 1;
  if (!key) {
    return officialJournalIndex({
      status: "not_configured",
      message: "Set CLARIVATE_API_KEY to retrieve SSCI/JCR metrics from the Web of Science Journals API.",
      jcrYear: firstYear
    });
  }

  const query = source.issn_l || source.issn?.[0] || source.display_name || "";
  if (!query) {
    return officialJournalIndex({
      status: "not_found",
      message: "No ISSN or journal title was available for Clarivate lookup.",
      jcrYear: firstYear
    });
  }

  const years = [...new Set([firstYear, firstYear - 1, firstYear - 2].filter((year) => year >= 1997))];
  for (const year of years) {
    try {
      const search = await clarivateGet<ClarivateJournalList>(baseUrl, `/journals?q=${encodeURIComponent(query)}&jcrYear=${year}&limit=5`, key);
      const hit = pickClarivateHit(search.hits || [], source);
      if (!hit?.id) continue;
      const report = await clarivateGet<ClarivateJournalReport>(baseUrl, `/journals/${encodeURIComponent(hit.id)}/reports/year/${year}`, key);
      return parseClarivateReport(hit, report, year);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Clarivate lookup error";
      if (message.includes("404")) continue;
      return officialJournalIndex({
        status: "error",
        message,
        jcrYear: year
      });
    }
  }

  return officialJournalIndex({
    status: "not_found",
    message: "Clarivate lookup returned no matching JCR journal for the available ISSN/title and tested years.",
    jcrYear: firstYear
  });
}

export function officialJournalIndex(overrides: Partial<JournalIndex> = {}): JournalIndex {
  return {
    provider: "Clarivate Web of Science Journals API",
    status: "not_configured",
    message: "Clarivate JCR/Web of Science data is not configured.",
    jcrYear: null,
    journalId: null,
    journalName: null,
    issn: null,
    eIssn: null,
    ssciQuartile: "Not configured",
    impactFactor: "Not configured",
    jci: "Not configured",
    jciQuartile: "Not configured",
    categories: [],
    totalCites: null,
    fiveYearImpactFactor: null,
    immediacyIndex: null,
    citedHalfLife: null,
    source: "Clarivate JCR/Web of Science",
    ...overrides
  };
}

type ClarivateJournalList = {
  hits?: ClarivateJournalHit[];
};

type ClarivateJournalHit = {
  id?: string;
  name?: string;
  issn?: string;
  eIssn?: string;
};

type ClarivateJournalReport = {
  year?: number;
  journal?: {
    id?: string;
    name?: string;
  };
  metrics?: {
    impactMetrics?: {
      totalCites?: number;
      jif?: string;
      jif5Years?: number;
      immediacyIndex?: number;
    };
    sourceMetrics?: {
      jifPercentile?: number;
      halfLife?: {
        cited?: number | string;
      };
    };
  };
  ranks?: {
    jif?: Array<{ category?: string; edition?: string; rank?: string; quartile?: string; jifPercentile?: number }>;
    jci?: Array<{ category?: string; edition?: string; rank?: string; quartile?: string; jciPercentile?: number }>;
  };
  jci?: number;
  jif5Years?: number;
  immediacyIndex?: number;
};

async function clarivateGet<T>(baseUrl: string, path: string, key: string): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      Accept: "application/json",
      "X-ApiKey": key
    },
    next: { revalidate: 60 * 60 * 24 * 14 },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw new Error(`Clarivate request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

function pickClarivateHit(hits: ClarivateJournalHit[], source: OpenAlexSource) {
  const issns = new Set([source.issn_l, ...(source.issn || [])].filter(Boolean).map((item) => normalizeIssn(String(item))));
  const title = source.display_name?.toLowerCase();
  return (
    hits.find((hit) => issns.has(normalizeIssn(hit.issn || "")) || issns.has(normalizeIssn(hit.eIssn || ""))) ||
    hits.find((hit) => hit.name?.toLowerCase() === title) ||
    hits[0]
  );
}

function parseClarivateReport(hit: ClarivateJournalHit, report: ClarivateJournalReport, year: number): JournalIndex {
  const jifRanks = report.ranks?.jif || [];
  const jciRanks = report.ranks?.jci || [];
  const ssciRank = jifRanks.find((rank) => rank.edition === "SSCI") || jifRanks[0];
  const ssciJciRank = jciRanks.find((rank) => rank.edition === "SSCI") || jciRanks[0];
  return officialJournalIndex({
    status: "found",
    message: "Retrieved from Clarivate Web of Science Journals API.",
    jcrYear: report.year || year,
    journalId: hit.id || report.journal?.id || null,
    journalName: report.journal?.name || hit.name || null,
    issn: hit.issn || null,
    eIssn: hit.eIssn || null,
    ssciQuartile: ssciRank?.quartile ? `${ssciRank.quartile}${ssciRank.edition ? ` (${ssciRank.edition})` : ""}` : "Not available",
    impactFactor: report.metrics?.impactMetrics?.jif || "Not available",
    jci: typeof report.jci === "number" ? String(report.jci) : "Not available",
    jciQuartile: ssciJciRank?.quartile ? `${ssciJciRank.quartile}${ssciJciRank.edition ? ` (${ssciJciRank.edition})` : ""}` : "Not available",
    categories: jifRanks.map((rank) => ({
      name: rank.category || "Unknown category",
      edition: rank.edition || "Unknown edition",
      rank: rank.rank,
      quartile: rank.quartile,
      percentile: rank.jifPercentile
    })),
    totalCites: report.metrics?.impactMetrics?.totalCites ?? null,
    fiveYearImpactFactor: report.metrics?.impactMetrics?.jif5Years ?? report.jif5Years ?? null,
    immediacyIndex: report.metrics?.impactMetrics?.immediacyIndex ?? report.immediacyIndex ?? null,
    citedHalfLife: report.metrics?.sourceMetrics?.halfLife?.cited ?? null
  });
}

function normalizeIssn(value: string) {
  return value.replace(/[^0-9xX]/g, "").toUpperCase();
}

export async function fetchJournalWorksByYearWindow(sourceId: string, startYear: number, endYear: number) {
  const sourceKey = sourceId.replace("https://openalex.org/", "");
  const works: OpenAlexWork[] = [];
  const perPage = 200;
  const years = Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index);
  for (const year of years) {
    let cursor: string | undefined = "*";
    const seenCursors = new Set<string>();
    while (cursor && !seenCursors.has(cursor)) {
      seenCursors.add(cursor);
      const encodedCursor = encodeURIComponent(cursor);
      const url: string =
        `https://api.openalex.org/works?filter=primary_location.source.id:${sourceKey},from_publication_date:${year}-01-01,to_publication_date:${year}-12-31` +
        `&per-page=${perPage}&cursor=${encodedCursor}&sort=publication_date:desc&select=id,doi,display_name,type,publication_year,publication_date,cited_by_count,abstract_inverted_index,primary_location,locations,open_access,concepts,topics,authorships`;
      const data = await fetchOpenAlex<OpenAlexWork>(url);
      const pageWorks = data.results || [];
      works.push(...pageWorks);
      cursor = data.meta?.next_cursor;
      if (pageWorks.length < perPage) break;
    }
  }
  return works.sort((a, b) => (b.publication_year || 0) - (a.publication_year || 0) || (b.cited_by_count || 0) - (a.cited_by_count || 0));
}

export function collectCandidateJournals(works: OpenAlexWork[]): JournalCandidate[] {
  const map = new Map<string, JournalCandidate>();
  for (const work of works) {
    const source = work.primary_location?.source;
    if (!source?.id || !source.display_name) continue;
    if (source.type && source.type !== "journal") continue;
    const existing = map.get(source.id);
    if (existing) {
      existing.seedCount += 1;
      existing.citedBy += work.cited_by_count || 0;
    } else {
      map.set(source.id, {
        sourceId: source.id,
        name: source.display_name,
        publisher: source.host_organization_name || "Unknown publisher",
        seedCount: 1,
        citedBy: work.cited_by_count || 0,
        isOpenAccess: source.is_oa,
        inDoaj: source.is_in_doaj
      });
    }
  }
  return [...map.values()].sort((a, b) => b.seedCount - a.seedCount || b.citedBy - a.citedBy);
}

export function tokenize(text: unknown) {
  return String(text || "")
    .toLowerCase()
    .replace(/<[^>]*>/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length > 2 && !STOPWORDS.has(term));
}

export function overlapScore(sourceTerms: string[], targetTerms: string[]) {
  const source = new Set(sourceTerms);
  const target = new Set(targetTerms);
  if (!source.size || !target.size) return 35;
  let hits = 0;
  source.forEach((term) => {
    if (target.has(term)) hits += 1;
  });
  return Math.max(20, Math.min(100, Math.round((hits / Math.min(source.size, 24)) * 100)));
}

export function classifyMethodPatternFromText(text: string) {
  const normalized = text.toLowerCase();
  const pattern: Record<string, number> = {};
  for (const [method, terms] of Object.entries(METHOD_RULES)) {
    pattern[method] = terms.reduce((sum, term) => sum + countOccurrences(normalized, term), 0);
  }
  return pattern;
}

export function classifyMethodPattern(works: Array<Pick<OpenAlexWork, "display_name" | "abstract_inverted_index">>) {
  return classifyMethodPatternFromText(
    works.map((work) => `${work.display_name || ""} ${abstractFromInvertedIndex(work.abstract_inverted_index)}`).join(" ")
  );
}

export function inferMethods(text: string) {
  const pattern = classifyMethodPatternFromText(text);
  return Object.entries(pattern)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([method]) => method);
}

export function calculateMethodFit(methods: string[], pattern: Record<string, number>) {
  if (!methods.length) return 55;
  const max = Math.max(...Object.values(pattern), 1);
  const values = methods.map((method) => Math.min(100, Math.round(((pattern[method] || 0) / max) * 100)));
  return Math.max(25, Math.round(values.reduce((sum, value) => sum + value, 0) / values.length));
}

export function affiliationGeography(works: OpenAlexWork[]) {
  const counts: Record<string, number> = {};
  for (const work of works) {
    const countries = new Set<string>();
    for (const authorship of work.authorships || []) {
      for (const country of authorship.countries || []) countries.add(country);
      for (const institution of authorship.institutions || []) {
        if (institution.country_code) countries.add(institution.country_code);
      }
    }
    countries.forEach((country) => {
      counts[country] = (counts[country] || 0) + 1;
    });
  }
  const total = Math.max(Object.values(counts).reduce((sum, value) => sum + value, 0), 1);
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([country, count]) => ({ country, count, share: Math.round((count / total) * 100) }));
}

export function abstractFromInvertedIndex(index?: Record<string, number[]> | null) {
  if (!index) return "";
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) words.push([position, word]);
  }
  return words
    .sort((a, b) => a[0] - b[0])
    .map(([, word]) => word)
    .join(" ");
}

export function countOccurrences(text: string, term: string) {
  return (text.match(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length;
}

export function frequencyTable(items: string[], limit = 12) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const cleaned = item.trim();
    if (!cleaned) continue;
    counts.set(cleaned, (counts.get(cleaned) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }));
}
