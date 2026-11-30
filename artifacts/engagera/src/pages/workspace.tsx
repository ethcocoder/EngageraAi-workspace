import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AppLayout from "@/components/layout/AppLayout";
import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase";
import { useAuth } from "@/hooks/useAuth";
import { Download, FileArchive, FilePlus2, Folder, FolderPlus, Loader2, Trash2, Upload, ArrowLeft } from "lucide-react";

type WorkspaceItem = {
  id: number;
  parentId: number | null;
  kind: "folder" | "file" | "archive";
  name: string;
  mimeType: string | null;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
};
type WorkspaceResponse = { items: WorkspaceItem[]; usageBytes: number; quotaBytes: number };
const BASE = `${SUPABASE_URL}/functions/v1/workspace`;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export default function Workspace() {
  const { user } = useAuth();
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [folderStack, setFolderStack] = useState<WorkspaceItem[]>([]);
  const [usage, setUsage] = useState({ usageBytes: 0, quotaBytes: 1 });
  const [selected, setSelected] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const parentId = folderStack.at(-1)?.id ?? null;

  const request = useCallback(async (path = "", init: RequestInit = {}) => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token ?? SUPABASE_ANON_KEY;
    const response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...(init.headers ?? {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? "Workspace request failed");
    return payload;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await request(parentId === null ? "" : `?parentId=${parentId}`) as WorkspaceResponse;
      setItems(data.items);
      setUsage({ usageBytes: data.usageBytes, quotaBytes: data.quotaBytes });
      setSelected([]);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load workspace"); }
    finally { setLoading(false); }
  }, [parentId, request]);

  useEffect(() => { if (user) void load(); }, [load, user]);

  const selectedItems = useMemo(() => items.filter((item) => selected.includes(item.id)), [items, selected]);
  const usagePercent = Math.min(100, Math.round((usage.usageBytes / Math.max(usage.quotaBytes, 1)) * 100));

  const run = async (operation: () => Promise<unknown>) => {
    setWorking(true); setError("");
    try { await operation(); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Workspace operation failed"); }
    finally { setWorking(false); }
  };

  const createFolder = () => {
    const name = window.prompt("Folder name");
    if (!name?.trim()) return;
    void run(() => request("/folder", { method: "POST", body: JSON.stringify({ name, parentId }) }));
  };
  const upload = (file: File) => {
    const form = new FormData(); form.append("file", file); if (parentId !== null) form.append("parentId", String(parentId));
    void run(() => request("/upload", { method: "POST", body: form }));
  };
  const createZip = () => {
    if (!selected.length) return;
    const name = window.prompt("Archive name", "workspace.zip");
    if (!name?.trim()) return;
    void run(() => request("/zip", { method: "POST", body: JSON.stringify({ itemIds: selected, name, parentId }) }));
  };
  const download = async (item: WorkspaceItem) => {
    setWorking(true); setError("");
    try {
      const data = await request(`/download/${item.id}`) as { url: string };
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (e) { setError(e instanceof Error ? e.message : "Download failed"); }
    finally { setWorking(false); }
  };
  const deleteItem = (item: WorkspaceItem) => {
    if (!window.confirm(`Delete ${item.name}? Folders delete their contents too.`)) return;
    void run(() => request(`/item/${item.id}`, { method: "DELETE" }));
  };

  return (
    <AppLayout title="Workspace">
      <div className="max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-white/55">A private workspace for your files and archives.</p>
            <p className="mt-1 text-xs text-white/30">{formatBytes(usage.usageBytes)} of {formatBytes(usage.quotaBytes)} used</p>
            <div className="mt-2 h-1.5 w-56 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-white/70" style={{ width: `${usagePercent}%` }} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={createFolder} disabled={working} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/10 disabled:opacity-50"><FolderPlus className="h-4 w-4" /> New folder</button>
            <button onClick={() => fileInput.current?.click()} disabled={working} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/10 disabled:opacity-50"><Upload className="h-4 w-4" /> Upload</button>
            <button onClick={createZip} disabled={working || !selected.length} className="inline-flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-black disabled:opacity-40"><FileArchive className="h-4 w-4" /> Zip selected ({selected.length})</button>
            <input ref={fileInput} type="file" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) upload(file); event.currentTarget.value = ""; }} />
          </div>
        </div>

        {folderStack.length > 0 && <button onClick={() => setFolderStack((stack) => stack.slice(0, -1))} className="inline-flex items-center gap-2 text-xs text-white/45 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" /> Back to {folderStack.length > 1 ? folderStack.at(-2)?.name : "Workspace"}</button>}
        {error && <div className="rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.025]">
          <div className="grid grid-cols-[1fr_120px_150px_90px] gap-3 border-b border-white/[0.08] px-4 py-3 text-[10px] uppercase tracking-widest text-white/30"><span>Name</span><span>Type</span><span>Size</span><span>Actions</span></div>
          {loading ? <div className="flex items-center gap-2 px-4 py-10 text-sm text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading workspace…</div> : items.length === 0 ? <div className="flex flex-col items-center gap-2 px-4 py-16 text-center text-white/35"><FilePlus2 className="h-8 w-8" /><p className="text-sm">This folder is empty.</p><p className="text-xs">Create a folder or upload a file to get started.</p></div> : items.map((item) => <div key={item.id} className="grid grid-cols-[1fr_120px_150px_90px] items-center gap-3 border-b border-white/[0.06] px-4 py-3 last:border-0 hover:bg-white/[0.035]">
            <div className="flex min-w-0 items-center gap-3"><input type="checkbox" checked={selected.includes(item.id)} onChange={() => setSelected((ids) => ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id])} className="accent-white" /><button className="flex min-w-0 items-center gap-2 text-left text-sm text-white/80 hover:text-white" onClick={() => item.kind === "folder" ? setFolderStack((stack) => [...stack, item]) : void download(item)}>{item.kind === "folder" ? <Folder className="h-4 w-4 shrink-0 text-white/45" /> : <FileArchive className="h-4 w-4 shrink-0 text-white/45" />}<span className="truncate">{item.name}</span></button></div>
            <span className="text-xs capitalize text-white/35">{item.kind}</span><span className="text-xs text-white/35">{item.kind === "folder" ? "—" : formatBytes(item.sizeBytes)}</span>
            <div className="flex items-center gap-1">{item.kind !== "folder" && <button title="Download" onClick={() => void download(item)} className="rounded-lg p-2 text-white/35 hover:bg-white/10 hover:text-white"><Download className="h-3.5 w-3.5" /></button>}<button title="Delete" onClick={() => deleteItem(item)} className="rounded-lg p-2 text-white/35 hover:bg-red-400/10 hover:text-red-200"><Trash2 className="h-3.5 w-3.5" /></button></div>
          </div>)}
        </div>
        <p className="text-xs leading-relaxed text-white/30">Files are private to your account. ZIP archives are generated server-side, stored privately, and delivered through short-lived signed download links. Arbitrary shell and code execution are intentionally not enabled by this feature.</p>
      </div>
    </AppLayout>
  );
}
