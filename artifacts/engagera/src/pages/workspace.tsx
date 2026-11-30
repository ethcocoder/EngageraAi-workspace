import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AppLayout from "@/components/layout/AppLayout";
import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase";
import { useAuth } from "@/hooks/useAuth";
import { Activity, ArrowLeft, CheckCircle2, Download, FileArchive, FilePlus2, Folder, FolderOpen, FolderPlus, Loader2, Play, Plus, Square, Trash2, Upload, XCircle } from "lucide-react";

type WorkspaceItem = { id: number; parentId: number | null; kind: "folder" | "file" | "archive"; name: string; mimeType: string | null; sizeBytes: number; createdAt: string; updatedAt: string };
type WorkspaceRun = { id: string; title: string; prompt: string; status: "queued" | "running" | "completed" | "failed" | "cancelled"; selected_item_ids: number[]; result_item_id: number | null; created_at: string; updated_at: string };
type RunEvent = { id: number; event_type: "plan" | "status" | "tool" | "artifact" | "error"; message: string; metadata: Record<string, unknown>; created_at: string };
type WorkspaceResponse = { items: WorkspaceItem[]; usageBytes: number; quotaBytes: number };
const BASE = `${SUPABASE_URL}/functions/v1/workspace`;

function formatBytes(bytes: number) { if (bytes < 1024) return `${bytes} B`; if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`; if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`; return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`; }
function relativeDate(value: string) { const seconds = Math.max(1, Math.floor((Date.now() - new Date(value).getTime()) / 1000)); if (seconds < 60) return `${seconds}s ago`; if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`; if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`; return `${Math.floor(seconds / 86400)}d ago`; }
function statusClass(status: WorkspaceRun["status"]) { return status === "completed" ? "text-emerald-300" : status === "failed" ? "text-red-300" : status === "cancelled" ? "text-white/35" : status === "running" ? "text-amber-200" : "text-blue-200"; }

export default function Workspace() {
  const { user } = useAuth();
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [folderStack, setFolderStack] = useState<WorkspaceItem[]>([]);
  const [runs, setRuns] = useState<WorkspaceRun[]>([]);
  const [activeRun, setActiveRun] = useState<WorkspaceRun | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [usage, setUsage] = useState({ usageBytes: 0, quotaBytes: 1 });
  const [selected, setSelected] = useState<number[]>([]);
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const parentId = folderStack.at(-1)?.id ?? null;

  const request = useCallback(async (path = "", init: RequestInit = {}) => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token ?? SUPABASE_ANON_KEY;
    const response = await fetch(`${BASE}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...(init.headers ?? {}) } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? "Workspace request failed");
    return payload;
  }, []);

  const loadFiles = useCallback(async () => {
    const data = await request(parentId === null ? "" : `?parentId=${parentId}`) as WorkspaceResponse;
    setItems(data.items); setUsage({ usageBytes: data.usageBytes, quotaBytes: data.quotaBytes }); setSelected([]);
  }, [parentId, request]);
  const loadRuns = useCallback(async () => { const data = await request("/runs") as { runs: WorkspaceRun[] }; setRuns(data.runs); }, [request]);
  const load = useCallback(async () => { setLoading(true); setError(""); try { await Promise.all([loadFiles(), loadRuns()]); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load workspace"); } finally { setLoading(false); } }, [loadFiles, loadRuns]);
  useEffect(() => { if (user) void load(); }, [load, user]);
  const loadRun = useCallback(async (run: WorkspaceRun) => { setActiveRun(run); try { const data = await request(`/run/${run.id}`) as { run: WorkspaceRun; events: RunEvent[] }; setActiveRun(data.run); setEvents(data.events); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load task activity"); } }, [request]);

  const selectedItems = useMemo(() => items.filter((item) => selected.includes(item.id)), [items, selected]);
  const usagePercent = Math.min(100, Math.round((usage.usageBytes / Math.max(usage.quotaBytes, 1)) * 100));
  const run = async (operation: () => Promise<unknown>) => { setWorking(true); setError(""); try { await operation(); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Workspace operation failed"); } finally { setWorking(false); } };

  const createFolder = () => { const name = window.prompt("Folder name"); if (name?.trim()) void run(() => request("/folder", { method: "POST", body: JSON.stringify({ name, parentId }) })); };
  const upload = (file: File) => { const form = new FormData(); form.append("file", file); if (parentId !== null) form.append("parentId", String(parentId)); void run(() => request("/upload", { method: "POST", body: form })); };
  const createZip = () => { if (!selected.length) return; const name = window.prompt("Archive name", "workspace.zip"); if (name?.trim()) void run(() => request("/zip", { method: "POST", body: JSON.stringify({ itemIds: selected, name, parentId }) })); };
  const download = async (item: WorkspaceItem) => { setWorking(true); try { const data = await request(`/download/${item.id}`) as { url: string }; window.open(data.url, "_blank", "noopener,noreferrer"); } catch (e) { setError(e instanceof Error ? e.message : "Download failed"); } finally { setWorking(false); } };
  const deleteItem = (item: WorkspaceItem) => { if (window.confirm(`Delete ${item.name}? Folders delete their contents too.`)) void run(() => request(`/item/${item.id}`, { method: "DELETE" })); };
  const createTask = () => { if (!prompt.trim()) return; const title = prompt.trim().split("\n")[0].slice(0, 80); void run(async () => { const data = await request("/run", { method: "POST", body: JSON.stringify({ title, prompt, selectedItemIds: selected }) }) as { run: WorkspaceRun }; setPrompt(""); await loadRun(data.run); }); };
  const cancelTask = () => { if (activeRun && ["queued", "running"].includes(activeRun.status)) void run(async () => { await request(`/run/${activeRun.id}/cancel`, { method: "POST" }); await loadRun(activeRun); }); };

  return (
    <AppLayout title="Workspace">
      <div className="max-w-[1500px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] px-4 py-3">
          <div><div className="flex items-center gap-2"><FolderOpen className="h-4 w-4 text-white/55" /><h1 className="text-sm font-semibold">Agent Workspace</h1></div><p className="mt-1 text-xs text-white/35">Plan tasks, keep artifacts together, and review every workspace action.</p></div>
          <div className="flex items-center gap-3"><span className="text-xs text-white/35">{formatBytes(usage.usageBytes)} / {formatBytes(usage.quotaBytes)}</span><div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-white/70" style={{ width: `${usagePercent}%` }} /></div><button onClick={createFolder} disabled={working} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-white/65 hover:bg-white/10"><FolderPlus className="h-3.5 w-3.5" /> Folder</button><button onClick={() => fileInput.current?.click()} disabled={working} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-white/65 hover:bg-white/10"><Upload className="h-3.5 w-3.5" /> Upload</button><input ref={fileInput} type="file" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) upload(file); event.currentTarget.value = ""; }} /></div>
        </div>
        {error && <div className="rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</div>}

        <div className="grid min-h-[610px] grid-cols-1 overflow-hidden rounded-2xl border border-white/[0.08] bg-[#080808] lg:grid-cols-[220px_minmax(0,1fr)_330px]">
          <aside className="border-b border-white/[0.08] bg-white/[0.018] p-3 lg:border-b-0 lg:border-r">
            <div className="mb-3 flex items-center justify-between px-2"><span className="text-[10px] font-mono uppercase tracking-widest text-white/30">Tasks</span><button title="New task" onClick={() => setActiveRun(null)} className="rounded-lg p-1.5 text-white/40 hover:bg-white/10 hover:text-white"><Plus className="h-3.5 w-3.5" /></button></div>
            <div className="space-y-1">{runs.length === 0 ? <p className="px-2 py-5 text-xs leading-relaxed text-white/25">No tasks yet. Describe work in the Agent panel to create your first task.</p> : runs.map((task) => <button key={task.id} onClick={() => void loadRun(task)} className={`w-full rounded-xl px-3 py-2.5 text-left hover:bg-white/[0.07] ${activeRun?.id === task.id ? "bg-white/[0.09]" : ""}`}><div className="flex items-start gap-2"><Activity className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${statusClass(task.status)}`} /><span className="line-clamp-2 text-xs text-white/70">{task.title}</span></div><span className="mt-1 block pl-5 text-[10px] text-white/25">{task.status} · {relativeDate(task.updated_at)}</span></button>)}</div>
            <div className="mt-8 border-t border-white/[0.07] px-2 pt-4"><p className="text-[10px] font-mono uppercase tracking-widest text-white/25">Workspace tools</p><p className="mt-2 text-xs leading-relaxed text-white/35">Files, folders, ZIP archives, and task context. Tool execution remains allowlisted and auditable.</p></div>
          </aside>

          <main className="min-w-0 border-b border-white/[0.08] lg:border-b-0 lg:border-r">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3"><div className="flex min-w-0 items-center gap-2 text-xs text-white/50"><button onClick={() => setFolderStack([])} className="shrink-0 hover:text-white">Workspace</button>{folderStack.map((folder) => <span key={folder.id} className="truncate">/ {folder.name}</span>)}</div><button onClick={createZip} disabled={working || !selected.length} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-black disabled:opacity-35"><FileArchive className="h-3.5 w-3.5" /> Zip {selected.length || "selected"}</button></div>
            <div className="grid grid-cols-[minmax(0,1fr)_70px_80px_62px] gap-2 border-b border-white/[0.06] px-4 py-2 text-[9px] uppercase tracking-widest text-white/25"><span>Artifacts</span><span>Type</span><span>Size</span><span /></div>
            {loading ? <div className="flex items-center gap-2 px-4 py-12 text-sm text-white/35"><Loader2 className="h-4 w-4 animate-spin" /> Loading artifacts…</div> : items.length === 0 ? <div className="flex flex-col items-center gap-2 px-4 py-20 text-center text-white/30"><FilePlus2 className="h-8 w-8" /><p className="text-sm">No artifacts in this folder.</p><p className="text-xs">Upload files or create a folder to give tasks working context.</p></div> : items.map((item) => <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_70px_80px_62px] items-center gap-2 border-b border-white/[0.05] px-4 py-2.5 hover:bg-white/[0.035]"><div className="flex min-w-0 items-center gap-2"><input type="checkbox" checked={selected.includes(item.id)} onChange={() => setSelected((ids) => ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id])} className="accent-white" /><button onClick={() => item.kind === "folder" ? setFolderStack((stack) => [...stack, item]) : void download(item)} className="flex min-w-0 items-center gap-2 text-left text-xs text-white/75 hover:text-white">{item.kind === "folder" ? <Folder className="h-3.5 w-3.5 shrink-0 text-white/40" /> : <FileArchive className="h-3.5 w-3.5 shrink-0 text-white/40" />}<span className="truncate">{item.name}</span></button></div><span className="text-[10px] capitalize text-white/30">{item.kind}</span><span className="text-[10px] text-white/30">{item.kind === "folder" ? "—" : formatBytes(item.sizeBytes)}</span><div className="flex gap-0.5">{item.kind !== "folder" && <button title="Download" onClick={() => void download(item)} className="rounded p-1.5 text-white/30 hover:bg-white/10 hover:text-white"><Download className="h-3 w-3" /></button>}<button title="Delete" onClick={() => deleteItem(item)} className="rounded p-1.5 text-white/30 hover:bg-red-400/10 hover:text-red-200"><Trash2 className="h-3 w-3" /></button></div></div>)}
            {folderStack.length > 0 && <button onClick={() => setFolderStack((stack) => stack.slice(0, -1))} className="m-4 inline-flex items-center gap-1.5 text-xs text-white/35 hover:text-white"><ArrowLeft className="h-3 w-3" /> Back</button>}
          </main>

          <aside className="flex min-w-0 flex-col bg-white/[0.018]">
            <div className="border-b border-white/[0.08] px-4 py-3"><div className="flex items-center gap-2"><Play className="h-3.5 w-3.5 text-white/55" /><span className="text-[10px] font-mono uppercase tracking-widest text-white/40">Agent</span></div><p className="mt-2 text-xs text-white/35">Describe the outcome you want. Selected artifacts are attached as context.</p></div>
            {!activeRun ? <div className="flex flex-1 flex-col p-4"><textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="e.g. Organize these files into a client-ready package…" rows={6} className="min-h-[140px] resize-none rounded-xl border border-white/10 bg-black/30 p-3 text-xs leading-relaxed text-white/80 outline-none placeholder:text-white/20 focus:border-white/25" /><div className="mt-3 flex items-center justify-between text-[10px] text-white/25"><span>{selectedItems.length} artifact{selectedItems.length === 1 ? "" : "s"} attached</span><span>Controlled mode</span></div><button onClick={createTask} disabled={working || !prompt.trim()} className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-white px-3 py-2.5 text-xs font-semibold text-black disabled:opacity-35"><Play className="h-3.5 w-3.5" /> Create task</button><div className="mt-auto rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 text-[10px] leading-relaxed text-white/30">This foundation records the task plan and activity timeline. Future skills must be explicitly allowlisted, scoped to selected artifacts, time-limited, and auditable.</div></div> : <div className="flex min-h-0 flex-1 flex-col"><div className="border-b border-white/[0.07] px-4 py-3"><div className="flex items-start justify-between gap-3"><div><h2 className="text-sm font-medium text-white/85">{activeRun.title}</h2><p className={`mt-1 text-[10px] uppercase tracking-widest ${statusClass(activeRun.status)}`}>{activeRun.status}</p></div>{["queued", "running"].includes(activeRun.status) && <button onClick={cancelTask} title="Cancel task" className="rounded-lg p-1.5 text-white/35 hover:bg-red-400/10 hover:text-red-200"><Square className="h-3.5 w-3.5" /></button>}</div><p className="mt-3 line-clamp-4 text-xs leading-relaxed text-white/50">{activeRun.prompt}</p></div><div className="min-h-0 flex-1 overflow-y-auto p-4"><p className="mb-3 text-[10px] font-mono uppercase tracking-widest text-white/25">Activity</p>{events.length === 0 ? <p className="text-xs text-white/30">No activity yet.</p> : <div className="space-y-4">{events.map((event) => <div key={event.id} className="flex gap-2.5"><div className="mt-0.5">{event.event_type === "error" ? <XCircle className="h-3.5 w-3.5 text-red-300" /> : event.event_type === "artifact" ? <FileArchive className="h-3.5 w-3.5 text-emerald-300" /> : <CheckCircle2 className="h-3.5 w-3.5 text-white/45" />}</div><div><p className="text-xs leading-relaxed text-white/60">{event.message}</p><p className="mt-1 text-[10px] text-white/20">{event.event_type} · {relativeDate(event.created_at)}</p></div></div>)}</div>}</div></div>}
          </aside>
        </div>
        <p className="text-xs leading-relaxed text-white/25">Private by default. Files use per-user ownership checks and short-lived signed URLs. This workspace does not expose arbitrary shell commands or unrestricted code execution.</p>
      </div>
    </AppLayout>
  );
}
