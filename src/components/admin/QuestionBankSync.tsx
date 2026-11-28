import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  RefreshCw, Database, Loader2, CheckCircle, XCircle, Zap,
  AlertTriangle, Upload, ChevronDown, ChevronUp, ImageIcon,
  Search, Trash2, AlertCircle,
} from "lucide-react";
import { Progress } from "@/components/ui/progress";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PastQuestionUpload } from "./PastQuestionUpload";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

interface CacheStats {
  exam_level: string;
  subject: string;
  question_count: number;
}

interface FetchResult {
  subject: string;
  fetched: number;
  newStored: number;
  totalCached: number;
  error?: string;
}

const ALL_SUBJECTS = [
  "Use of English", "Mathematics", "Physics", "Chemistry", "Biology",
  "Agricultural Science", "Economics", "Commerce", "Accounting",
  "Government", "Literature in English", "Christian Religious Knowledge",
  "Islamic Religious Knowledge", "History", "Geography", "Civic Education",
  "Computer Studies", "Igbo Language", "Yoruba Language", "Hausa Language",
  "French", "Arabic", "Fine Arts", "Technical Drawing",
];

const ALOC_MAP: Record<string, string> = {
  "Use of English": "english", "Mathematics": "mathematics", "Physics": "physics",
  "Chemistry": "chemistry", "Biology": "biology", "Economics": "economics",
  "Commerce": "commerce", "Accounting": "accounting", "Government": "government",
  "Literature in English": "englishlit", "Christian Religious Knowledge": "crk",
  "Islamic Religious Knowledge": "irk", "History": "history",
  "Geography": "geography", "Civic Education": "civiledu",
  "Insurance": "insurance", "Current Affairs": "currentaffairs",
};

const LEVELS = ["JAMB / UTME", "WAEC / SSCE", "NECO / SSCE", "NABTEB / SSCE"];
const TARGET_MIN_QUESTIONS = 2000;

// Parse a free-text search like "2026 JAMB Economics" into structured fields
function parseSearchQuery(query: string): { subject: string | null; level: string | null; year: string | null } {
  const q = query.toLowerCase();

  let level: string | null = null;
  if (q.includes("jamb") || q.includes("utme")) level = "JAMB / UTME";
  else if (q.includes("waec")) level = "WAEC / SSCE";
  else if (q.includes("neco")) level = "NECO / SSCE";
  else if (q.includes("nabteb")) level = "NABTEB / SSCE";

  let subject: string | null = null;
  for (const s of ALL_SUBJECTS) {
    if (q.includes(s.toLowerCase())) { subject = s; break; }
  }
  // fuzzy partial match
  if (!subject) {
    for (const s of ALL_SUBJECTS) {
      const words = s.toLowerCase().split(" ");
      if (words.some(w => w.length > 3 && q.includes(w))) { subject = s; break; }
    }
  }

  const yearMatch = query.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : null;

  return { subject, level, year };
}

export const QuestionBankSync = () => {
  const { toast } = useToast();
  const [cacheStats, setCacheStats] = useState<CacheStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [fetchProgress, setFetchProgress] = useState({ current: 0, total: 0, subject: "" });
  const [fetchResults, setFetchResults] = useState<FetchResult[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<string>("JAMB / UTME");
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [showUpload, setShowUpload] = useState(false);

  // Smart search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchParsed, setSearchParsed] = useState<{ subject: string | null; level: string | null; year: string | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<string | null>(null);

  // Delete management
  const [deleteTarget, setDeleteTarget] = useState<{ subject: string; level: string; count: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);

  const fetchCacheStats = useCallback(async () => {
    setLoading(true);
    try {
      const statsPromises = ALL_SUBJECTS.map(async (subject) => {
        const results: CacheStats[] = [];
        for (const level of LEVELS) {
          const { count } = await supabase
            .from("cached_api_questions")
            .select("*", { count: "exact", head: true })
            .eq("exam_level", level)
            .eq("subject", subject);
          if (count && count > 0) results.push({ exam_level: level, subject, question_count: count });
        }
        return results;
      });
      const allResults = await Promise.all(statsPromises);
      const stats = allResults.flat();
      stats.sort((a, b) => a.exam_level.localeCompare(b.exam_level) || a.question_count - b.question_count);
      setCacheStats(stats);
      setTotalQuestions(stats.reduce((sum, s) => sum + s.question_count, 0));
    } catch (error: any) {
      console.error("Error fetching cache stats:", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchCacheStats(); }, [fetchCacheStats]);

  // ── Smart search-fetch ──────────────────────────────────────────────────────
  const handleSearch = async () => {
    const parsed = parseSearchQuery(searchQuery);
    setSearchParsed(parsed);

    if (!parsed.subject && !parsed.level) {
      toast({ title: "Couldn't understand search", description: "Try something like '2023 JAMB Economics'", variant: "destructive" });
      return;
    }

    setSearching(true);
    setSearchResult(null);

    const level = parsed.level || "JAMB / UTME";
    const subject = parsed.subject || "Use of English";
    const year = parsed.year;

    try {
      if (year) {
        // Fetch specific year from ALOC directly
        const alocParam = ALOC_MAP[subject];
        if (!alocParam) throw new Error(`No ALOC mapping for subject: ${subject}`);

        const alocType = level.includes("JAMB") ? "utme" : "wassce";
        const url = `https://questions.aloc.com.ng/api/v2/q/40?subject=${alocParam}&year=${year}&type=${alocType}`;
        const res = await fetch(url, { headers: { AccessToken: "QB-9f3779b22dd39bfd7e53", Accept: "application/json" } });
        if (!res.ok) throw new Error("Failed to fetch from ALOC");

        const json = await res.json();
        const questions = json?.data || [];
        if (!questions.length) throw new Error(`No questions found for ${subject} ${year}`);

        const rows = questions
          .filter((q: any) => q?.question && q?.option?.a)
          .map((q: any) => ({
            exam_level: level,
            subject,
            question_text: q.question.trim(),
            option_a: q.option.a?.trim() || "",
            option_b: q.option.b?.trim() || "",
            option_c: q.option.c?.trim() || "",
            option_d: q.option.d?.trim() || "",
            correct_answer_index: typeof q.answer === "number" ? q.answer : 0,
            year: String(year),
            explanation: q.solution?.trim() || null,
          }));

        const { error } = await supabase
          .from("cached_api_questions")
          .upsert(rows, { onConflict: "exam_level,subject,question_text", ignoreDuplicates: true });

        if (error) throw error;
        setSearchResult(`✅ Fetched and saved ${rows.length} questions for ${subject} ${year} (${level})`);
        toast({ title: "Questions fetched!", description: `${rows.length} questions for ${subject} ${year} saved to database.` });
      } else {
        // No year — fetch all years via edge function
        const { data, error } = await supabase.functions.invoke("sync-questions", {
          body: { subject, level, targetMin: 2000 },
        });
        if (error) throw error;
        setSearchResult(`✅ Fetched ${data?.fetched || 0} questions for ${subject} (${level}), ${data?.newStored || 0} new saved`);
        toast({ title: "Questions fetched!", description: `${data?.newStored || 0} new questions added for ${subject}` });
      }
      await fetchCacheStats();
    } catch (err: any) {
      setSearchResult(`❌ ${err.message}`);
      toast({ title: "Fetch failed", description: err.message, variant: "destructive" });
    } finally {
      setSearching(false);
    }
  };

  // ── Delete functions ────────────────────────────────────────────────────────
  const deleteSubjectQuestions = async (subject: string, level: string) => {
    setDeleting(true);
    try {
      const { error } = await supabase
        .from("cached_api_questions")
        .delete()
        .eq("exam_level", level)
        .eq("subject", subject);
      if (error) throw error;
      toast({ title: "Deleted", description: `All ${subject} (${level}) questions removed from database.` });
      await fetchCacheStats();
    } catch (err: any) {
      toast({ title: "Delete failed", description: err.message, variant: "destructive" });
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const deleteAllQuestions = async () => {
    setDeleting(true);
    try {
      // Delete in level chunks to avoid timeouts
      for (const level of LEVELS) {
        await supabase.from("cached_api_questions").delete().eq("exam_level", level);
      }
      toast({ title: "Database cleared", description: "All cached questions deleted." });
      await fetchCacheStats();
    } catch (err: any) {
      toast({ title: "Delete failed", description: err.message, variant: "destructive" });
    } finally {
      setDeleting(false);
      setDeleteAllConfirm(false);
    }
  };

  // ── Existing fetch functions ─────────────────────────────────────────────────
  const fetchSubject = async (subject: string, level: string): Promise<FetchResult> => {
    try {
      const { data, error } = await supabase.functions.invoke("sync-questions", {
        body: { subject, level, targetMin: TARGET_MIN_QUESTIONS },
      });
      if (error) throw error;
      return { subject: data?.subject || subject, fetched: data?.fetched || 0, newStored: data?.newStored || 0, totalCached: data?.totalCached || 0 };
    } catch (err: any) {
      return { subject, fetched: 0, newStored: 0, totalCached: 0, error: err.message };
    }
  };

  const fetchPrioritySubjects = async () => {
    const level = selectedLevel === "all" ? "JAMB / UTME" : selectedLevel;
    const lowSubjects = ALL_SUBJECTS
      .map(s => ({ subject: s, count: cacheStats.find(c => c.exam_level === level && c.subject === s)?.question_count || 0 }))
      .filter(i => i.count < TARGET_MIN_QUESTIONS).sort((a, b) => a.count - b.count).map(i => i.subject);
    if (!lowSubjects.length) { toast({ title: "All Good", description: "All subjects have enough questions." }); return; }
    setFetching(true); setFetchResults([]); setFetchProgress({ current: 0, total: lowSubjects.length, subject: "" });
    const results: FetchResult[] = [];
    for (let i = 0; i < lowSubjects.length; i++) {
      setFetchProgress({ current: i + 1, total: lowSubjects.length, subject: lowSubjects[i] });
      const r = await fetchSubject(lowSubjects[i], level); results.push(r); setFetchResults([...results]);
    }
    toast({ title: "Done", description: `${results.reduce((s, r) => s + r.newStored, 0)} new questions added.` });
    await fetchCacheStats(); setFetching(false);
  };

  const fetchAllSubjects = async () => {
    const level = selectedLevel === "all" ? "JAMB / UTME" : selectedLevel;
    const sorted = [...ALL_SUBJECTS].sort((a, b) =>
      (cacheStats.find(s => s.exam_level === level && s.subject === a)?.question_count || 0) -
      (cacheStats.find(s => s.exam_level === level && s.subject === b)?.question_count || 0));
    setFetching(true); setFetchResults([]); setFetchProgress({ current: 0, total: sorted.length, subject: "" });
    const results: FetchResult[] = [];
    for (let i = 0; i < sorted.length; i++) {
      setFetchProgress({ current: i + 1, total: sorted.length, subject: sorted[i] });
      const r = await fetchSubject(sorted[i], level); results.push(r); setFetchResults([...results]);
    }
    toast({ title: "Bulk Fetch Complete!", description: `${results.reduce((s, r) => s + r.newStored, 0)} new questions added.` });
    await fetchCacheStats(); setFetching(false);
  };

  const syncSingleSubject = async (subject: string) => {
    const level = selectedLevel === "all" ? "JAMB / UTME" : selectedLevel;
    setFetching(true); setFetchProgress({ current: 1, total: 1, subject });
    const result = await fetchSubject(subject, level);
    setFetchResults([result]);
    toast({
      title: result.error ? "Fetch Failed" : "Fetch Complete",
      description: result.error || `${subject}: +${result.newStored} new (total: ${result.totalCached})`,
      variant: result.error ? "destructive" : "default",
    });
    await fetchCacheStats(); setFetching(false);
  };

  const backfillImages = async () => {
    setBackfilling(true);
    const subjects = [
      { name: "Physics", aloc: "physics" }, { name: "Chemistry", aloc: "chemistry" },
      { name: "Biology", aloc: "biology" }, { name: "Mathematics", aloc: "mathematics" },
      { name: "Economics", aloc: "economics" }, { name: "Government", aloc: "government" },
      { name: "Use of English", aloc: "english" },
    ];
    let totalUpdated = 0;
    for (let si = 0; si < subjects.length; si++) {
      const { name: subject, aloc: alocParam } = subjects[si];
      setFetchProgress({ current: si + 1, total: subjects.length, subject: `Backfilling: ${subject}` });
      for (let year = 2024; year >= 2001; year--) {
        try {
          const url = `https://questions.aloc.com.ng/api/v2/q/40?subject=${alocParam}&year=${year}&type=utme`;
          const res = await fetch(url, { headers: { Accept: "application/json" } });
          if (!res.ok) continue;
          const json = await res.json();
          const updates = (json?.data || []).filter((q: any) => q?.image && q?.question?.trim())
            .map((q: any) => ({ question_text: q.question.trim(), image_url: q.image, subject, exam_level: "JAMB / UTME" }));
          if (updates.length > 0) {
            const { data, error } = await supabase.functions.invoke("backfill-images", { body: { updates } });
            if (!error && data?.updated) totalUpdated += data.updated;
          }
        } catch {}
        await new Promise(r => setTimeout(r, 100));
      }
    }
    toast({ title: "Image Backfill Complete", description: `Updated ${totalUpdated} images.` });
    setBackfilling(false); setFetchProgress({ current: 0, total: 0, subject: "" });
  };

  const filteredStats = selectedLevel === "all" ? cacheStats : cacheStats.filter(s => s.exam_level === selectedLevel);
  const getStatusColor = (count: number) => count >= TARGET_MIN_QUESTIONS ? "bg-green-500" : count >= 500 ? "bg-yellow-500" : "bg-red-500";
  const lowCountSubjects = ALL_SUBJECTS
    .map(s => ({ subject: s, count: cacheStats.find(c => c.exam_level === (selectedLevel === "all" ? "JAMB / UTME" : selectedLevel) && c.subject === s)?.question_count || 0 }))
    .filter(i => i.count < TARGET_MIN_QUESTIONS).sort((a, b) => a.count - b.count).map(i => i.subject);

  return (
    <div className="space-y-6">

      {/* ── Smart Search Fetch ─────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Search className="h-5 w-5 text-primary" />
            <div>
              <CardTitle className="text-base">Smart Question Fetch</CardTitle>
              <CardDescription>Type what you want — like "2023 JAMB Economics" or "WAEC Physics" — and it fetches automatically</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Input
              placeholder='e.g. "2024 JAMB Mathematics" or "WAEC Biology 2022"'
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setSearchParsed(null); setSearchResult(null); }}
              onKeyDown={e => e.key === "Enter" && !searching && handleSearch()}
              className="flex-1"
            />
            <Button onClick={handleSearch} disabled={searching || !searchQuery.trim()} className="gap-2">
              {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Fetch
            </Button>
          </div>

          {searchParsed && (
            <div className="flex flex-wrap gap-2 text-sm">
              <span className="text-muted-foreground">Detected:</span>
              {searchParsed.level && <Badge variant="secondary">{searchParsed.level}</Badge>}
              {searchParsed.subject && <Badge variant="secondary">{searchParsed.subject}</Badge>}
              {searchParsed.year && <Badge variant="secondary">{searchParsed.year}</Badge>}
              {!searchParsed.level && !searchParsed.subject && (
                <span className="text-destructive flex items-center gap-1"><AlertCircle className="h-3 w-3" /> Could not detect subject or exam level</span>
              )}
            </div>
          )}

          {searchResult && (
            <p className={`text-sm font-medium ${searchResult.startsWith("✅") ? "text-green-600" : "text-destructive"}`}>
              {searchResult}
            </p>
          )}

          <p className="text-xs text-muted-foreground">
            Examples: "2026 JAMB Economics past questions" • "WAEC Chemistry 2019" • "NECO Biology"
          </p>
        </CardContent>
      </Card>

      {/* ── Upload Past Questions ──────────────────────────────────────── */}
      <Collapsible open={showUpload} onOpenChange={setShowUpload}>
        <Card>
          <CollapsibleTrigger asChild>
            <CardHeader className="cursor-pointer hover:bg-muted/50 transition-colors">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Upload className="h-5 w-5 text-primary" />
                  <div>
                    <CardTitle className="text-base">Upload Past Questions (PDF / Image / Text)</CardTitle>
                    <CardDescription className="mt-1">Upload a file or paste text — AI extracts and saves all questions automatically</CardDescription>
                  </div>
                </div>
                {showUpload ? <ChevronUp className="h-5 w-5 text-muted-foreground" /> : <ChevronDown className="h-5 w-5 text-muted-foreground" />}
              </div>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent><PastQuestionUpload /></CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>

      {/* ── Question Bank Stats ────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Database className="h-5 w-5" />
                Question Bank
              </CardTitle>
              <CardDescription>{totalQuestions.toLocaleString()} total questions · Click a subject to fetch more · Click 🗑 to delete</CardDescription>
            </div>
            <div className="flex gap-2 items-center flex-wrap">
              <Select value={selectedLevel} onValueChange={setSelectedLevel}>
                <SelectTrigger className="w-[160px]">
                  <SelectValue placeholder="Filter by level" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Levels</SelectItem>
                  {LEVELS.map(l => <SelectItem key={l} value={l}>{l}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button
                variant="destructive" size="sm"
                onClick={() => setDeleteAllConfirm(true)}
                disabled={deleting || totalQuestions === 0}
                className="gap-1"
              >
                <Trash2 className="h-4 w-4" /> Clear All
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {lowCountSubjects.length > 0 && !fetching && (
            <div className="flex items-center gap-2 mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
              <AlertTriangle className="h-4 w-4 flex-shrink-0" />
              <span>{lowCountSubjects.length} subjects have fewer than {TARGET_MIN_QUESTIONS.toLocaleString()} questions</span>
            </div>
          )}

          <div className="flex flex-wrap gap-3 mb-6">
            {lowCountSubjects.length > 0 && (
              <Button onClick={fetchPrioritySubjects} disabled={fetching} variant="destructive" className="gap-2">
                {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <AlertTriangle className="h-4 w-4" />}
                Fetch Priority ({lowCountSubjects.length})
              </Button>
            )}
            <Button onClick={fetchAllSubjects} disabled={fetching || backfilling} className="gap-2 bg-green-600 hover:bg-green-700">
              {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              Bulk Fetch All
            </Button>
            <Button onClick={backfillImages} disabled={fetching || backfilling} variant="outline" className="gap-2">
              {backfilling ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImageIcon className="h-4 w-4" />}
              {backfilling ? "Backfilling…" : "Backfill Images"}
            </Button>
            <Button onClick={fetchCacheStats} disabled={loading || fetching} variant="outline" className="gap-2">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>

          {(fetching || backfilling) && fetchProgress.total > 0 && (
            <div className="mb-6 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span>Processing: <strong>{fetchProgress.subject}</strong></span>
                <span>{fetchProgress.current}/{fetchProgress.total}</span>
              </div>
              <Progress value={(fetchProgress.current / fetchProgress.total) * 100} />
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : filteredStats.length === 0 && !fetching ? (
            <p className="text-center text-muted-foreground py-8">
              No questions yet. Use the search above or click "Bulk Fetch All".
            </p>
          ) : (
            <div className="space-y-4">
              {LEVELS.filter(l => selectedLevel === "all" || l === selectedLevel).map(level => {
                const levelStats = filteredStats.filter(s => s.exam_level === level);
                if (selectedLevel !== "all" && selectedLevel !== level) return null;
                const levelTotal = levelStats.reduce((sum, s) => sum + s.question_count, 0);
                const allSubjectsForLevel = ALL_SUBJECTS.map(subj => ({
                  exam_level: level, subject: subj,
                  question_count: levelStats.find(s => s.subject === subj)?.question_count || 0,
                }));

                return (
                  <div key={level} className="border rounded-lg p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="font-semibold text-sm">{level}</h3>
                      <Badge variant="secondary">{levelTotal.toLocaleString()} questions</Badge>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                      {allSubjectsForLevel.map(stat => (
                        <div
                          key={`${stat.exam_level}-${stat.subject}`}
                          className="flex items-center gap-2 text-sm p-2 rounded bg-muted/50 hover:bg-muted transition-colors group"
                        >
                          <div
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${getStatusColor(stat.question_count)}`}
                          />
                          <span
                            className="truncate flex-1 cursor-pointer"
                            onClick={() => !fetching && syncSingleSubject(stat.subject)}
                            title={`Click to fetch more ${stat.subject}`}
                          >
                            {stat.subject}
                          </span>
                          <span className={`font-mono text-xs font-semibold ${stat.question_count < TARGET_MIN_QUESTIONS ? "text-destructive" : ""}`}>
                            {stat.question_count}
                          </span>
                          {stat.question_count > 0 && (
                            <button
                              onClick={() => setDeleteTarget({ subject: stat.subject, level, count: stat.question_count })}
                              disabled={deleting}
                              className="opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive/80 ml-1"
                              title={`Delete all ${stat.subject} (${level}) questions`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Fetch Results ──────────────────────────────────────────────── */}
      {fetchResults.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Fetch Results</CardTitle></CardHeader>
          <CardContent>
            <div className="max-h-64 overflow-y-auto space-y-1">
              {fetchResults.map((result, i) => (
                <div key={i} className="flex items-center gap-2 text-sm py-1 border-b last:border-0">
                  {result.error
                    ? <XCircle className="h-4 w-4 text-destructive flex-shrink-0" />
                    : <CheckCircle className="h-4 w-4 text-green-500 flex-shrink-0" />}
                  <span className="truncate flex-1">{result.subject}</span>
                  {result.error
                    ? <span className="text-xs text-destructive truncate max-w-[200px]">{result.error}</span>
                    : <span className="text-xs text-muted-foreground">+{result.newStored} new (total: {result.totalCached})</span>}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Delete single subject confirm ──────────────────────────────── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete questions?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete <strong>{deleteTarget?.count.toLocaleString()}</strong> questions for{" "}
              <strong>{deleteTarget?.subject}</strong> ({deleteTarget?.level}) from the database.
              This frees up space but students will not see these questions until re-fetched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => deleteTarget && deleteSubjectQuestions(deleteTarget.subject, deleteTarget.level)}
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Delete {deleteTarget?.count.toLocaleString()} questions
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Delete ALL confirm ─────────────────────────────────────────── */}
      <AlertDialog open={deleteAllConfirm} onOpenChange={setDeleteAllConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear entire question bank?</AlertDialogTitle>
            <AlertDialogDescription>
              This will delete all <strong>{totalQuestions.toLocaleString()}</strong> cached questions across every subject and exam level.
              Students will not be able to take exams until questions are re-fetched. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={deleteAllQuestions}>
              {deleting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Yes, delete everything
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
};
