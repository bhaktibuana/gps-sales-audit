import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { VideoBatchPanel } from "./VideoBatchPanel";
import { MapViewer } from "./MapViewer";
import { ReviewQueue } from "./ReviewQueue";
import { UserManagement } from "./UserManagement";
import { AuditReport } from "./AuditReport";
import {
  downloadJson,
  runGpsAudit,
  uploadImport,
  createAuditRun,
  updateAuditRun,
  saveAuditArtifact,
  deleteAuditArtifact,
  listAuditRuns,
  getAuditRun,
  getAuditArtifact,
  appendAuditEvent,
  login as loginApi,
  getCurrentUser,
  logout as logoutApi,
  setAuthToken,
  syncAuditReviewCases,
  listReviewCases,
  type AuthUser,
  type CustomerMasterData,
  type GpsAuditResult,
  type GpsAuditStop,
  type GpsTrackData,
  type ImportResult,
  type AuditRunRecord,
  getVideoBatchReuseReadiness,
  createVideoBatchReuse,
} from "./lib/api";

type Section = "overview" | "imports" | "audit" | "reviewQueue" | "investigation" | "history" | "map" | "report" | "settings";
type WorkflowStepId = "sources" | "gps" | "videos" | "review" | "final";
type ImportKey = "gps" | "customers";

type AppRoute = { section: Section; auditId: string | null };

function resolveRoute(pathname: string): AppRoute {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/dashboard") return { section: "overview", auditId: null };
  if (path === "/audits" || path === "/history") return { section: "history", auditId: null };
  if (path === "/audits/new" || path === "/new-audit") return { section: "imports", auditId: null };
  if (path === "/settings") return { section: "settings", auditId: null };
  const auditMatch = path.match(/^\/audits\/([^/]+)(?:\/(results|investigation|map|report|review))?$/);
  if (auditMatch) {
    const auditId = decodeURIComponent(auditMatch[1]);
    const page = auditMatch[2] ?? "results";
    const section: Section = page === "investigation" || page === "review" ? "investigation" : page === "map" ? "map" : page === "report" ? "report" : "audit";
    return { section, auditId };
  }
  if (path === "/audit" || path === "/audit-results") return { section: "audit", auditId: null };
  if (path === "/investigation") return { section: "investigation", auditId: null };
  if (path === "/map") return { section: "map", auditId: null };
  if (path === "/report") return { section: "report", auditId: null };
  return { section: "overview", auditId: null };
}

function routePath(section: Section, auditId: string | null): string {
  const id = auditId ? `/audits/${encodeURIComponent(auditId)}` : "";
  if (section === "overview") return "/dashboard";
  if (section === "history") return "/audits";
  if (section === "imports") return "/audits/new";
  if (section === "settings") return "/settings";
  const suffix = section === "investigation" || section === "reviewQueue" ? "/investigation" : section === "map" ? "/map" : section === "report" ? "/report" : "/results";
  return id ? `${id}${suffix}` : section === "investigation" ? "/investigation" : section === "map" ? "/map" : section === "report" ? "/report" : "/audit-results";
}

interface ImportedState {
  gps?: ImportResult<GpsTrackData>;
  customers?: ImportResult<CustomerMasterData>;
}

const navItems: Array<{ id: Section; label: string; icon: string }> = [
  { id: "overview", label: "Overview", icon: "▦" },
  { id: "history", label: "Audit History", icon: "▤" },
  { id: "imports", label: "New Audit", icon: "＋" },
  { id: "audit", label: "Audit Results", icon: "◷" },
  { id: "investigation", label: "Investigasi Temuan", icon: "◎" },
  
  { id: "report", label: "Final Audit Report", icon: "▧" },
];

function App() {
  const activeAuditIdRef = useRef<string | null>(null);
  const initialRoute = resolveRoute(window.location.pathname);
  const [section, setSection] = useState<Section>(initialRoute.section);
  const [routeAuditId, setRouteAuditId] = useState<string | null>(initialRoute.auditId);
  const navigateSection = (next: Section, auditId: string | null = activeAuditIdRef.current, replace = false) => {
    setSection(next);
    setRouteAuditId(auditId);
    const path = routePath(next, auditId);
    if (window.location.pathname !== path) {
      if (replace) window.history.replaceState({}, "", path);
      else window.history.pushState({}, "", path);
    }
  };
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [auditMapModalOpen, setAuditMapModalOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  const [workflowStep, setWorkflowStep] = useState<WorkflowStepId>("sources");
  const [videoProcessingReady, setVideoProcessingReady] = useState(false);
  const [aiReviewReady, setAiReviewReady] = useState(false);
  const [imports, setImports] = useState<ImportedState>({});
  const [loading, setLoading] = useState<ImportKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [gpsAudit, setGpsAudit] = useState<GpsAuditResult | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [latestVideoBatchId, setLatestVideoBatchId] = useState<string | null>(null);
  const [reusedVideoBatch, setReusedVideoBatch] = useState(false);
  const [reusedAiReviewAvailable, setReusedAiReviewAvailable] = useState(false);
  const [reusedSourceAuditId, setReusedSourceAuditId] = useState<string | null>(null);
  const [reuseLoadingAuditId, setReuseLoadingAuditId] = useState<string | null>(null);
  const [reuseModalOpen, setReuseModalOpen] = useState(false);
  const [reuseSearch, setReuseSearch] = useState("");
  const [reusePage, setReusePage] = useState(1);
  const [reuseCandidates, setReuseCandidates] = useState<Array<AuditRunRecord & { reuseProcessingReady?: boolean; reuseAiReviewReady?: boolean }>>([]);
  const [reuseTotal, setReuseTotal] = useState(0);
  const [reuseModalLoading, setReuseModalLoading] = useState(false);
  const [reuseModalError, setReuseModalError] = useState<string | null>(null);
  const [, setVideoProcessing] = useState<Record<string, any> | null>(null);
  const [, setVideoValidation] = useState<Record<string, any> | null>(null);
  const [finalAudit, setFinalAudit] = useState<Record<string, any> | null>(null);
  const [finalAuditLoading, setFinalAuditLoading] = useState(false);
  const [relinkSelections, setRelinkSelections] = useState<Record<string, string>>({});
  const [relinkModalVideo, setRelinkModalVideo] = useState<Record<string, any> | null>(null);
  const [relinkSearch, setRelinkSearch] = useState("");  const [relinkBusyVideoId, setRelinkBusyVideoId] = useState<string | null>(null);
  const [focusVideoId, setFocusVideoId] = useState<string | null>(null);
  const [focusCoordinate, setFocusCoordinate] = useState<{ latitude: number; longitude: number } | null>(null);
  const [focusGpsGap, setFocusGpsGap] = useState<{ fromCoordinate: { latitude: number; longitude: number }; toCoordinate: { latitude: number; longitude: number }; startTime?: string; endTime?: string; gapSeconds?: number } | null>(null);
  const [gpsLenId, setGpsLenId] = useState("");
  const [salesName, setSalesName] = useState("");
  const [lenName, setLenName] = useState("");
  const [vehicleName, setVehicleName] = useState("");
  const [driverName, setDriverName] = useState("");
  const [, setActiveAuditId] = useState<string | null>(null);
  const [auditHistory, setAuditHistory] = useState<AuditRunRecord[]>([]);
  const [, setEvidenceStatusByAudit] = useState<Record<string, string>>({});
  const [historyProgress, setHistoryProgress] = useState<Record<string, boolean>>({});
  const [activeInvestigationPending, setActiveInvestigationPending] = useState<number | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(25);
  const [historySearch, setHistorySearch] = useState("");
  const [historyWorkflowStatus, setHistoryWorkflowStatus] = useState("");
  const [historyDecision, setHistoryDecision] = useState("");
  const [historyLen, setHistoryLen] = useState("");
  const [historySales, setHistorySales] = useState("");
  const [historyDateFrom, setHistoryDateFrom] = useState("");
  const [historyDateTo, setHistoryDateTo] = useState("");
  const [historyDatePreset, setHistoryDatePreset] = useState("CUSTOM");
  const [historySortBy, setHistorySortBy] = useState("date");
  const [historySortOrder, setHistorySortOrder] = useState<"asc" | "desc">("desc");
  const [historyFacets, setHistoryFacets] = useState<{ lens: string[]; sales: string[] }>({ lens: [], sales: [] });
  const [openingAuditId, setOpeningAuditId] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const auditCreatePromiseRef = useRef<Promise<string> | null>(null);
  const historyRequestIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const linked = auditHistory.filter((item) => item.videoBatchId);
    Promise.all(linked.map(async (item) => {
      try {
        const response = await fetch(`/api/videos/batches/${encodeURIComponent(item.videoBatchId!)}`);
        if (!response.ok) return [item.auditId, "UNKNOWN"] as const;
        const batch = await response.json() as { evidenceStatus?: string };
        return [item.auditId, batch.evidenceStatus ?? "AVAILABLE"] as const;
      } catch { return [item.auditId, "UNKNOWN"] as const; }
    })).then((entries) => { if (!cancelled) setEvidenceStatusByAudit(Object.fromEntries(entries)); });
    return () => { cancelled = true; };
  }, [auditHistory]);

  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>(".main-scroll");
    scroller?.scrollTo({ top: 0, behavior: "auto" });
  }, [section]);

  useEffect(() => {
    // Check the server session even without a tab-local token; the HttpOnly cookie
    // also supports opening the app in another tab on the same browser session.
    getCurrentUser().then(setAuthUser).catch(() => { setAuthToken(null); setAuthUser(null); }).finally(() => setAuthReady(true));
  }, []);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginBusy(true); setLoginError(null);
    try {
      const session = await loginApi(loginUsername, loginPassword);
      setAuthToken(session.token);
      setAuthUser(session.user);
      setLoginPassword("");
      if (section === "reviewQueue") navigateSection("investigation");
    } catch (cause) {
      setLoginError(cause instanceof Error ? cause.message : "Login gagal.");
    } finally { setLoginBusy(false); }
  }

  async function handleLogout() {
    try { await logoutApi(); } catch { /* clear local session even when server is unavailable */ }
    setAuthToken(null);
    setAuthUser(null);
    if (section === "reviewQueue" || section === "settings") navigateSection("overview");
  }

  const gpsInput = useRef<HTMLInputElement>(null);
  const customerInput = useRef<HTMLInputElement>(null);

  const refreshAuditHistory = useCallback(async (search = historySearch) => {
    const requestId = ++historyRequestIdRef.current;
    setHistoryLoading(true);
    try {
      const result = await listAuditRuns({
        search: search.trim() || undefined,
        workflowStatus: historyWorkflowStatus || undefined,
        decision: historyDecision || undefined,
        lenId: historyLen || undefined,
        salesName: historySales || undefined,
        dateFrom: historyDateFrom || undefined,
        dateTo: historyDateTo || undefined,
        sortBy: historySortBy,
        sortOrder: historySortOrder,
        limit: historyPageSize,
        offset: (historyPage - 1) * historyPageSize,
      });
      if (requestId !== historyRequestIdRef.current) return;
      setAuditHistory(result.items);
      setHistoryTotal(result.total);
      setHistoryFacets(result.facets);
      setStorageWarning(null);
    } catch (cause) {
      if (requestId === historyRequestIdRef.current) {
        setStorageWarning(cause instanceof Error ? cause.message : "Audit History tidak dapat diakses.");
      }
    } finally {
      if (requestId === historyRequestIdRef.current) setHistoryLoading(false);
    }
  }, [historySearch, historyWorkflowStatus, historyDecision, historyLen, historySales, historyDateFrom, historyDateTo, historySortBy, historySortOrder, historyPage, historyPageSize]);

  const navigateHistoryPage = (nextPage: number) => {
    if (nextPage === historyPage) return;
    setHistoryPage(nextPage);
    // The pagination controls sit below the table; scroll the main content
    // back to the top after React commits the next page state.
    window.requestAnimationFrame(() => {
      const scroller = document.querySelector<HTMLElement>(".main-scroll");
      scroller?.scrollTo({ top: 0, behavior: "smooth" });
    });
  };

  const resetHistoryFilters = () => {
    setHistorySearch(""); setHistoryWorkflowStatus(""); setHistoryDecision("");
    setHistoryLen(""); setHistorySales(""); setHistoryDateFrom(""); setHistoryDateTo(""); setHistoryDatePreset("CUSTOM");
    setHistoryPage(1);
  };

  const toggleHistorySort = (column: string) => {
    if (historySortBy === column) setHistorySortOrder((current) => current === "asc" ? "desc" : "asc");
    else { setHistorySortBy(column); setHistorySortOrder("desc"); }
    setHistoryPage(1);
  };

  const applyHistoryDatePreset = (preset: string) => {
    setHistoryDatePreset(preset);
    if (preset === "CUSTOM") return;
    const toInputDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const today = new Date();
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const start = new Date(end);
    if (preset === "YESTERDAY") { start.setDate(start.getDate() - 1); end.setDate(end.getDate() - 1); }
    else if (preset === "LAST_7_DAYS") start.setDate(start.getDate() - 6);
    else if (preset === "LAST_30_DAYS") start.setDate(start.getDate() - 29);
    setHistoryDateFrom(toInputDate(start)); setHistoryDateTo(toInputDate(end)); setHistoryPage(1);
  };

  useEffect(() => {
    // Do not request protected audit data until the initial session check has
    // completed and an authenticated user is available. This avoids a false
    // 401/storage warning during the login-to-workspace transition.
    if (!authReady || !authUser) {
      setStorageWarning(null);
      return;
    }
    const timer = window.setTimeout(() => { void refreshAuditHistory(historySearch); }, 250);
    return () => window.clearTimeout(timer);
  }, [authReady, authUser, historySearch, refreshAuditHistory]);

  useEffect(() => {
    let active = true;
    if (!auditHistory.length) return;
    listReviewCases({ limit: 500 }).then((rows) => {
      if (!active) return;
      const unresolved = new Set(rows.filter((row) => row.isActive && row.reviewStatus !== "DECIDED").map((row) => row.auditId));
      setHistoryProgress(Object.fromEntries(auditHistory.map((item) => [item.auditId, item.status === "FINALIZED" && !unresolved.has(item.auditId)])));
    }).catch(() => { if (active) setHistoryProgress({}); });
    return () => { active = false; };
  }, [auditHistory, section]);

  useEffect(() => {
    let active = true;
    const auditId = activeAuditIdRef.current;
    if (!auditId || !finalAudit) { setActiveInvestigationPending(null); return; }
    Promise.all([listReviewCases({ auditId, status: "OPEN", limit: 500 }), listReviewCases({ auditId, status: "NEEDS_EVIDENCE", limit: 500 })])
      .then(([open, evidence]) => { if (active) setActiveInvestigationPending(open.length + evidence.length); })
      .catch(() => { if (active) setActiveInvestigationPending(null); });
    return () => { active = false; };
  }, [finalAudit, section]);

  async function ensureActiveAudit(): Promise<string> {
    if (activeAuditIdRef.current) { setGpsLenId(activeAuditIdRef.current); return activeAuditIdRef.current; }
    if (auditCreatePromiseRef.current) return auditCreatePromiseRef.current;
    const creating = createAuditRun({ salesName: salesName.trim(), lenName: lenName.trim(), vehicleName: vehicleName.trim(), driverName: driverName.trim() || undefined })
      .then((record) => {
        setGpsLenId(record.auditId);
        activeAuditIdRef.current = record.auditId;
        setActiveAuditId(record.auditId);
        setAuditHistory((current) => [record, ...current.filter((item) => item.auditId !== record.auditId)]);
        return record.auditId;
      })
      .finally(() => { auditCreatePromiseRef.current = null; });
    auditCreatePromiseRef.current = creating;
    return creating;
  }

  async function persistArtifactQuietly(auditId: string, key: string, filename: string, data: unknown) {
    try {
      await saveAuditArtifact(auditId, key, filename, data);
      setStorageWarning(null);
      void refreshAuditHistory(historySearch);
    } catch (cause) {
      setStorageWarning(`Data proses berhasil dibuat, tetapi penyimpanan histori gagal: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  async function updateAuditQuietly(auditId: string, patch: Parameters<typeof updateAuditRun>[1]) {
    try {
      const updated = await updateAuditRun(auditId, patch);
      setAuditHistory((current) => [updated, ...current.filter((item) => item.auditId !== updated.auditId)]);
      setStorageWarning(null);
      return true;
    } catch (cause) {
      setStorageWarning(`Audit belum tersimpan ke histori: ${cause instanceof Error ? cause.message : String(cause)}`);
      return false;
    }
  }

  async function invalidateFinalAuditQuietly(auditId: string, status: "GPS_COMPLETED" | "VIDEO_PROCESSING") {
    let deleteError: string | null = null;
    try {
      await deleteAuditArtifact(auditId, "final-audit");
    } catch (cause) {
      deleteError = cause instanceof Error ? cause.message : String(cause);
    }
    await updateAuditQuietly(auditId, {
      status,
      decision: null,
      mode: null,
      finalSummary: null,
      completedAt: null,
    });
    if (deleteError) setStorageWarning(`Hasil Final Audit lama perlu dibersihkan: ${deleteError}`);
  }

  function startNewAudit() {
    activeAuditIdRef.current = null;
    setActiveAuditId(null);
    setImports({});
    setGpsAudit(null);
    setFinalAudit(null);
    setFocusVideoId(null);
    setLatestVideoBatchId(null);
    setReusedVideoBatch(false);
    setReusedAiReviewAvailable(false);
    setReusedSourceAuditId(null);
    setVideoProcessing(null);
    setVideoValidation(null);
    setGpsLenId("");
    setSalesName("");
    setLenName("");
    setVehicleName("");
    setDriverName("");
    setVideoProcessingReady(false);
    setAiReviewReady(false);
    setWorkflowStep("sources");
    setError(null);
    setSuccess(null);
    setStorageWarning(null);
    setHistorySearch("");
    navigateSection("imports", null);
    void refreshAuditHistory("");
  }

  const handleVideoBatchChange = useCallback((batchId: string | null) => {
    setLatestVideoBatchId(batchId);
    setReusedVideoBatch(false);
    setReusedAiReviewAvailable(false);
    setReusedSourceAuditId(null);
    if (!batchId) return;
    setFinalAudit(null);
    setVideoProcessing(null);
    setVideoValidation(null);
    const auditId = activeAuditIdRef.current;
    if (auditId) void (async () => {
      await invalidateFinalAuditQuietly(auditId, "VIDEO_PROCESSING");
      await updateAuditQuietly(auditId, { videoBatchId: batchId });
    })();
  }, []);

  const handleVideoProcessingSettled = useCallback((ready: boolean) => {
    setVideoProcessingReady(ready);
    const auditId = activeAuditIdRef.current;
    const batchId = latestVideoBatchId;
    if (!ready || !auditId || !batchId) return;
    void (async () => {
      const endpoints = [
        ["video-processing", `/api/videos/batches/${encodeURIComponent(batchId)}/result`],
        ["cv-detection", `/api/videos/batches/${encodeURIComponent(batchId)}/cv-result`],
      ] as const;
      for (const [key, endpoint] of endpoints) {
        try {
          const response = await fetch(endpoint);
          const data = await response.json();
          if (!response.ok) throw new Error(data?.message || `HTTP ${response.status}`);
          if (key === "video-processing") setVideoProcessing(data as Record<string, any>);
          await persistArtifactQuietly(auditId, key, `${key}.json`, data);
        } catch (cause) {
          setStorageWarning(`Tahap video selesai, tetapi ${key}.json belum tersimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      if (!reusedVideoBatch) {
        await updateAuditQuietly(auditId, { status: "VIDEO_PROCESSING", videoBatchId: batchId });
      }
    })();
  }, [latestVideoBatchId, reusedVideoBatch]);

  const handleVideoReviewSettled = useCallback((ready: boolean) => {
    setAiReviewReady(ready);
    const auditId = activeAuditIdRef.current;
    const batchId = latestVideoBatchId;
    if (!ready || !auditId || !batchId) return;
    void (async () => {
      try {
        const response = await fetch(`/api/videos/batches/${encodeURIComponent(batchId)}/ai-review-result`);
        const data = await response.json();
        if (!response.ok) throw new Error(data?.message || `HTTP ${response.status}`);
        const auditScopedValidation = reusedVideoBatch ? {
          ...data,
          sourceLenId: data?.lenId ?? null,
          lenId: gpsLenId || auditId,
          reuse: {
            sourceAuditId: reusedSourceAuditId,
            sourceBatchId: batchId,
            sourceLenId: data?.lenId ?? null,
            reuseMode: reusedAiReviewAvailable ? "AI_REVIEW" : "PROCESSING",
          },
        } : data;
        setVideoValidation(auditScopedValidation as Record<string, any>);
        await persistArtifactQuietly(auditId, "video-validation", "video-validation.json", auditScopedValidation);
        await updateAuditQuietly(auditId, { status: "AI_REVIEW_COMPLETED", videoBatchId: batchId, mode: data?.reviewer?.simulated ? "SIMULATION" : "PRODUCTION_REVIEW" });
      } catch (cause) {
        setAiReviewReady(false);
        setStorageWarning(`AI Review tersedia, tetapi video-validation.json belum tersimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    })();
  }, [latestVideoBatchId, reusedVideoBatch, reusedSourceAuditId, gpsLenId]);

  const loadReuseCandidates = useCallback(async (_page = reusePage, search = reuseSearch) => {
    setReuseModalLoading(true);
    setReuseModalError(null);
    try {
      // Fetch every matching audit page before filtering. Filtering a single
      // raw Audit History page caused eligible records on later pages to vanish.
      const auditRuns: AuditRunRecord[] = [];
      let offset = 0;
      let total = 0;
      const pageSize = 100;
      do {
        const result = await listAuditRuns({
          search: search.trim() || undefined,
          limit: pageSize,
          offset,
          sortBy: "date",
          sortOrder: "desc",
        });
        auditRuns.push(...result.items);
        total = result.total;
        offset += result.items.length;
        if (result.items.length === 0) break;
      } while (offset < total);

      const eligible = auditRuns.filter((item) =>
        item.videoBatchId &&
        item.auditId !== activeAuditIdRef.current &&
        ["VIDEO_PROCESSING", "AI_REVIEW_COMPLETED", "FINALIZED"].includes(item.status)
      );

      // Check readiness in small concurrent groups to avoid flooding the API.
      const ready: Array<AuditRunRecord & { reuseProcessingReady?: boolean; reuseAiReviewReady?: boolean }> = [];
      for (let index = 0; index < eligible.length; index += 8) {
        const group = eligible.slice(index, index + 8);
        const checks = await Promise.all(group.map(async (item) => {
          try {
            const readiness = await getVideoBatchReuseReadiness(item.videoBatchId!);
            return readiness.canReuseProcessing ? { ...item, reuseProcessingReady: true, reuseAiReviewReady: readiness.canReuseAiReview } : null;
          } catch {
            return null;
          }
        }));
        ready.push(...checks.filter((item): item is AuditRunRecord & { reuseProcessingReady: boolean; reuseAiReviewReady: boolean } => item !== null));
      }

      setReuseCandidates(ready);
      setReuseTotal(ready.length);
      setReusePage(1);
    } catch (cause) {
      setReuseModalError(cause instanceof Error ? cause.message : "Audit History tidak dapat dimuat.");
      setReuseCandidates([]);
      setReuseTotal(0);
    } finally {
      setReuseModalLoading(false);
    }
  }, [reusePage, reuseSearch]);

  function openReuseModal() {
    setReuseModalOpen(true);
    setReusePage(1);
    void loadReuseCandidates(1, reuseSearch);
  }

  async function handleReusePreviousAudit(source: AuditRunRecord, mode: "PROCESSING" | "AI_REVIEW") {
    if (!source.videoBatchId) return;
    setReuseLoadingAuditId(source.auditId);
    setError(null);
    setStorageWarning(null);
    try {
      const readiness = await getVideoBatchReuseReadiness(source.videoBatchId);
      const ready = mode === "PROCESSING" ? readiness.canReuseProcessing : readiness.canReuseAiReview;
      if (!ready) {
        const reasons = mode === "PROCESSING" ? readiness.processingReasons : readiness.aiReviewReasons;
        throw new Error(reasons.join(" ") || "Batch video belum memenuhi syarat reuse.");
      }
      const reused = await createVideoBatchReuse(source.videoBatchId, mode);
      const targetAuditId = activeAuditIdRef.current ?? await ensureActiveAudit();
      const updated = await updateAuditRun(targetAuditId, {
        videoBatchId: reused.batchId,
        status: mode === "AI_REVIEW" ? "AI_REVIEW_COMPLETED" : "VIDEO_PROCESSING",
      });
      setAuditHistory((current) => [updated, ...current.filter((item) => item.auditId !== updated.auditId)]);
      setLatestVideoBatchId(reused.batchId);
      setReusedVideoBatch(true);
      setReusedAiReviewAvailable(mode === "AI_REVIEW");
      setReusedSourceAuditId(source.auditId);
      setFinalAudit(null);
      setVideoProcessing(null);
      setVideoValidation(null);
      setVideoProcessingReady(false);
      setAiReviewReady(false);
      try {
        await appendAuditEvent(targetAuditId, "VIDEO_BATCH_REUSED", "Video batch digunakan kembali dari audit sebelumnya.", {
          sourceAuditId: source.auditId,
          sourceVideoBatchId: source.videoBatchId,
          reusedVideoBatchId: reused.batchId,
          reuseMode: mode,
          sourceLenId: source.lenId,
          videoCount: readiness.summary.total,
        });
      } catch (cause) {
        setStorageWarning(`Batch berhasil direuse, tetapi audit trail gagal disimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      setWorkflowStep(mode === "PROCESSING" ? "videos" : "review");
      setReuseModalOpen(false);
      setSuccess(mode === "PROCESSING"
        ? `Berhasil menggunakan ${readiness.summary.total} video dan hasil Computer Vision dari ${source.auditId}. AI Review siap dijalankan ulang.`
        : `Berhasil menggunakan ${readiness.summary.total} video beserta hasil AI Review dari ${source.auditId}.`);
      void refreshAuditHistory(historySearch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Video dari audit sebelumnya tidak dapat digunakan.");
    } finally {
      setReuseLoadingAuditId(null);
    }
  }

  const isReady = Boolean(imports.gps && imports.customers);
  const importedPointCount = imports.gps?.data.summary.pointCount ?? 0;
  const importedCustomerCount = imports.customers?.data.summary.total ?? 0;

  const activeTitle = useMemo(
    () => navItems.find((item) => item.id === section)?.label ?? (section === "map" ? "Map & Visit Investigation" : "Settings"),
    [section],
  );

  async function handleImport(key: ImportKey, file?: File) {
    if (!file) return;
    setError(null);
    setSuccess(null);
    setLoading(key);
    try {
      if (key === "gps") {
        const result = await uploadImport<GpsTrackData>("/api/imports/gps-track", file);
        const replacingCompletedAudit = Boolean(gpsAudit || finalAudit || latestVideoBatchId);
        if (replacingCompletedAudit) {
          activeAuditIdRef.current = null;
          setActiveAuditId(null);
        }
        setImports((current) => ({ ...current, gps: result }));
        setGpsLenId("");
        setGpsAudit(null);
        setFinalAudit(null);
        setLatestVideoBatchId(null);
        setReusedVideoBatch(false);
        setReusedAiReviewAvailable(false);
        setReusedSourceAuditId(null);
        setVideoProcessing(null);
        setVideoValidation(null);
        setVideoProcessingReady(false);
        setAiReviewReady(false);
        setWorkflowStep("sources");
        setSuccess(`GPS berhasil dibaca: ${result.data.summary.pointCount.toLocaleString("id-ID")} titik ditemukan.`);
        try {
          const auditId = await ensureActiveAudit();
          await persistArtifactQuietly(auditId, "gps-track", result.filename, result.data);
          if (imports.customers) {
            await persistArtifactQuietly(auditId, "customer-master", imports.customers.filename, imports.customers.data);
          }
          await updateAuditQuietly(auditId, {
            gpsSourceFilename: result.data.source.filename,
            customerSourceFilename: imports.customers?.data.source.filename ?? null,
          });
        } catch (cause) {
          setStorageWarning(`Import GPS berhasil, tetapi audit draft tidak tersimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      } else {
        const result = await uploadImport<CustomerMasterData>("/api/imports/customers", file);
        const replacingCompletedAudit = Boolean(gpsAudit || finalAudit || latestVideoBatchId);
        if (replacingCompletedAudit) {
          activeAuditIdRef.current = null;
          setActiveAuditId(null);
        }
        setImports((current) => ({ ...current, customers: result }));
        setGpsAudit(null);
        setFinalAudit(null);
        setLatestVideoBatchId(null);
        setReusedVideoBatch(false);
        setReusedAiReviewAvailable(false);
        setReusedSourceAuditId(null);
        setVideoProcessing(null);
        setVideoValidation(null);
        setVideoProcessingReady(false);
        setAiReviewReady(false);
        setWorkflowStep("sources");
        setSuccess(`Customer Master berhasil dibaca: ${result.data.summary.total.toLocaleString("id-ID")} pelanggan.`);
        try {
          const auditId = await ensureActiveAudit();
          await persistArtifactQuietly(auditId, "customer-master", result.filename, result.data);
          if (imports.gps) {
            await persistArtifactQuietly(auditId, "gps-track", imports.gps.filename, imports.gps.data);
          }
          await updateAuditQuietly(auditId, {
            customerSourceFilename: result.data.source.filename,
            gpsSourceFilename: imports.gps?.data.source.filename ?? null,
          });
        } catch (cause) {
          setStorageWarning(`Import Customer Master berhasil, tetapi audit draft tidak tersimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Terjadi kesalahan saat import.");
    } finally {
      setLoading(null);
      if (gpsInput.current) gpsInput.current.value = "";
      if (customerInput.current) customerInput.current.value = "";
    }
  }

  async function handleRunGpsAudit() {
    if (!imports.gps || !imports.customers) return;
    if (!salesName.trim() || !lenName.trim() || !vehicleName.trim()) { setError("Isi Nama Sales, LEN, dan Kendaraan sebelum menjalankan audit."); return; }
    setError(null);
    setSuccess(null);
    setAuditLoading(true);
    try {
      const result = await runGpsAudit(imports.gps.data, imports.customers.data);
      const taggedResult: GpsAuditResult = {
        ...result,
        source: { ...result.source, lenId: (gpsLenId || activeAuditIdRef.current || "").trim() || null },
      };
      setGpsAudit(taggedResult);
      setFinalAudit(null);
      setSuccess(`GPS Audit selesai: ${result.summary.mainStopCount} pemberhentian terukur.`);
      setWorkflowStep("gps");
      try {
        const auditId = await ensureActiveAudit();
        await persistArtifactQuietly(auditId, "gps-audit", "gps-audit.json", taggedResult);
        await invalidateFinalAuditQuietly(auditId, "GPS_COMPLETED");
        await updateAuditQuietly(auditId, {
          lenId: auditId,
          salesName: salesName.trim(),
          lenName: lenName.trim(),
          vehicleName: vehicleName.trim(),
          driverName: driverName.trim() || null,
          auditDate: taggedResult.summary.date ?? undefined,
          gpsAuditId: taggedResult.auditId,
          gpsSourceFilename: taggedResult.source.gpsFilename,
          customerSourceFilename: taggedResult.source.customerFilename,
          gpsSummary: taggedResult.summary as unknown as Record<string, unknown>,
        });
        void refreshAuditHistory(historySearch);
      } catch (cause) {
        setStorageWarning(`GPS Audit berhasil, tetapi hasilnya belum tersimpan ke histori: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "GPS Audit gagal dijalankan.");
    } finally {
      setAuditLoading(false);
    }
  }

  async function handleRunFinalAudit() {
    if (!gpsAudit || !latestVideoBatchId) return;
    if (!aiReviewReady) { setError("Selesaikan AI Evidence Review untuk seluruh video sebelum menjalankan Final Audit."); return; }
    setError(null);
    setSuccess(null);
    setFinalAuditLoading(true);
    try {
      const videoResponse = await fetch(`/api/videos/batches/${encodeURIComponent(latestVideoBatchId)}/ai-review-result`);
      const videoValidation = await videoResponse.json().catch(() => null);
      if (!videoResponse.ok) {
        const message = Array.isArray(videoValidation?.message) ? videoValidation.message.join("; ") : videoValidation?.message || "Gagal mengambil hasil video validation.";
        throw new Error(message);
      }
      const auditScopedGpsAudit = reusedVideoBatch
        ? { ...gpsAudit, source: { ...gpsAudit.source, lenId: activeAuditIdRef.current ?? gpsAudit.source?.lenId ?? null } }
        : gpsAudit;
      const auditScopedVideoValidation = reusedVideoBatch
        ? {
            ...videoValidation,
            sourceLenId: videoValidation?.lenId ?? null,
            // A reused batch retains its source LEN ID. For scope validation,
            // bind it to the current audit identity while preserving provenance.
            lenId: auditScopedGpsAudit.source?.lenId ?? null,
            reuse: {
              sourceAuditId: reusedSourceAuditId,
              sourceBatchId: latestVideoBatchId,
              sourceLenId: videoValidation?.lenId ?? null,
            },
          }
        : videoValidation;
      setVideoValidation(auditScopedVideoValidation as Record<string, any>);
      const summary = auditScopedVideoValidation?.summary ?? {};
      if ((summary.queued ?? 0) > 0 || (summary.reviewing ?? 0) > 0) {
        throw new Error("Tunggu sampai seluruh Evidence Reviewer selesai diproses sebelum menjalankan Final Audit.");
      }
      if ((summary.notRequested ?? 0) > 0) {
        throw new Error("Jalankan Mock Evidence Reviewer pada Video Batch terlebih dahulu, lalu ulangi Final Audit.");
      }
      const response = await fetch("/api/audit/final", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gpsAudit: auditScopedGpsAudit, videoValidation: auditScopedVideoValidation }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const message = Array.isArray(payload?.message) ? payload.message.join("; ") : payload?.message || "Final Audit gagal dijalankan.";
        throw new Error(message);
      }
      setFinalAudit(payload as Record<string, any>);
      setSuccess(`Final Audit selesai dalam mode ${payload.mode}. Status: ${payload.decision}.`);
      navigateSection("audit");
      const auditId = activeAuditIdRef.current;
      if (auditId) {
        await persistArtifactQuietly(auditId, "video-validation", "video-validation.json", auditScopedVideoValidation);
        await persistArtifactQuietly(auditId, "final-audit", "final-audit.json", payload);
        try { await syncAuditReviewCases(auditId); } catch (cause) { setStorageWarning(`Final Audit selesai, tetapi daftar Investigasi Temuan gagal disiapkan: ${cause instanceof Error ? cause.message : String(cause)}`); }
        const processingRequests = [
          ["video-processing", `/api/videos/batches/${encodeURIComponent(latestVideoBatchId)}/result`],
          ["cv-detection", `/api/videos/batches/${encodeURIComponent(latestVideoBatchId)}/cv-result`],
        ] as const;
        for (const [key, endpoint] of processingRequests) {
          try {
            const resultResponse = await fetch(endpoint);
            const resultData = await resultResponse.json();
            if (!resultResponse.ok) throw new Error(resultData?.message || `HTTP ${resultResponse.status}`);
            await persistArtifactQuietly(auditId, key, `${key}.json`, resultData);
          } catch (cause) {
            setStorageWarning(`Final Audit selesai, tetapi ${key}.json tidak tersimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        await updateAuditQuietly(auditId, {
          status: "AI_REVIEW_COMPLETED",
          decision: payload.decision,
          mode: payload.mode,
          videoBatchId: latestVideoBatchId,
          finalSummary: payload.summary ?? {},
          completedAt: payload.generatedAt ?? new Date().toISOString(),
        });
        try { await appendAuditEvent(auditId, "FINAL_AUDIT_COMPLETED", `Final Audit selesai dengan keputusan ${payload.decision}.`, { finalAuditId: payload.finalAuditId, mode: payload.mode }); } catch { /* audit result is already saved */ }
        void refreshAuditHistory(historySearch);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Final Audit gagal dijalankan.");
    } finally {
      setFinalAuditLoading(false);
    }
  }

  async function handleOpenAudit(auditId: string, requestedSection?: Section) {
    setOpeningAuditId(auditId);
    setError(null);
    setStorageWarning(null);
    try {
      const record = await getAuditRun(auditId);
      const loadArtifact = async <T,>(key: string): Promise<T | null> => {
        try { return await getAuditArtifact<T>(auditId, key); } catch { return null; }
      };
      const [gpsResult, gpsTrackData, customerData, finalResult, processingResult, validationResult] = await Promise.all([
        loadArtifact<GpsAuditResult>("gps-audit"),
        loadArtifact<GpsTrackData>("gps-track"),
        loadArtifact<CustomerMasterData>("customer-master"),
        loadArtifact<Record<string, any>>("final-audit"),
        loadArtifact<Record<string, any>>("video-processing"),
        loadArtifact<Record<string, any>>("video-validation"),
      ]);
      if (!gpsResult && !gpsTrackData && !customerData) {
        throw new Error("Audit ini belum memiliki artifact sumber yang dapat dipulihkan.");
      }
      const restoredGpsTrack = gpsTrackData ?? gpsResult?.gpsTrack ?? null;
      const restoredCustomers = customerData ?? (gpsResult ? {
        schemaVersion: "1.0.0",
        source: { filename: gpsResult.source.customerFilename, format: "XLSX", worksheet: "" },
        generatedAt: gpsResult.generatedAt,
        summary: {
          total: gpsResult.customers.length,
          agents: gpsResult.summary.agentCount,
          stores: gpsResult.summary.storeCount,
          invalidRows: 0,
          duplicateCodes: 0,
        },
        customers: gpsResult.customers,
        warnings: [],
      } satisfies CustomerMasterData : null);
      setImports({
        ...(restoredGpsTrack ? { gps: { filename: gpsResult?.source.gpsFilename ?? restoredGpsTrack.source.filename, summary: restoredGpsTrack.summary, data: restoredGpsTrack } } : {}),
        ...(restoredCustomers ? { customers: { filename: restoredCustomers.source.filename, summary: restoredCustomers.summary, data: restoredCustomers } } : {}),
      });
      setGpsAudit(gpsResult);
      setFinalAudit(finalResult);
      setVideoProcessing(processingResult);
      setVideoValidation(validationResult);
      if (finalResult) {
        try { await syncAuditReviewCases(auditId); } catch (cause) { setStorageWarning(`Audit berhasil dipulihkan, tetapi antrean Human Review belum disinkronkan: ${cause instanceof Error ? cause.message : String(cause)}`); }
      }
      setGpsLenId(record.auditId || record.lenId || gpsResult?.source.lenId || "");
      setSalesName(record.salesName ?? "");
      setLenName(record.lenName ?? "");
      setVehicleName(record.vehicleName ?? "");
      setDriverName(record.driverName ?? "");
      setLatestVideoBatchId(record.videoBatchId);
      const reuseEvent = record.events?.find((event) => event.type === "VIDEO_BATCH_REUSED");
      const reuseMetadata = validationResult?.reuse as Record<string, unknown> | undefined;
      setReusedVideoBatch(Boolean(reuseEvent || reuseMetadata));
      setReusedAiReviewAvailable(Boolean(reuseEvent && (reuseEvent.details?.reuseMode === "AI_REVIEW" || ["AI_REVIEW_COMPLETED", "FINALIZED"].includes(record.status)) || reuseMetadata?.reuseMode === "AI_REVIEW"));
      const eventSourceAuditId = reuseEvent?.details?.sourceAuditId;
      const artifactSourceAuditId = reuseMetadata?.sourceAuditId;
      setReusedSourceAuditId(typeof eventSourceAuditId === "string" ? eventSourceAuditId : typeof artifactSourceAuditId === "string" ? artifactSourceAuditId : null);
      setVideoProcessingReady(["VIDEO_PROCESSING", "AI_REVIEW_COMPLETED", "FINALIZED"].includes(record.status));
      setAiReviewReady(Boolean(finalResult || record.status === "AI_REVIEW_COMPLETED" || record.status === "FINALIZED"));
      activeAuditIdRef.current = record.auditId;
      setRouteAuditId(record.auditId);
      setActiveAuditId(record.auditId);
      const nextStep: WorkflowStepId = finalResult ? "final" : record.status === "AI_REVIEW_COMPLETED" ? "final" : record.videoBatchId ? "review" : gpsResult ? "videos" : "sources";
      setWorkflowStep(nextStep);
      navigateSection(requestedSection ?? (gpsResult ? "audit" : "imports"), record.auditId, Boolean(requestedSection));
      try { await appendAuditEvent(auditId, "AUDIT_REOPENED", "Audit dibuka dari Audit History."); } catch { /* non-blocking history event */ }
      void refreshAuditHistory(historySearch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Audit tidak dapat dibuka.");
    } finally {
      setOpeningAuditId(null);
    }
  }

  const routeLoadRef = useRef<string | null>(null);
  useEffect(() => {
    const onPopState = () => {
      const route = resolveRoute(window.location.pathname);
      setSection(route.section);
      setRouteAuditId(route.auditId);
      if (!route.auditId) {
        if (route.section === "overview" || route.section === "history" || route.section === "imports" || route.section === "settings") {
          activeAuditIdRef.current = null;
          setActiveAuditId(null);
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!routeAuditId || activeAuditIdRef.current === routeAuditId || routeLoadRef.current === routeAuditId) return;
    routeLoadRef.current = routeAuditId;
    void handleOpenAudit(routeAuditId, resolveRoute(window.location.pathname).section).finally(() => { routeLoadRef.current = null; });
  }, [routeAuditId]);

  function renderContent() {
    if (section === "imports") {
      const steps: Array<{ id: WorkflowStepId; title: string; short: string }> = [
        { id: "sources", title: "Persiapan Data", short: "KMZ + XLSX" },
        { id: "gps", title: "GPS Audit", short: "Analisis perjalanan" },
        { id: "videos", title: "Upload Video", short: "ZIP processing" },
        { id: "review", title: "AI Review", short: "Bukti visual" },
        { id: "final", title: "Final Audit", short: "Keputusan akhir" },
      ];
      const stepIndex = steps.findIndex((step) => step.id === workflowStep);
      const canOpenStep = (id: WorkflowStepId) => id === "sources" || (id === "gps" && isReady) || (id === "videos" && Boolean(gpsAudit)) || (id === "review" && Boolean(latestVideoBatchId && videoProcessingReady)) || (id === "final" && Boolean(latestVideoBatchId && aiReviewReady));
      return (
        <>
          <div className="page-heading guided-page-heading">
            <div><p className="eyebrow">ALUR AUDIT</p><h1>New Audit</h1><p className="muted">Ikuti tahapan berikut. Setiap tahap menjelaskan hasil yang perlu diperiksa sebelum melanjutkan.</p></div>
            <span className="status-pill blue">Tahap {stepIndex + 1} dari 5</span>
          </div>
          {error && <div className="notice error">{error}</div>}
          {success && <div className="notice success">{success}</div>}
          {storageWarning && <div className="notice warning">{storageWarning}</div>}
          <div className="guided-progress-card section-card">
            <div className="guided-progress-top"><div><strong>Progres audit</strong><span>{steps[stepIndex]?.title}</span></div><strong>{Math.round(((stepIndex + 1) / steps.length) * 100)}%</strong></div>
            <div className="guided-progress-track"><span style={{ width: `${Math.max(5, ((stepIndex + 1) / steps.length) * 100)}%` }}/></div>
            <div className="guided-stepper">
              {steps.map((step, index) => {
                const done = step.id === "sources" ? isReady : step.id === "gps" ? Boolean(gpsAudit) : step.id === "videos" ? videoProcessingReady : step.id === "review" ? aiReviewReady : Boolean(finalAudit);
                const current = workflowStep === step.id;
                return <button key={step.id} className={`guided-step ${done ? "done" : ""} ${current ? "current" : ""}`} disabled={!canOpenStep(step.id)} onClick={() => setWorkflowStep(step.id)}>
                  <span className="guided-step-number">{done ? "✓" : `0${index + 1}`}</span><span className="guided-step-copy"><strong>{step.title}</strong><small>{step.short}</small></span>
                </button>;
              })}
            </div>
          </div>

          {workflowStep === "sources" && (
            <div className="guided-stage">
              <div className="guided-stage-intro"><span className="guided-stage-icon">01</span><div><h2>Persiapan Data Sumber</h2><p>Upload GPS Track dari Geo Tracker dan Customer Master. Sistem akan membaca kedua file dan memvalidasi strukturnya.</p></div></div>
              <div className="import-grid">
                <ImportCard number="01" title="GPS Track" description="File KMZ berisi perjalanan sales, koordinat GPS, dan timestamp." accept=".kmz" busy={loading === "gps"} inputRef={gpsInput} result={imports.gps} onSelect={(file) => void handleImport("gps", file)} onDownload={() => imports.gps && downloadJson(imports.gps.filename, imports.gps.data)} accent="blue" />
                <ImportCard number="02" title="Customer Master" description="File Excel berisi kode, jenis, nama, latitude, dan longitude pelanggan." accept=".xlsx,.xlsm" busy={loading === "customers"} inputRef={customerInput} result={imports.customers} onSelect={(file) => void handleImport("customers", file)} onDownload={() => imports.customers && downloadJson(imports.customers.filename, imports.customers.data)} accent="violet" />
              </div>
              {isReady && <div className="section-card guided-validation-card">
                <div className="guided-validation-heading"><div><span className="ready-check">✓</span><div><strong>Kedua sumber berhasil dibaca</strong><small>Periksa jumlah data berikut sebelum menjalankan GPS Audit.</small></div></div><span className="status-pill green">Data siap</span></div>
                <div className="guided-validation-stats"><div><strong>{importedPointCount.toLocaleString("id-ID")}</strong><span>Titik GPS</span></div><div><strong>{importedCustomerCount.toLocaleString("id-ID")}</strong><span>Pelanggan</span></div><div><strong>{imports.customers?.data.summary.agents ?? 0}</strong><span>Agen (A/S/WS)</span></div><div><strong>{imports.customers?.data.summary.stores ?? 0}</strong><span>Toko</span></div></div>
                <div className="audit-identity-fields"><label className="guided-len-field"><span>Nama Sales <small>Wajib</small></span><input value={salesName} maxLength={120} onChange={(event) => setSalesName(event.target.value)} placeholder="Contoh: Budi Santoso" /></label><label className="guided-len-field"><span>LEN <small>Wajib · nama atau nomor LEN</small></span><input value={lenName} maxLength={80} onChange={(event) => setLenName(event.target.value)} placeholder="Contoh: LEN 03" /></label><label className="guided-len-field"><span>Kendaraan <small>Wajib · nama/jenis atau nomor polisi</small></span><input value={vehicleName} maxLength={120} onChange={(event) => setVehicleName(event.target.value)} placeholder="Contoh: Suzuki Carry AG 8123 XX" /></label><label className="guided-len-field"><span>Nama Sopir <small>Opsional</small></span><input value={driverName} maxLength={120} onChange={(event) => setDriverName(event.target.value)} placeholder="Contoh: Andi Saputra" /></label></div><small className="audit-id-hint">ID audit dan ID penghubung GPS-video akan dibuat otomatis oleh sistem.</small>
                <div className="guided-stage-actions"><span>Berikutnya: jalankan analisis GPS untuk mendeteksi pemberhentian dan memeriksa durasi maksimal kunjungan.</span><button className="button primary" disabled={!salesName.trim() || !lenName.trim() || !vehicleName.trim()} onClick={() => setWorkflowStep("gps")}>Lanjut ke GPS Audit →</button></div>
              </div>}
            </div>
          )}

          {workflowStep === "gps" && (
            <div className="guided-stage">
              <div className="guided-stage-intro"><span className="guided-stage-icon">02</span><div><h2>Analisis Perjalanan GPS</h2><p>GPS Audit mendeteksi pemberhentian dari titik GPS berurutan, mencocokkannya dengan pelanggan, dan memeriksa durasi kunjungan.</p></div></div>
              {!gpsAudit ? <div className="section-card guided-action-card">
                <div className="guided-checklist"><div><span>✓</span><div><strong>GPS Track</strong><small>{imports.gps?.filename ?? "Belum diupload"}</small></div></div><div><span>✓</span><div><strong>Customer Master</strong><small>{imports.customers?.filename ?? "Belum diupload"}</small></div></div><div><span>✓</span><div><strong>Identitas audit</strong><small>{salesName} · {lenName} · {vehicleName}{driverName.trim() ? ` · Sopir: ${driverName.trim()}` : ""}</small></div></div></div>
                <div className="guided-action-copy"><h3>Data sumber siap dianalisis</h3><p>GPS engine akan memproses titik track, mendeteksi pemberhentian yang cukup untuk mengukur durasi, mencocokkan geofence, dan memeriksa kualitas GPS. Aktivitas singkat tidak dibuat menjadi temuan.</p></div>
                <div className="guided-stage-actions"><button className="button secondary" onClick={() => setWorkflowStep("sources")}>← Kembali</button><button className="button primary" disabled={!isReady || !salesName.trim() || !lenName.trim() || !vehicleName.trim() || auditLoading} onClick={() => void handleRunGpsAudit()}>{auditLoading ? "Menjalankan GPS Audit..." : "Jalankan GPS Audit →"}</button></div>
              </div> : <div className="section-card guided-result-card">
                <div className="guided-result-heading"><div><span className="ready-check">✓</span><div><strong>GPS Audit selesai</strong><small>{activeAuditIdRef.current || "—"} · {gpsAudit.summary.date ?? "Tanggal tidak diketahui"}</small></div></div><span className="status-pill green">Selesai</span></div>
                <div className="guided-validation-stats"><div><strong>{gpsAudit.summary.mainStopCount}</strong><span>Stop terukur</span></div><div><strong>{gpsAudit.summary.customerMatchStopCount}</strong><span>Stop match pelanggan</span></div><div><strong>{gpsAudit.summary.outsideCustomerAreaStopCount}</strong><span>Di luar area</span></div></div>
                {(gpsAudit.analysisWarnings.length > 0 || gpsAudit.gpsQuality.notes.length > 0) && <div className="audit-warning-list">{[...gpsAudit.analysisWarnings, ...gpsAudit.gpsQuality.notes].map((warning, index) => <div key={index}>! {warning}</div>)}</div>}
                <div className="guided-next-action"><div><strong>Apa berikutnya?</strong><span>GPS Audit selesai. Upload ZIP berisi video kunjungan dari LEN dan tanggal yang sama.</span></div><button className="button primary small" onClick={() => setWorkflowStep("videos")}>Lanjut ke upload video →</button></div>
                <div className="guided-stage-actions"><button className="button secondary" onClick={() => setWorkflowStep("sources")}>Kembali ke data sumber</button><button className="button secondary small" onClick={() => downloadJson("gps-audit.json", gpsAudit)}>Download gps-audit.json</button></div>
              </div>}
            </div>
          )}

          {workflowStep === "videos" && (
            <div className="guided-stage">
              <div className="guided-stage-intro"><span className="guided-stage-icon">03</span><div><h2>Upload Video Kunjungan</h2><p>Unggah satu ZIP untuk satu LEN. Worker akan mengekstrak metadata, membaca koordinat/timestamp, serta memilih frame bukti untuk Computer Vision.</p></div></div>
              <div className="video-upload-workspace">
              {!latestVideoBatchId && <div className="reuse-audit-picker">
                <div className="guided-context-row"><span className="guided-context-icon purple">↻</span><div><strong>Gunakan video dari Audit History</strong><small>Gunakan kembali video dari audit sebelumnya tanpa mengunggah ulang.</small></div></div>
                <button className="button secondary" type="button" onClick={openReuseModal}>Pilih dari Audit History</button>
              </div>}
              {reuseModalOpen && <div className="reuse-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setReuseModalOpen(false); }}>
                <section className="reuse-modal" role="dialog" aria-modal="true" aria-labelledby="reuse-modal-title">
                  <header className="reuse-modal-header"><div><h3 id="reuse-modal-title">Pilih video dari Audit History</h3><p>Pilih apakah akan menguji ulang AI Review dari hasil Computer Vision, atau menggunakan hasil AI Review yang sudah tersimpan.</p></div><button className="icon-button" type="button" aria-label="Tutup" onClick={() => setReuseModalOpen(false)}>×</button></header>
                  <div className="reuse-modal-search"><input value={reuseSearch} placeholder="Cari Audit ID, nama sopir, sales, atau LEN..." onChange={(event) => { setReuseSearch(event.target.value); setReusePage(1); }} onKeyDown={(event) => { if (event.key === "Enter") void loadReuseCandidates(1, reuseSearch); }}/><button className="button secondary small" type="button" onClick={() => { setReusePage(1); void loadReuseCandidates(1, reuseSearch); }}>Cari</button></div>
                  <div className="reuse-modal-list">
                    {reuseModalLoading ? <p className="muted">Memeriksa ketersediaan video dan evidence...</p> : reuseModalError ? <div className="notice error">{reuseModalError}</div> : reuseCandidates.length === 0 ? <p className="muted">Tidak ada audit yang memenuhi syarat pada hasil pencarian ini.</p> : reuseCandidates.slice((reusePage - 1) * 25, reusePage * 25).map((item) => <div className="reuse-audit-row" key={item.auditId}>
                      <div><strong>{item.auditId}</strong><small>{item.driverName ? `${item.driverName} · ` : ""}{item.salesName || "Sales tidak diketahui"} · {item.lenName || item.lenId || "LEN tidak diketahui"} · {item.auditDate || "Tanggal tidak diketahui"}</small><small>{item.videoBatchId}</small></div>
                      <div className="reuse-audit-actions">
                        <button className="button secondary small" type="button" disabled={Boolean(reuseLoadingAuditId) || !item.reuseProcessingReady} onClick={() => void handleReusePreviousAudit(item, "PROCESSING")}>{reuseLoadingAuditId === item.auditId ? "Menyiapkan..." : "Sampai Video Processing"}</button>
                        <button className="button primary small" type="button" disabled={Boolean(reuseLoadingAuditId) || !item.reuseAiReviewReady} onClick={() => void handleReusePreviousAudit(item, "AI_REVIEW")}>Sampai AI Review</button>
                      </div>
                    </div>)}
                  </div>
                  <footer className="reuse-modal-footer"><span>Halaman {reusePage} · {reuseTotal.toLocaleString("id-ID")} audit memenuhi syarat</span><div><button className="button secondary small" type="button" disabled={reusePage <= 1 || reuseModalLoading} onClick={() => setReusePage((current) => Math.max(1, current - 1))}>Sebelumnya</button><button className="button secondary small" type="button" disabled={reusePage * 25 >= reuseTotal || reuseModalLoading} onClick={() => setReusePage((current) => current + 1)}>Berikutnya</button></div></footer>
                </section>
              </div>}
              <VideoBatchPanel onBatchChange={handleVideoBatchChange} initialBatchId={latestVideoBatchId} lenId={gpsLenId} onLenIdChange={setGpsLenId} phase="upload" auditId={activeAuditIdRef.current} auditCompleted={historyProgress[activeAuditIdRef.current ?? ""] === true} reusedMode={reusedVideoBatch} reusedAiReviewAvailable={reusedAiReviewAvailable} onContinueToReview={() => setWorkflowStep("review")} onContinueToFinal={() => setWorkflowStep("final")} onProcessingSettled={handleVideoProcessingSettled} onReviewSettled={handleVideoReviewSettled}/>
              </div>
              <div className="guided-stage-actions"><button className="button secondary" onClick={() => setWorkflowStep("gps")}>← Kembali ke GPS Audit</button></div>
            </div>
          )}

          {workflowStep === "review" && (
            <div className="guided-stage">
              <div className="guided-stage-intro"><span className="guided-stage-icon">04</span><div><h2>AI Evidence Review</h2><p>Periksa bukti visual berdasarkan frame terpilih dan hasil deteksi. AI Review tidak memutuskan customer match atau geofence; keputusan integrasi dilakukan pada Final Audit.</p></div></div>
              <VideoBatchPanel onBatchChange={handleVideoBatchChange} initialBatchId={latestVideoBatchId} lenId={gpsLenId} onLenIdChange={setGpsLenId} phase="review" auditId={activeAuditIdRef.current} auditCompleted={historyProgress[activeAuditIdRef.current ?? ""] === true} reusedMode={reusedVideoBatch} reusedAiReviewAvailable={reusedAiReviewAvailable} onContinueToReview={() => setWorkflowStep("review")} onContinueToFinal={() => setWorkflowStep("final")} onProcessingSettled={handleVideoProcessingSettled} onReviewSettled={handleVideoReviewSettled}/>
              <div className="guided-stage-actions"><button className="button secondary" onClick={() => setWorkflowStep("videos")}>← Kembali ke video</button></div>
            </div>
          )}

          {workflowStep === "final" && (
            <div className="guided-stage">
              <div className="guided-stage-intro"><span className="guided-stage-icon">05</span><div><h2>Jalankan Final Audit</h2><p>Rule Engine menggabungkan GPS Audit, pencocokan pelanggan, timestamp, koordinat aktual video, dan hasil AI Evidence Review.</p></div></div>
              <div className="section-card guided-action-card">
                <div className="guided-checklist"><div><span>✓</span><div><strong>GPS Audit</strong><small>{gpsAudit?.auditId ?? "Belum tersedia"}</small></div></div><div><span>✓</span><div><strong>Video Batch</strong><small>{latestVideoBatchId ?? "Belum tersedia"}</small></div></div><div><span>✓</span><div><strong>AI Evidence Review</strong><small>{aiReviewReady ? "Semua review sudah selesai" : "Belum selesai"}</small></div></div></div>
                <div className="guided-final-note"><strong>Yang akan diperiksa</strong><span>Kesamaan identitas audit dan tanggal, jarak koordinat video ke Customer Master (geofence), bukti visual, Customer Match, serta pelanggaran durasi maksimal jika terukur. Durasi KMZ yang tidak tersedia tidak menghalangi Auto Pass.</span></div>
                <div className="guided-stage-actions"><button className="button secondary" onClick={() => setWorkflowStep("review")}>← Kembali ke AI Review</button><button className="button primary" disabled={!gpsAudit || !latestVideoBatchId || !aiReviewReady || finalAuditLoading} onClick={() => void handleRunFinalAudit()}>{finalAuditLoading ? "Menggabungkan seluruh bukti..." : "Jalankan Final Audit →"}</button></div>
              </div>
              {finalAudit && <div className="section-card guided-result-card"><strong>Final Audit sudah tersedia</strong><p>Status akhir: {finalAudit.decision}. Buka hasil audit untuk melihat ringkasan dan temuan.</p><button className="button primary" onClick={() => navigateSection("audit")}>Buka hasil audit →</button></div>}
            </div>
          )}
        </>
      );
    }

    if (section === "audit") {
      return (
        <>
          <div className="page-heading">
            <div><p className="eyebrow">AUDIT WORKSPACE</p><h1>Audit Results</h1><p className="muted">Tinjau hasil GPS Audit, keputusan Final Audit, dan temuan yang perlu diinvestigasi.</p></div>
            {gpsAudit && !finalAudit && <div className="page-heading-actions"><button className="button primary" disabled={!latestVideoBatchId || !aiReviewReady || finalAuditLoading} onClick={() => void handleRunFinalAudit()}>{finalAuditLoading ? "Menggabungkan audit..." : aiReviewReady ? "Jalankan Final Audit →" : "AI Review belum selesai"}</button></div>}
          </div>
          {error && <div className="notice error">{error}</div>}
          {success && <div className="notice success">{success}</div>}
          {storageWarning && <div className="notice warning">{storageWarning}</div>}
          {!gpsAudit ? (
            <div className="section-card empty-state">
              <div className="empty-icon">◷</div>
              <h2>GPS Audit Engine siap dijalankan</h2>
              <p>Import GPS Track dan Customer Master terlebih dahulu. Engine menggunakan seluruh titik berurutan, bukan placemark Geo Tracker, untuk mendeteksi pemberhentian.</p>
              <button className="button primary" onClick={() => navigateSection("imports")}>Buka New Audit</button>
            </div>
          ) : (
            <>
              <div className="audit-meta-bar section-card">
                <div><span>Audit ID</span><strong>{activeAuditIdRef.current || "—"}</strong></div>
                <div><span>Periode tracking</span><strong>{gpsAudit.summary.startTime ?? "—"} → {gpsAudit.summary.endTime ?? "—"}</strong></div>
                <div><span>Sumber GPS</span><strong>{gpsAudit.source.gpsFilename}</strong></div>
                <div><span>Customer Master</span><strong>{gpsAudit.source.customerFilename}</strong></div>
                <div><span>LEN ID</span><strong>{gpsAudit.source.lenId || "Belum dibuat"}</strong></div>
              </div>
              <div className="stats-grid audit-stats-grid">
                <Stat label="Pemberhentian utama" value={String(gpsAudit.summary.mainStopCount)} sub="Untuk pengukuran durasi KMZ" icon="◷" color="blue" />
                <Stat label="Kecocokan pelanggan" value={String(gpsAudit.summary.customerMatchStopCount)} sub="Di dalam geofence 50 m" icon="⌖" color="green" />
                <Stat label="Di luar area pelanggan" value={String(gpsAudit.summary.outsideCustomerAreaStopCount)} sub="Perlu pemeriksaan" icon="!" color="amber" />
                
              </div>
              <div className="section-card audit-summary-card">
                <div className="card-heading"><div><h3>Ringkasan GPS Audit</h3><p className="muted">Ringkasan hasil perhitungan deterministik v1.0</p></div><span className="status-pill green">Completed</span></div>
                <div className="audit-summary-grid">
                  <div><span>Total titik GPS</span><strong>{gpsAudit.summary.gpsPoints.toLocaleString("id-ID")}</strong></div>
                  <div><span>Jarak perjalanan</span><strong>{gpsAudit.summary.gpsPathDistanceKm.toLocaleString("id-ID")} km</strong></div>
                  <div><span>Durasi tracking</span><strong>{gpsAudit.summary.trackingDurationDisplay}</strong></div>
                  <div><span>Pelanggan master</span><strong>{gpsAudit.summary.customerCount} ({gpsAudit.summary.agentCount} agen / {gpsAudit.summary.storeCount} toko)</strong></div>
                  <div><span>Pemberhentian pabrik</span><strong>{gpsAudit.summary.factoryStopCount}</strong></div>
                  <div><span>Pelanggaran waktu</span><strong>{gpsAudit.summary.timeViolationCount}</strong></div>
                  <div><span>Durasi pemberhentian di luar area</span><strong>{formatAuditDuration(gpsAudit.summary.outsideStopDurationTotalSeconds)}</strong></div>
                  <div><span>Median interval GPS</span><strong>{gpsAudit.gpsQuality.medianIntervalSeconds ?? "—"} detik</strong></div>
                </div>
              </div>
              <div className="section-card audit-table-card">
                <details className="audit-collapsible">
                  <summary>
                    <span><strong>Semua pemberhentian utama</strong><small>Urut sesuai waktu kejadian. Klik koordinat untuk membuka Google Maps.</small></span>
                    <span className="audit-collapse-count">{gpsAudit.stops.length} pemberhentian <b aria-hidden="true">⌄</b></span>
                  </summary>
                  <div className="audit-table-wrap">
                    <table className="audit-table">
                      <thead><tr><th>Pemberhentian</th><th>Waktu</th><th>Durasi</th><th>Lokasi</th><th>Kepatuhan</th><th>Tingkat keyakinan</th></tr></thead>
                      <tbody>
                        {gpsAudit.stops.map((stop) => <AuditStopRow key={stop.stopId} stop={stop} />)}
                        {gpsAudit.stops.length === 0 && <tr><td colSpan={6} className="audit-empty-cell">Tidak ada pemberhentian utama yang memenuhi ambang durasi.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </details>
              </div>
              <div className="audit-footer-actions"><button className="button secondary" onClick={() => navigateSection("imports")}>Kembali ke Import</button><button className="button primary" onClick={() => downloadJson("gps-audit.json", gpsAudit)}>↓ Download gps-audit.json</button></div>
              {!latestVideoBatchId && <div className="section-card final-audit-empty"><strong>Video batch belum tersedia</strong><p>Upload ZIP video pada menu New Audit, selesaikan Video Processing dan AI Evidence Review, kemudian kembali ke sini untuk menggabungkan GPS dan video.</p><button className="button secondary small" onClick={() => navigateSection("imports")}>Buka New Audit</button></div>}
              {latestVideoBatchId && !finalAudit && <div className="section-card final-audit-empty"><strong>{aiReviewReady ? "Final Audit siap dijalankan" : "AI Evidence Review belum selesai"}</strong><p>Batch video terakhir: <b>{latestVideoBatchId}</b>. {aiReviewReady ? "Final Audit akan mencocokkan koordinat video ke Customer Master serta timestamp ke GPS stop." : "Selesaikan pemeriksaan visual seluruh video terlebih dahulu. Final Audit baru dapat dijalankan setelah tidak ada video yang belum direview."}</p>{aiReviewReady ? <button className="button primary small" disabled={finalAuditLoading} onClick={() => void handleRunFinalAudit()}>{finalAuditLoading ? "Menggabungkan audit..." : "Jalankan Final Audit"}</button> : <button className="button secondary small" onClick={() => { navigateSection("imports"); setWorkflowStep("review"); }}>Lanjutkan AI Review →</button>}</div>}
              {finalAudit && <div className="section-card final-audit-card">
                <div className="card-heading"><div><h3>Final Audit Result</h3><p className="muted">GPS location matching + hasil video reviewer.</p></div><div className="batch-actions"><span className={`status-pill ${activeInvestigationPending === 0 ? "green" : "amber"}`}>{activeInvestigationPending === 0 ? "Completed" : "In Progress"}</span>{latestVideoBatchId && <button className="button danger small" disabled={activeInvestigationPending !== 0 || !activeAuditIdRef.current} onClick={async () => { if (!window.confirm("Hapus video asli dan frame evidence? Hasil analisis dan laporan tetap disimpan.")) return; try { const response = await fetch(`/api/videos/batches/${encodeURIComponent(latestVideoBatchId)}/evidence`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auditId: activeAuditIdRef.current, actorName: "Operator" }) }); const payload = await response.json().catch(() => null); if (!response.ok) throw new Error(payload?.message || "Gagal menghapus evidence."); setSuccess("Evidence berhasil dihapus. Hasil analisis dan laporan tetap tersimpan."); void refreshAuditHistory(historySearch); } catch (error) { setError(error instanceof Error ? error.message : "Gagal menghapus evidence."); } }}>Hapus Evidence</button>}</div></div>
                <div className="final-audit-identity-grid">
                  <div><span>Nama Sales</span><strong>{salesName || "—"}</strong></div>
                  <div><span>LEN</span><strong>{lenName || "—"}</strong></div>
                  <div><span>Kendaraan</span><strong>{vehicleName || "—"}</strong></div>
                  <div><span>Nama Sopir</span><strong>{driverName || "—"}</strong></div>
                  <div><span>Tanggal audit</span><strong>{gpsAudit?.summary?.date || "—"}</strong></div>
                  <div><span>Audit ID</span><strong>{activeAuditIdRef.current || gpsAudit?.auditId || "—"}</strong></div>
                </div>
                {finalAudit.mode === "SIMULATION" && <div className="batch-model-notice"><strong>SIMULATION MODE</strong><p>Hasil reviewer masih Mock AI. Final status sengaja dikunci REVIEW dan belum boleh dipakai sebagai keputusan audit operasional.</p></div>}
                {finalAudit.scopeCompatibility && <div className={`scope-compatibility ${finalAudit.scopeCompatibility.status === "MATCH" ? "match" : finalAudit.scopeCompatibility.status === "MISMATCH" ? "mismatch" : "unverified"}`}>
                  <div className="scope-compatibility-heading"><strong>Kesamaan sumber GPS & video</strong><span className={`status-pill ${finalAudit.scopeCompatibility.status === "MATCH" ? "green" : finalAudit.scopeCompatibility.status === "MISMATCH" ? "red" : "amber"}`}>{finalAudit.scopeCompatibility.status}</span></div>
                  <div className="scope-meta-grid">
                    <div><span>Tanggal GPS</span><strong>{finalAudit.scopeCompatibility.gpsDate ?? "Tidak tersedia"}</strong></div>
                    <div><span>Tanggal video</span><strong>{(finalAudit.scopeCompatibility.videoDates ?? []).join(", ") || "Tidak tersedia"}</strong></div>
                    <div><span>Identitas audit GPS</span><strong>{finalAudit.scopeCompatibility.gpsLenId ?? "Belum dibuat"}</strong></div>
                    <div><span>Identitas audit video (efektif)</span><strong>{finalAudit.scopeCompatibility.videoLenId ?? "Belum dibuat"}</strong></div>
                  </div>
                  <p>{finalAudit.scopeCompatibility.reason}</p>
                  {!finalAudit.scopeCompatibility.canLink && <small>Pencocokan customer, GPS stop, dan hitungan stop tanpa video ditahan. Ini mencegah data dari hari/LEN berbeda dianggap satu audit.</small>}
                </div>}
                <div className="audit-summary-grid">
                  <div><span>Total video</span><strong>{finalAudit.summary?.totalVideos ?? 0}</strong></div>
                  <div><span>Customer linked</span><strong>{finalAudit.summary?.customerLinkedVideos ?? 0}</strong></div>
                  <div><span>GPS stop linked</span><strong>{finalAudit.summary?.gpsStopLinkedVideos ?? 0}</strong></div>
                  <div><span>Valid</span><strong>{finalAudit.summary?.valid ?? 0}</strong></div>
                  <div><span>Invalid</span><strong>{finalAudit.summary?.invalid ?? 0}</strong></div>
                  <div><span>Review</span><strong>{finalAudit.summary?.review ?? 0}</strong></div>
                  <div><span>Stop tanpa video</span><strong>{finalAudit.scopeCompatibility?.canLink ? finalAudit.summary?.customerStopsWithoutVideo ?? 0 : "Tidak dihitung"}</strong></div>
                  <div><span>Reviewer</span><strong>{finalAudit.reviewer?.provider ?? "—"}</strong></div>
                </div>
                <details className="audit-collapsible final-video-collapsible">
                  <summary>
                    <span><strong>Hasil video audit</strong><small>Rincian pencocokan pelanggan, GPS, pemeriksaan visual, dan keputusan akhir.</small></span>
                    <span className="audit-collapse-count">{(finalAudit.videos ?? []).length} video <b aria-hidden="true">⌄</b></span>
                  </summary>
                <div className="audit-table-wrap">
                  <table className="audit-table">
                    <thead><tr><th>Video</th><th>Pelanggan</th><th>Jarak</th><th>Pemberhentian GPS</th><th>Visual</th><th>Hasil akhir</th></tr></thead>
                    <tbody>
                      {(finalAudit.videos ?? []).map((item: Record<string, any>) => <tr key={item.videoId}>
                        <td><strong>{item.videoId}</strong><small>{item.filename}</small></td>
                        <td><strong>{item.customerMatch?.customerCode ? formatCustomerId(item.customerMatch.customerCode, item.customerMatch.customerType) : "Belum match"}</strong><small>{item.customerMatch?.customerName ?? (item.customerMatch?.nearestCustomerCandidate ? `Kandidat terdekat: ${formatCustomerId(item.customerMatch.nearestCustomerCandidate.customerCode, item.customerMatch.nearestCustomerCandidate.customerType)} (bukan match)` : item.customerMatch?.reason ?? "Belum cocok")}</small></td>
                        <td>{item.customerMatch?.distanceMeters == null ? "—" : `${item.customerMatch.distanceMeters} m`}<small>Lokasi: {item.locationCheck?.status ?? item.customerMatch?.status}</small><small>{item.coordinateQuality?.status === "REVIEW" ? "Kualitas koordinat: REVIEW" : item.coordinateQuality?.status === "NOT_EVALUATED" ? "Koordinat belum dievaluasi" : ""}</small></td>
                        <td><strong>{item.gpsStopMatch?.stopId ?? (item.gpsStopMatch?.source === "VIDEO_LOCATION" ? "Video Location" : "—")}</strong><small>{item.gpsStopMatch?.status}{item.gpsStopMatch?.source === "VIDEO_LOCATION" ? " · tanpa KMZ stop" : ""}</small></td>
                        <td><small>P:{item.visualChecks?.poster?.status ?? "—"} · H:{item.visualChecks?.human?.status ?? "—"} · T:{item.visualChecks?.shop?.status ?? "—"}</small></td>
                        <td><span className={`status-pill ${item.finalStatus === "VALID" ? "green" : item.finalStatus === "INVALID" ? "red" : "amber"}`}>{item.finalStatus}</span><div className="video-relink-controls"><button className="button secondary tiny" type="button" disabled={relinkBusyVideoId === String(item.videoId)} onClick={() => { setRelinkModalVideo(item); setRelinkSearch(""); setRelinkSelections((current) => ({ ...current, [String(item.videoId)]: "" })); }}>Ubah pelanggan</button></div>{item.manualCustomerAssignment && <small className="manual-relink-note">Relasi dikoreksi manual · {item.manualCustomerAssignment.reason}</small>}</td>
                      </tr>)}
                      {(!finalAudit.videos || finalAudit.videos.length === 0) && <tr><td colSpan={6} className="audit-empty-cell">Belum ada hasil video untuk digabungkan.</td></tr>}
                    </tbody>
                  </table>
                </div>
                </details>
                {relinkModalVideo && <div className="reuse-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRelinkModalVideo(null); }}>
                  <section className="reuse-modal customer-relink-modal" role="dialog" aria-modal="true" aria-labelledby="relink-modal-title">
                    <header className="reuse-modal-header">
                      <div><h3 id="relink-modal-title">Ubah relasi pelanggan</h3><p>Pilih pelanggan tujuan untuk video {String(relinkModalVideo.videoId)}.</p></div>
                      <button className="icon-button" type="button" aria-label="Tutup" onClick={() => setRelinkModalVideo(null)}>×</button>
                    </header>
                    <div className="reuse-modal-search"><input value={relinkSearch} placeholder="Cari kode, nama, atau tipe pelanggan..." onChange={(event) => setRelinkSearch(event.target.value)} /></div>
                    <div className="reuse-modal-list customer-relink-list">
                      {(gpsAudit?.customers ?? []).filter((customer) => {
                        const query = relinkSearch.trim().toLowerCase();
                        return !query || `${customer.code} ${customer.type} ${customer.name}`.toLowerCase().includes(query);
                      }).map((customer) => {
                        const key = `${customer.code}::${customer.type}`;
                        const selected = relinkSelections[String(relinkModalVideo.videoId)] === key;
                        return <button className={`customer-relink-option ${selected ? "is-selected" : ""}`} type="button" key={key} onClick={() => setRelinkSelections((current) => ({ ...current, [String(relinkModalVideo.videoId)]: key }))}>
                          <span><strong>{formatCustomerId(customer.code, customer.type)}</strong><small>{customer.name}</small></span>
                          <span className="customer-relink-type">{customer.type === "A" ? "Agen" : customer.type === "T" ? "Toko" : customer.type}</span>
                          {selected && <span aria-label="Dipilih">✓</span>}
                        </button>;
                      })}
                      {(gpsAudit?.customers ?? []).filter((customer) => {
                        const query = relinkSearch.trim().toLowerCase();
                        return !query || `${customer.code} ${customer.type} ${customer.name}`.toLowerCase().includes(query);
                      }).length === 0 && <p className="muted">Tidak ada pelanggan yang cocok dengan pencarian.</p>}
                    </div>
                    <footer className="reuse-modal-footer">
                      <span>{(gpsAudit?.customers ?? []).length} pelanggan tersedia</span>
                      <button className="button primary small" type="button" disabled={!relinkSelections[String(relinkModalVideo.videoId)] || Boolean(relinkBusyVideoId)} onClick={() => void handleRelinkVideo(relinkModalVideo)}>{relinkBusyVideoId === String(relinkModalVideo.videoId) ? "Menyimpan..." : "Terapkan perubahan"}</button>
                    </footer>
                  </section>
                </div>}
                {Array.isArray(finalAudit.limitations) && finalAudit.limitations.map((item: string, index: number) => <p className="batch-footnote" key={index}>• {item}</p>)}
                
              </div>}
              <div className="audit-footer-actions"><button className="button secondary" onClick={() => setAuditMapModalOpen(true)}>⌖ Lihat Peta Audit</button><button className="button primary" onClick={() => navigateSection("investigation")}>Buka Investigasi Temuan →</button></div>
            </>
          )}
        </>
      );
    }

    if (section === "reviewQueue" || section === "investigation") {
      if (!activeAuditIdRef.current) {
        return <div className="page-heading"><div><p className="eyebrow">HUMAN-IN-THE-LOOP</p><h1>Investigasi Temuan</h1><p className="muted">Pilih audit dari Audit History atau mulai audit baru untuk melihat temuan.</p></div><button className="button primary" onClick={() => navigateSection("imports")}>＋ Mulai audit baru</button></div>;
      }
      if (!authUser) {
        return <div className="page-heading"><div><p className="eyebrow">HUMAN-IN-THE-LOOP</p><h1>Investigasi Temuan</h1><p className="muted">Login sebagai Supervisor atau Admin untuk mengoreksi hasil sistem. Auditor dapat melihat temuan.</p></div><span className="muted">Silakan login untuk melanjutkan.</span></div>;
      }
      const handleOverrideSaved = async (row: import("./lib/api").ReviewCaseRecord) => {
        const current = finalAudit;
        if (!current || !Array.isArray(current.videos)) return;
        const videos = current.videos.map((video: Record<string, any>) => {
          if (String(video.videoId) !== row.subjectId) return video;
          const overrides = row.manualOverrides ?? {};
          const systemResults = {
            poster: video.visualChecks?.poster?.finding?.status ?? video.visualChecks?.poster?.status ?? video.review?.findings?.poster?.status,
            human: video.visualChecks?.human?.finding?.status ?? video.visualChecks?.human?.status ?? video.review?.findings?.human?.status,
            shop: video.visualChecks?.shop?.finding?.status ?? video.visualChecks?.shop?.status ?? video.review?.findings?.shop?.status,
            customerMatch: video.customerMatch?.status,
          };
          const effectiveResults = Object.fromEntries(Object.entries(systemResults).map(([key, value]) => [key, overrides[key] ?? value]));
          const manualCustomer = overrides.manualCustomerMatch;
          const customerMatch = manualCustomer?.customerCode && (overrides.customerMatch === "PASS" || overrides.decision === "VALID")
            ? { ...(video.customerMatch ?? {}), status: "PASS", customerCode: manualCustomer.customerCode, customerType: manualCustomer.customerType, customerName: manualCustomer.customerName, source: "MANUAL" }
            : overrides.customerMatch === "FAIL"
              ? { ...(video.customerMatch ?? {}), status: "FAIL" }
              : video.customerMatch;
          const statuses = Object.values(effectiveResults).map((value) => String(value ?? "REVIEW").toUpperCase());
          const durationExceeded = video.gpsStopMatch?.stopCompliance === "TIME_EXCEEDED";
          const finalStatus = overrides.decision === "VALID" || overrides.decision === "INVALID"
            ? overrides.decision
            : statuses.includes("FAIL") ? "INVALID" : durationExceeded ? "REVIEW" : statuses.every((value) => value === "PASS") ? "VALID" : "REVIEW";
          return { ...video, customerMatch, manualVerification: { overrides, decision: overrides.decision, notes: row.manualOverrideNotes, reviewer: row.reviewer, decidedAt: row.decidedAt }, effectiveResults, finalStatus, finalReason: `Keputusan akhir supervisor: ${finalStatus}${row.manualOverrideNotes ? `. Alasan: ${row.manualOverrideNotes}` : "."}` };
        });
        const summary = { ...(current.summary ?? {}), valid: videos.filter((v: any) => v.finalStatus === "VALID").length, invalid: videos.filter((v: any) => v.finalStatus === "INVALID").length, review: videos.filter((v: any) => v.finalStatus === "REVIEW").length };
        const decision: "REVIEW" | "INVALID" | "VALID" = summary.review > 0 ? "REVIEW" : summary.invalid > 0 ? "INVALID" : "VALID";
        const updated = { ...current, videos, summary, decision };
        setFinalAudit(updated);
        const auditId = activeAuditIdRef.current;
        if (auditId) {
          try {
            await saveAuditArtifact(auditId, "final-audit", "final-audit.json", updated);
            await updateAuditQuietly(auditId, { decision: updated.decision, finalSummary: updated.summary ?? {} });
            setStorageWarning(null);
          } catch (cause) {
            setStorageWarning(`Koreksi tersimpan, tetapi Final Audit Report gagal diperbarui: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
      };
      const handleDecisionSaved = async () => {
        const auditId = activeAuditIdRef.current;
        if (!auditId) return;
        try {
          const fetchAllCases = async (options: { status?: string; includeInactive?: boolean }) => {
            const all: import("./lib/api").ReviewCaseRecord[] = [];
            let offset = 0;
            while (true) {
              const page = await listReviewCases({ auditId, ...options, limit: 200, offset });
              all.push(...page);
              if (page.length < 200) break;
              offset += page.length;
            }
            return all;
          };
          const [open, evidence, allCases] = await Promise.all([
            fetchAllCases({ status: "OPEN" }),
            fetchAllCases({ status: "NEEDS_EVIDENCE" }),
            fetchAllCases({ includeInactive: true }),
          ]);
          const pendingCount = open.length + evidence.length;
          setActiveInvestigationPending(pendingCount);
          // Completing all investigation cases does NOT publish/finalize the audit.
          // The audit remains editable until the supervisor explicitly presses
          // "Terbitkan Final Audit". Only update its current decision summary here.
          if (pendingCount === 0 && finalAudit?.scopeCompatibility?.status === "MATCH" && finalAudit?.mode !== "SIMULATION") {
            const hasViolation = allCases.some((item) =>
              item.humanDecision === "CONFIRMED_VIOLATION" || item.manualOverrides?.decision === "INVALID",
            ) || (Array.isArray(finalAudit?.videos) && finalAudit.videos.some((video: Record<string, any>) => video.finalStatus === "INVALID"));
            const finalDecision = hasViolation ? "INVALID" : "VALID";
            await updateAuditQuietly(auditId, { decision: finalDecision, finalSummary: { ...(finalAudit.summary ?? {}), investigationCompleted: true, confirmedViolations: allCases.filter((item) => item.humanDecision === "CONFIRMED_VIOLATION" || item.manualOverrides?.decision === "INVALID").length } });
          }
        } catch { /* keep the last confirmed investigation state visible */ }
      };
      const handleFindingIgnored = async (row: import("./lib/api").ReviewCaseRecord) => {
        if (row.subjectType !== "VIDEO" || !finalAudit || !Array.isArray(finalAudit.videos)) return;
        const videos = finalAudit.videos.filter((item: Record<string, any>) => String(item.videoId) !== row.subjectId);
        const summary = { ...(finalAudit.summary ?? {}), totalVideos: videos.length, valid: videos.filter((v: any) => v.finalStatus === "VALID").length, invalid: videos.filter((v: any) => v.finalStatus === "INVALID").length, review: videos.filter((v: any) => v.finalStatus === "REVIEW").length, ignored: Number(finalAudit.summary?.ignored ?? 0) + 1 };
        const decision: "REVIEW" | "INVALID" | "VALID" = summary.review > 0 ? "REVIEW" : summary.invalid > 0 ? "INVALID" : "VALID";
        const updated = { ...finalAudit, videos, summary, decision };
        setFinalAudit(updated);
        const auditId = activeAuditIdRef.current;
        if (auditId) {
          await saveAuditArtifact(auditId, "final-audit", "final-audit.json", updated);
          await updateAuditQuietly(auditId, { decision: updated.decision, finalSummary: summary });
        }
      };
      return <ReviewQueue user={authUser} auditId={activeAuditIdRef.current} auditStatus={auditHistory.find((item) => item.auditId === activeAuditIdRef.current)?.status ?? null} gpsAudit={gpsAudit} finalAudit={finalAudit} focusVideoId={focusVideoId} focusCoordinate={focusCoordinate} focusGpsGap={focusGpsGap} onIgnored={handleFindingIgnored} onOverrideSaved={handleOverrideSaved} onDecisionSaved={handleDecisionSaved} onAuditFinalized={(record) => { setAuditHistory((current) => [record, ...current.filter((item) => item.auditId !== record.auditId)]); void refreshAuditHistory(historySearch); }} onOpenMap={(videoId, coordinate, gpsGap) => { setFocusVideoId(gpsGap ? null : (videoId || null)); setFocusCoordinate(coordinate ?? null); setFocusGpsGap(gpsGap ?? null); }} />;
    }

    if (section === "history") {
      const pageCount = Math.max(1, Math.ceil(historyTotal / historyPageSize));
      const startRecord = historyTotal === 0 ? 0 : (historyPage - 1) * historyPageSize + 1;
      const endRecord = Math.min(historyPage * historyPageSize, historyTotal);
      const activeFilters = Boolean(historyWorkflowStatus || historyDecision || historyLen || historySales || historyDateFrom || historyDateTo || historySearch);
      const decisionLabel = (decision: AuditRunRecord["decision"]) => decision === "VALID" ? "PASS" : decision === "INVALID" ? "FAIL" : decision === "REVIEW" ? "REVIEW" : "—";
      const resultClass = (decision: AuditRunRecord["decision"]) => decision === "VALID" ? "green" : decision === "INVALID" ? "red" : decision === "REVIEW" ? "amber" : "muted";
      const sortMark = (column: string) => historySortBy === column ? (historySortOrder === "asc" ? " ↑" : " ↓") : "";
      return (
        <>
          <div className="page-heading history-page-heading">
            <div><p className="eyebrow">PERSISTENT AUDIT ARCHIVE</p><h1>Audit History</h1><p className="muted">Cari, filter, urutkan, dan buka kembali audit sebelumnya.</p></div>
            <div className="history-heading-actions"><button className="button secondary" onClick={() => void refreshAuditHistory()} disabled={historyLoading}>{historyLoading ? "Memuat..." : "↻ Refresh"}</button><button className="button primary" onClick={startNewAudit}>＋ New Audit</button></div>
          </div>
          {storageWarning && <div className="notice warning">{storageWarning}</div>}
          <div className="history-filter-panel section-card">
            <div className="history-toolbar">
              <label className="history-search"><span>⌕</span><input value={historySearch} onChange={(event) => { setHistorySearch(event.target.value); setHistoryPage(1); }} placeholder="Cari Audit ID, sales, LEN, kendaraan, atau nama file..." /></label>
              <div className="history-count"><strong>{historyTotal.toLocaleString("id-ID")}</strong><span>total audit</span></div>
            </div>
            <div className="history-filters">
              <label><span>Status</span><select value={historyWorkflowStatus} onChange={(event) => { setHistoryWorkflowStatus(event.target.value); setHistoryPage(1); }}><option value="">Semua status</option><option value="IN_PROGRESS">In Progress</option><option value="COMPLETED">Completed</option></select></label>
              <label><span>Hasil audit</span><select value={historyDecision} onChange={(event) => { setHistoryDecision(event.target.value); setHistoryPage(1); }}><option value="">Semua hasil</option><option value="VALID">PASS</option><option value="REVIEW">REVIEW</option><option value="INVALID">FAIL</option></select></label>
              <label><span>LEN</span><select value={historyLen} onChange={(event) => { setHistoryLen(event.target.value); setHistoryPage(1); }}><option value="">Semua LEN</option>{historyFacets.lens.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
              <label><span>Sales</span><select value={historySales} onChange={(event) => { setHistorySales(event.target.value); setHistoryPage(1); }}><option value="">Semua sales</option>{historyFacets.sales.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
              <label><span>Periode</span><select value={historyDatePreset} onChange={(event) => applyHistoryDatePreset(event.target.value)}><option value="CUSTOM">Custom range</option><option value="TODAY">Today</option><option value="YESTERDAY">Yesterday</option><option value="LAST_7_DAYS">Last 7 days</option><option value="LAST_30_DAYS">Last 30 days</option></select></label>
              <label><span>Dari tanggal</span><input type="date" value={historyDateFrom} max={historyDateTo || undefined} onChange={(event) => { setHistoryDateFrom(event.target.value); setHistoryDatePreset("CUSTOM"); setHistoryPage(1); }} /></label>
              <label><span>Sampai tanggal</span><input type="date" value={historyDateTo} min={historyDateFrom || undefined} onChange={(event) => { setHistoryDateTo(event.target.value); setHistoryDatePreset("CUSTOM"); setHistoryPage(1); }} /></label>
              <button className="button secondary small" onClick={resetHistoryFilters} disabled={!activeFilters}>Reset filter</button>
            </div>
          </div>
          {historyLoading && auditHistory.length === 0 ? <div className="section-card empty-state"><p>Memuat histori audit...</p></div> : auditHistory.length === 0 ? (
            <div className="section-card empty-state"><div className="empty-icon">▤</div><h2>{activeFilters ? "Audit tidak ditemukan" : "Belum ada histori audit"}</h2><p>{activeFilters ? "Tidak ada audit yang sesuai dengan pencarian atau filter ini." : "Setelah data berhasil diimpor, audit akan disimpan di sini dan bisa dibuka kembali."}</p>{!activeFilters && <button className="button primary" onClick={startNewAudit}>Mulai audit pertama</button>}</div>
          ) : (
            <div className="history-table-wrap section-card">
              <table className="history-table"><thead><tr>
                <th><button onClick={() => toggleHistorySort("date")}>Tanggal{sortMark("date")}</button></th>
                <th><button onClick={() => toggleHistorySort("sales")}>Sales{sortMark("sales")}</button></th>
                <th><button onClick={() => toggleHistorySort("len")}>LEN{sortMark("len")}</button></th>
                <th>Kendaraan</th><th><button onClick={() => toggleHistorySort("status")}>Status{sortMark("status")}</button></th><th><button onClick={() => toggleHistorySort("result")}>Hasil{sortMark("result")}</button></th><th>GPS Stops</th><th>Customers</th><th>Videos</th><th></th>
              </tr></thead><tbody>{auditHistory.map((item) => <tr key={item.auditId} onClick={() => void handleOpenAudit(item.auditId)}>
                <td><strong>{item.auditDate || "—"}</strong><small>{item.auditId}</small></td>
                <td>{item.salesName || "—"}</td><td>{item.lenName || item.lenId || "—"}</td><td>{item.vehicleName || "—"}</td>
                <td><span className={`status-pill ${historyProgress[item.auditId] ? "green" : "amber"}`}>{historyProgress[item.auditId] ? "Completed" : "In Progress"}</span></td>
                <td><span className={`status-pill ${resultClass(item.decision)}`}>{decisionLabel(item.decision)}</span></td>
                <td>{item.gpsSummary?.mainStopCount != null ? String(item.gpsSummary.mainStopCount) : "—"}</td>
                <td>{item.gpsSummary?.customerCount != null ? String(item.gpsSummary.customerCount) : "—"}</td>
                <td>{item.finalSummary?.totalVideos != null ? String(item.finalSummary.totalVideos) : "—"}</td>
                <td><button className="button secondary small" disabled={openingAuditId === item.auditId} onClick={(event) => { event.stopPropagation(); void handleOpenAudit(item.auditId); }}>{openingAuditId === item.auditId ? "Membuka..." : "Buka →"}</button></td>
              </tr>)}</tbody></table>
              <div className="history-pagination"><span>Showing <strong>{startRecord.toLocaleString("id-ID")}–{endRecord.toLocaleString("id-ID")}</strong> of <strong>{historyTotal.toLocaleString("id-ID")}</strong> audits</span><div className="history-page-controls"><label>Rows <select value={historyPageSize} onChange={(event) => { setHistoryPageSize(Number(event.target.value)); setHistoryPage(1); }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label><button className="button secondary small" disabled={historyPage <= 1 || historyLoading} onClick={() => navigateHistoryPage(historyPage - 1)}>Previous</button><span>Page {historyPage} of {pageCount}</span><button className="button secondary small" disabled={historyPage >= pageCount || historyLoading} onClick={() => navigateHistoryPage(historyPage + 1)}>Next</button></div></div>
            </div>
          )}
        </>
      );
    }

    if (section === "map") {
      return (
        <>
          <div className="page-heading"><div><p className="eyebrow">GEOSPATIAL INVESTIGATION</p><h1>Map & Visit Investigation</h1><p className="muted">Bandingkan koordinat resmi pelanggan dengan lokasi aktual yang terbaca dari video, beserta jalur GPS dan bukti pencocokannya.</p></div><button className="button secondary" onClick={() => navigateSection("audit")}>Kembali ke hasil audit →</button></div>
          <MapViewer gpsAudit={gpsAudit} finalAudit={finalAudit} focusVideoId={focusVideoId} focusCoordinate={focusCoordinate} focusGpsGap={focusGpsGap} />
        </>
      );
    }

    if (section === "report") {
      return <AuditReport auditId={activeAuditIdRef.current} gpsAudit={gpsAudit} finalAudit={finalAudit} auditRun={auditHistory.find((item) => item.auditId === activeAuditIdRef.current) ?? { salesName, lenName, lenId: gpsLenId, vehicleName, driverName, auditDate: gpsAudit?.summary?.date ?? null }} />;
    }

    if (section === "settings") {
      return (
        <>
          <div className="page-heading"><div><p className="eyebrow">CONFIGURATION</p><h1>Settings</h1><p className="muted">Parameter dasar sistem audit.</p></div></div>
          <div className="section-card settings-list">
            <Setting label="Customer geofence" value="50 meter" />
            <Setting label="Factory geofence" value="100 meter" />
            <Setting label="Factory coordinates" value="-7.579127, 111.904962" />
            <Setting label="Agent types" value="A · S · WS" />
            <Setting label="Agent maximum stop" value="15 menit" />
            <Setting label="Store maximum stop" value="10 menit" />
          </div>
          <UserManagement user={authUser} />
        </>
      );
    }

    return (
      <>
        <div className="page-heading">
          <div><p className="eyebrow">SALES OPERATIONS INTELLIGENCE</p><h1>Overview</h1><p className="muted">Ringkasan workspace GPS dan video sales audit.</p></div>
          <button className="button primary" onClick={startNewAudit}>＋ New audit</button>
        </div>
        {storageWarning && <div className="notice warning">{storageWarning}</div>}
        <div className="hero-card">
          <div className="hero-content">
            <span className="hero-label">BUANA AUDIT WORKSPACE</span>
            <h2>GPS & Video Sales Audit</h2>
            <p>Satukan perjalanan sales, lokasi pelanggan, dan bukti kunjungan dalam satu alur audit yang dapat ditelusuri.</p>
            <button className="button light" onClick={startNewAudit}>Mulai audit baru <span>→</span></button>
          </div>
          <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit orbit-three"/><div className="orbit-core">PB</div><span className="orbit-dot dot-one"/><span className="orbit-dot dot-two"/><span className="orbit-dot dot-three"/></div>
        </div>
        <div className="stats-grid">
          <Stat label="GPS points imported" value={importedPointCount ? importedPointCount.toLocaleString("id-ID") : "—"} sub={imports.gps ? "KMZ berhasil diproses" : "Belum ada data"} icon="⌁" color="blue" />
          <Stat label="Customers loaded" value={importedCustomerCount ? importedCustomerCount.toLocaleString("id-ID") : "—"} sub={imports.customers ? "Customer Master tersedia" : "Belum ada data"} icon="⌖" color="violet" />
          <Stat label="Audit runs" value={String(auditHistory.length)} sub="Tersimpan di Audit History" icon="◷" color="amber" />
          <Stat label="Video validations" value={finalAudit ? String(finalAudit.summary?.totalVideos ?? 0) : latestVideoBatchId ? "Batch siap" : "0"} sub={finalAudit ? `${finalAudit.summary?.review ?? 0} perlu review` : latestVideoBatchId ? "Menunggu Final Audit" : "Belum ada batch"} icon="▷" color="green" />
        </div>
        <div className="content-grid">
          <div className="section-card workflow-card">
            <div className="card-heading"><div><h3>Audit workflow</h3><p className="muted">Tahapan pemrosesan data</p></div><span className={`status-pill ${finalAudit ? "green" : isReady ? "amber" : "gray"}`}>{finalAudit ? "Audit generated" : isReady ? "In progress" : "Not started"}</span></div>
            <div className="workflow-list">
              <WorkflowStep number="01" title="Persiapan Data" detail="Upload KMZ dan Customer Master XLSX" done={isReady} active={!isReady} />
              <WorkflowStep number="02" title="GPS Audit" detail="Stop detection dan pencocokan pelanggan" done={Boolean(gpsAudit)} active={isReady && !gpsAudit} />
              <WorkflowStep number="03" title="Video Processing" detail="Upload ZIP, metadata, OCR dan Computer Vision" done={videoProcessingReady} active={Boolean(gpsAudit) && !videoProcessingReady} />
              <WorkflowStep number="04" title="AI Evidence Review" detail="Pemeriksaan frame bukti visual" done={aiReviewReady} active={videoProcessingReady && !aiReviewReady} />
              <WorkflowStep number="05" title="Final Audit & Investigation" detail="Keputusan akhir dan investigasi peta" done={Boolean(finalAudit)} active={aiReviewReady && !finalAudit} />
            </div>
          </div>
          <div className="section-card quick-card">
            <div className="card-heading"><div><h3>Quick actions</h3><p className="muted">Akses pekerjaan utama</p></div></div>
            <button className="quick-action" onClick={startNewAudit}><span className="quick-icon blue-bg">⇧</span><span><strong>Buat Audit Baru</strong><small>Persiapan data GPS dan pelanggan</small></span><b>→</b></button>
            <button className="quick-action" onClick={() => navigateSection("history")}><span className="quick-icon violet-bg">▤</span><span><strong>Audit History</strong><small>Buka kembali audit sebelumnya</small></span><b>→</b></button>
            <button className="quick-action" onClick={() => navigateSection("audit")}><span className="quick-icon violet-bg">◷</span><span><strong>Audit results</strong><small>Lihat ringkasan dan temuan audit</small></span><b>→</b></button>
            <button className="quick-action" onClick={() => navigateSection("investigation")}><span className="quick-icon amber-bg">◎</span><span><strong>Visit Investigation</strong><small>Telusuri timeline dan bukti kunjungan</small></span><b>→</b></button><button className="quick-action" onClick={() => navigateSection("investigation")}><span className="quick-icon green-bg">⌖</span><span><strong>Investigate on map</strong><small>Peta terintegrasi dengan daftar temuan</small></span><b>→</b></button>
          </div>
        </div>
      </>
    );
  }

  async function handleRelinkVideo(video: Record<string, any>) {
    if (!finalAudit || !gpsAudit || !activeAuditIdRef.current) return;
    const selectedKey = relinkSelections[String(video.videoId)] ?? "";
    const [code, type] = selectedKey.split("::");
    const customer = gpsAudit.customers.find((item) => item.code === code && item.type === type);
    if (!customer) { window.alert("Pilih pelanggan tujuan terlebih dahulu."); return; }
    const currentCode = String(video.customerMatch?.customerCode ?? "");
    const currentType = String(video.customerMatch?.customerType ?? "");
    if (currentCode === customer.code && currentType === customer.type) { window.alert("Video sudah terhubung dengan pelanggan tersebut."); return; }
    const reason = window.prompt("Alasan koreksi relasi video dengan pelanggan:");
    if (!reason?.trim()) return;
    setRelinkBusyVideoId(String(video.videoId));
    try {
      const updatedVideos = (finalAudit.videos ?? []).map((item: Record<string, any>) => {
        if (String(item.videoId) !== String(video.videoId)) return item;
        const aiCustomerMatch = item.aiCustomerMatch ?? item.customerMatch ?? null;
        const history = Array.isArray(item.customerRelinkHistory) ? item.customerRelinkHistory : [];
        return {
          ...item,
          aiCustomerMatch,
          customerMatch: { ...(item.customerMatch ?? {}), status: "PASS", customerCode: customer.code, customerType: customer.type, customerName: customer.name, source: "MANUAL" },
          manualCustomerAssignment: { customerCode: customer.code, customerType: customer.type, customerName: customer.name, reason: reason.trim(), actor: authUser?.fullName ?? authUser?.username ?? "Pengguna", correctedAt: new Date().toISOString() },
          customerRelinkHistory: [...history, { from: { customerCode: currentCode || null, customerType: currentType || null, customerName: video.customerMatch?.customerName ?? null }, to: { customerCode: customer.code, customerType: customer.type, customerName: customer.name }, reason: reason.trim(), actor: authUser?.fullName ?? authUser?.username ?? "Pengguna", correctedAt: new Date().toISOString() }],
        };
      });
      const linkedCount = updatedVideos.filter((item: Record<string, any>) => item.customerMatch?.customerCode).length;
      const updated = { ...finalAudit, videos: updatedVideos, summary: { ...(finalAudit.summary ?? {}), customerLinkedVideos: linkedCount }, updatedAt: new Date().toISOString() };
      await saveAuditArtifact(activeAuditIdRef.current, "final-audit", "final-audit.json", updated);
      await appendAuditEvent(activeAuditIdRef.current, "VIDEO_CUSTOMER_RELINKED", `Relasi video ${video.videoId} dipindahkan ke ${customer.code}${customer.type} oleh ${authUser?.fullName ?? authUser?.username ?? "Pengguna"}.`, { videoId: video.videoId, fromCustomerCode: currentCode || null, fromCustomerType: currentType || null, toCustomerCode: customer.code, toCustomerType: customer.type, reason: reason.trim() });
      setFinalAudit(updated);
      setRelinkModalVideo(null);
      setSuccess(`Relasi ${video.videoId} berhasil dipindahkan ke ${customer.code}${customer.type}. Audit Result, Map, dan Report diperbarui.`);
    } catch (cause) {
      setError(`Koreksi relasi gagal disimpan: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally { setRelinkBusyVideoId(null); }
  }

  if (!authReady) return <div className="auth-screen"><div className="auth-card"><div className="brand-mark">B</div><p className="eyebrow">BUANA AUDIT SYSTEM</p><h1>Memeriksa sesi...</h1><p className="muted">Mohon tunggu sebentar.</p></div></div>;
  if (!authUser) return <div className="auth-screen"><form className="auth-card" onSubmit={(event) => void handleLogin(event)}><div className="brand-mark">B</div><p className="eyebrow">SECURE WORKSPACE ACCESS</p><h1>Selamat Datang</h1><p className="muted">Login untuk melanjutkan ke GPS & Video Sales Audit.</p>{loginError && <div className="notice error">{loginError}</div>}<label><span>Username</span><input value={loginUsername} onChange={(event) => setLoginUsername(event.target.value)} autoComplete="username" autoFocus required /></label><label><span>Password</span><input type="password" value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} autoComplete="current-password" required /></label><button className="button primary auth-submit" type="submit" disabled={loginBusy || !loginUsername || !loginPassword}>{loginBusy ? "Memverifikasi..." : "Login ke Aplikasi →"}</button><small className="auth-modal-help">Akun Admin awal menggunakan INITIAL_ADMIN_USERNAME dan INITIAL_ADMIN_PASSWORD pada file .env.</small></form></div>;

  return (
    <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <aside className={`sidebar ${sidebarCollapsed ? "is-collapsed" : ""}`} aria-label="Main navigation">
        <div className="sidebar-top-row">
          <div className="brand"><div className="brand-mark">B</div><div><strong>BUANA</strong><span>AUDIT SYSTEM</span></div></div>
          <button
            type="button"
            className="sidebar-collapse-button"
            onClick={() => setSidebarCollapsed((current) => !current)}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >{sidebarCollapsed ? "›" : "‹"}</button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="nav-list">
          {navItems.map((item) => <button key={item.id} title={sidebarCollapsed ? item.label : undefined} aria-label={item.label} className={`nav-item ${section === item.id ? "active" : ""}`} onClick={() => { if (item.id === "imports") startNewAudit(); else { navigateSection(item.id); setError(null); setSuccess(null); } if (window.matchMedia("(max-width: 760px)").matches) setSidebarCollapsed(true); }}><span className="nav-icon">{item.icon}</span><span className="nav-label">{item.label}</span>{item.id === "imports" && (imports.gps || imports.customers) && <i className="nav-dot"/>}</button>)}
        </nav>
        <div className="sidebar-bottom">
          <button title={sidebarCollapsed ? "Settings" : undefined} aria-label="Settings" className={`nav-item ${section === "settings" ? "active" : ""}`} onClick={() => { navigateSection("settings"); if (window.matchMedia("(max-width: 760px)").matches) setSidebarCollapsed(true); }}><span className="nav-icon">⚙</span><span className="nav-label">Settings</span></button>
          <div className="sidebar-footer"><div className="user-avatar">PB</div><div><strong>Putra Buana</strong><span>Audit workspace</span></div><span className="online-dot"/></div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>{activeTitle}</strong></div><div className="topbar-right">{import.meta.env.VITE_APP_ENV === "development" && <span className="environment development"><i/> Development</span>}<div className="profile-menu-wrap"><button type="button" className="profile-trigger" aria-expanded={profileMenuOpen} onClick={() => setProfileMenuOpen((value) => !value)}><span className="profile-avatar">{(authUser?.fullName || authUser?.username || "U").slice(0,1).toUpperCase()}</span><span className="profile-trigger-copy"><strong>{authUser?.fullName}</strong><small>{authUser?.role}</small></span><span className="profile-chevron">⌄</span></button>{profileMenuOpen && <><button className="profile-menu-dismiss" aria-label="Tutup menu profil" onClick={() => setProfileMenuOpen(false)} /><div className="profile-dropdown"><div className="profile-dropdown-identity"><strong>{authUser?.fullName}</strong><small>@{authUser?.username} · {authUser?.role}</small></div><button type="button" onClick={() => { setProfileMenuOpen(false); void handleLogout(); }}>↪ <span>Logout</span></button></div></>}</div></div></header>
        <div className="main-scroll">
          <div className="page-content">{renderContent()}</div>
          <footer className="page-footer"><span>BUANA AUDIT <i>•</i> v1.7.35</span><span>GPS & Video Sales Audit</span></footer>
        </div>
      </main>
      {auditMapModalOpen && <div className="audit-map-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuditMapModalOpen(false); }}><section className="audit-map-modal" role="dialog" aria-modal="true" aria-label="Peta Audit"><header><div><p className="eyebrow">GEOSPATIAL OVERVIEW</p><h2>Peta Audit</h2><p className="muted">Jelajahi rute GPS, lokasi pelanggan, GPS stop, dan lokasi aktual kunjungan.</p></div><button type="button" className="icon-button" onClick={() => setAuditMapModalOpen(false)} aria-label="Tutup peta">×</button></header><div className="audit-map-modal-body"><MapViewer gpsAudit={gpsAudit} finalAudit={finalAudit} /></div><footer><span className="muted">Gunakan scroll untuk zoom dan drag untuk menggeser peta.</span><button type="button" className="button secondary" onClick={() => { setAuditMapModalOpen(false); navigateSection("map"); }}>Buka Map Viewer penuh ↗</button></footer></section></div>}
    </div>
  );
}


function formatAuditDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  return hours > 0 ? `${hours}j ${String(minutes).padStart(2, "0")}m ${String(remaining).padStart(2, "0")}dtk` : minutes > 0 ? `${minutes}m ${String(remaining).padStart(2, "0")}dtk` : `${remaining}dtk`;
}

function formatClock(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}

function formatCustomerId(code?: string | null, type?: string | null): string {
  return `${code ?? ""}${type ?? ""}`.trim() || "—";
}

function AuditStopRow({ stop }: { stop: GpsAuditStop }) {
  const mapsUrl = `https://www.google.com/maps?q=${stop.center.latitude},${stop.center.longitude}`;
  const complianceClass = stop.stopCompliance === "COMPLIANT" || stop.stopCompliance === "EXEMPT_FACTORY"
    ? "green"
    : stop.stopCompliance === "OUTSIDE_ZONE" || stop.stopCompliance === "TIME_EXCEEDED" ? "red" : "amber";
  return (
    <tr>
      <td><strong>{stop.stopId}</strong><small>{stop.sampleCount} sampel</small></td>
      <td>{formatClock(stop.startTime)}–{formatClock(stop.endTime)}</td>
      <td><strong>{stop.durationDisplay}</strong></td>
      <td><strong>{stop.locationLabel}</strong><small><a href={mapsUrl} target="_blank" rel="noreferrer">{stop.center.latitude.toFixed(6)}, {stop.center.longitude.toFixed(6)} ↗</a></small></td>
      <td><span className={`status-pill ${complianceClass}`}>{stop.stopCompliance.replaceAll("_", " ")}</span></td>
      <td><span className={`confidence-pill ${stop.gpsConfidence.toLowerCase()}`}>{stop.gpsConfidence}</span></td>
    </tr>
  );
}

function ImportCard<T>({ number, title, description, accept, busy, inputRef, result, onSelect, onDownload, accent }: {
  number: string; title: string; description: string; accept: string; busy: boolean; inputRef: RefObject<HTMLInputElement | null>;
  result?: ImportResult<T>; onSelect: (file: File) => void; onDownload: () => void; accent: "blue" | "violet";
}) {
  const [dragging, setDragging] = useState(false);
  return (
    <div className={`section-card import-card ${result ? "has-result" : ""}`}>
      <div className="import-card-top"><span className={`number-badge ${accent}`}>{number}</span>{result && <span className="status-pill green">Imported</span>}</div>
      <div className="import-file-icon">{number === "01" ? "⌁" : "▤"}</div>
      <h2>{title}</h2><p>{description}</p>
      <div className={`drop-zone ${dragging ? "dragging" : ""}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) onSelect(file); }}>
        <input ref={inputRef} type="file" accept={accept} hidden onChange={(event) => onSelect(event.target.files?.[0] as File)} />
        <div className="upload-symbol">↑</div>
        <strong>{busy ? "Memproses file..." : "Drag & drop file di sini"}</strong>
        <span>atau</span>
        <button className="button secondary small" disabled={busy} onClick={() => inputRef.current?.click()}>{busy ? "Processing" : "Pilih file"}</button>
        <small>Format: {accept.replaceAll(",", " / ")}</small>
      </div>
      {result && <div className="import-result"><div><strong>{result.filename}</strong><span>{Object.entries(result.summary).map(([key, value]) => `${key}: ${typeof value === "number" ? value.toLocaleString("id-ID") : value}`).join(" · ")}</span></div><button className="download-button" onClick={onDownload}>↓ JSON</button></div>}
    </div>
  );
}

function Stat({ label, value, sub, icon, color }: { label: string; value: string; sub: string; icon: string; color: string }) {
  return <div className="section-card stat-card"><div className={`stat-icon ${color}`}>{icon}</div><span className="stat-label">{label}</span><strong>{value}</strong><small>{sub}</small></div>;
}

function WorkflowStep({ number, title, detail, done = false, active = false }: { number: string; title: string; detail: string; done?: boolean; active?: boolean }) {
  return <div className={`workflow-step ${done ? "done" : ""} ${active ? "active" : ""}`}><div className="step-marker">{done ? "✓" : number}</div><div><strong>{title}</strong><span>{detail}</span></div><small>{done ? "Completed" : active ? "Current" : "Upcoming"}</small></div>;
}

function Setting({ label, value }: { label: string; value: string }) {
  return <div className="setting-row"><span>{label}</span><strong>{value}</strong></div>;
}

export default App;
