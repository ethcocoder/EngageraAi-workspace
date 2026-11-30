import { createClient } from "npm:@supabase/supabase-js@2";
import JSZip from "npm:jszip@3.10.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};
const BUCKET = "workspace";
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_WORKSPACE_BYTES = 1024 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
const MAX_ITEMS_PER_ZIP = 1000;
const MAX_NAME_LENGTH = 180;

type Db = ReturnType<typeof createClient>;
type Item = {
  id: number; user_id: string; parent_id: number | null; kind: "folder" | "file" | "archive";
  name: string; storage_path: string | null; mime_type: string | null; size_bytes: number;
  created_at: string; updated_at: string;
};
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}
function db(): Db {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { autoRefreshToken: false, persistSession: false } });
}
async function requireUser(req: Request): Promise<{ db: Db; userId: string } | Response> {
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return json({ error: "Authentication required" }, 401);
  const client = db();
  const { data, error } = await client.auth.getUser(header.slice(7));
  if (error || !data.user) return json({ error: "Invalid or expired token" }, 401);
  return { db: client, userId: data.user.id };
}
function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > MAX_NAME_LENGTH || name === "." || name === ".." || /[\\/\0]/.test(name)) return null;
  return name;
}
function numberId(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
async function allItems(client: Db, userId: string): Promise<Item[]> {
  const { data, error } = await client.from("engagera_workspace_items").select("*").eq("user_id", userId).order("kind").order("name").limit(10000);
  if (error) throw error;
  return (data ?? []) as Item[];
}
async function parentIsOwnedFolder(client: Db, userId: string, parentId: number | null): Promise<boolean> {
  if (parentId === null) return true;
  const { data } = await client.from("engagera_workspace_items").select("id, kind").eq("id", parentId).eq("user_id", userId).maybeSingle();
  return data?.kind === "folder";
}
async function logAction(client: Db, userId: string, action: string, itemId: number | null, details: Record<string, unknown> = {}) {
  await client.from("engagera_workspace_audit_log").insert({ user_id: userId, action, item_id: itemId, details });
}
async function storageUsage(client: Db, userId: string): Promise<number> {
  const { data } = await client.from("engagera_workspace_items").select("size_bytes").eq("user_id", userId).in("kind", ["file", "archive"]).limit(10000);
  return (data ?? []).reduce((sum: number, row: { size_bytes: number }) => sum + Number(row.size_bytes || 0), 0);
}
function childPath(parent: Item | undefined, name: string): string {
  return parent?.storage_path ? `${parent.storage_path}/${name}` : name;
}
function displayItem(item: Item) {
  return { id: item.id, parentId: item.parent_id, kind: item.kind, name: item.name, mimeType: item.mime_type, sizeBytes: item.size_bytes, createdAt: item.created_at, updatedAt: item.updated_at };
}
function descendants(items: Item[], roots: number[]): Item[] {
  const result: Item[] = [];
  const pending = [...roots];
  const seen = new Set<number>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const item = items.find((candidate) => candidate.id === id);
    if (!item) continue;
    result.push(item);
    for (const child of items) if (child.parent_id === item.id) pending.push(child.id);
  }
  return result;
}
function zipEntryName(item: Item, items: Item[]): string {
  const parts: string[] = [];
  let current: Item | undefined = item;
  while (current) {
    parts.unshift(current.name);
    current = current.parent_id === null ? undefined : items.find((candidate) => candidate.id === current!.parent_id);
  }
  return parts.join("/").replace(/^\/+/, "");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const { db: client, userId } = auth;
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/workspace\/?/, "");

  try {
    if (req.method === "GET" && path === "") {
      const parentId = numberId(url.searchParams.get("parentId"));
      const items = await allItems(client, userId);
      if (parentId !== null && !items.some((item) => item.id === parentId && item.kind === "folder")) return json({ error: "Folder not found" }, 404);
      return json({ items: items.filter((item) => item.parent_id === parentId).map(displayItem), usageBytes: await storageUsage(client, userId), quotaBytes: MAX_WORKSPACE_BYTES });
    }

    if (req.method === "POST" && path === "folder") {
      const body = await req.json().catch(() => ({}));
      const name = cleanName(body.name);
      const parentId = body.parentId == null ? null : numberId(String(body.parentId));
      if (!name) return json({ error: "A safe folder name is required" }, 400);
      if (body.parentId != null && parentId === null) return json({ error: "Invalid parent folder" }, 400);
      if (!(await parentIsOwnedFolder(client, userId, parentId))) return json({ error: "Parent folder not found" }, 404);
      const { data, error } = await client.from("engagera_workspace_items").insert({ user_id: userId, parent_id: parentId, kind: "folder", name }).select("*").single();
      if (error) return json({ error: error.code === "23505" ? "An item with that name already exists" : error.message }, error.code === "23505" ? 409 : 500);
      await logAction(client, userId, "create_folder", data.id, { name, parentId });
      return json({ item: displayItem(data as Item) }, 201);
    }

    if (req.method === "POST" && path === "upload") {
      const form = await req.formData();
      const file = form.get("file");
      const parentValue = form.get("parentId");
      const parentId = parentValue == null || parentValue === "" ? null : numberId(String(parentValue));
      const name = cleanName(file instanceof File && file.name ? file.name : form.get("name"));
      if (!(file instanceof File) || !name) return json({ error: "A file and safe file name are required" }, 400);
      if (file.size > MAX_FILE_BYTES) return json({ error: "File exceeds the 100 MB limit" }, 413);
      if (parentValue != null && parentId === null) return json({ error: "Invalid parent folder" }, 400);
      if (!(await parentIsOwnedFolder(client, userId, parentId))) return json({ error: "Parent folder not found" }, 404);
      if ((await storageUsage(client, userId)) + file.size > MAX_WORKSPACE_BYTES) return json({ error: "Workspace storage quota exceeded" }, 413);
      const items = await allItems(client, userId);
      const parent = parentId === null ? undefined : items.find((item) => item.id === parentId);
      const storagePath = `${userId}/${crypto.randomUUID()}/${name}`;
      const upload = await client.storage.from(BUCKET).upload(storagePath, await file.arrayBuffer(), { contentType: file.type || "application/octet-stream", upsert: false });
      if (upload.error) return json({ error: upload.error.message }, 500);
      const { data, error } = await client.from("engagera_workspace_items").insert({ user_id: userId, parent_id: parentId, kind: "file", name, storage_path: storagePath, mime_type: file.type || "application/octet-stream", size_bytes: file.size }).select("*").single();
      if (error) { await client.storage.from(BUCKET).remove([storagePath]); return json({ error: error.code === "23505" ? "An item with that name already exists" : error.message }, error.code === "23505" ? 409 : 500); }
      await logAction(client, userId, "upload", data.id, { name, sizeBytes: file.size, parentPath: parent?.name ?? null });
      return json({ item: displayItem(data as Item) }, 201);
    }

    const downloadMatch = path.match(/^download\/(\d+)$/);
    if (req.method === "GET" && downloadMatch) {
      const id = numberId(downloadMatch[1]);
      const { data: item } = await client.from("engagera_workspace_items").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
      if (!item || (item.kind !== "file" && item.kind !== "archive")) return json({ error: "File not found" }, 404);
      const signed = await client.storage.from(BUCKET).createSignedUrl(item.storage_path, 300);
      if (signed.error) return json({ error: signed.error.message }, 500);
      await logAction(client, userId, "download", id, { name: item.name });
      return json({ url: signed.data.signedUrl, expiresIn: 300 });
    }

    if (req.method === "POST" && path === "zip") {
      const body = await req.json().catch(() => ({}));
      const ids = Array.isArray(body.itemIds) ? body.itemIds.map((value: unknown) => numberId(String(value))).filter((value: number | null): value is number => value !== null) : [];
      if (!ids.length || ids.length > MAX_ITEMS_PER_ZIP) return json({ error: `Choose between 1 and ${MAX_ITEMS_PER_ZIP} items` }, 400);
      const parentId = body.parentId == null ? null : numberId(String(body.parentId));
      if (body.parentId != null && parentId === null) return json({ error: "Invalid destination folder" }, 400);
      if (!(await parentIsOwnedFolder(client, userId, parentId))) return json({ error: "Destination folder not found" }, 404);
      const items = await allItems(client, userId);
      const selected = descendants(items, ids);
      const missing = ids.some((id: number) => !selected.some((item) => item.id === id));
      if (missing || selected.length > MAX_ITEMS_PER_ZIP) return json({ error: "One or more selected items are unavailable" }, 404);
      const archiveName = cleanName(body.name ?? `workspace-${new Date().toISOString().slice(0, 10)}.zip`);
      if (!archiveName || !archiveName.toLowerCase().endsWith(".zip")) return json({ error: "Archive name must end in .zip" }, 400);
      const zip = new JSZip();
      for (const item of selected) {
        const entry = zipEntryName(item, items);
        if (item.kind === "folder") { zip.folder(entry); continue; }
        const downloaded = await client.storage.from(BUCKET).download(item.storage_path!);
        if (downloaded.error) return json({ error: `Unable to read ${item.name}` }, 502);
        zip.file(entry, await downloaded.data.arrayBuffer());
      }
      const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
      if (bytes.byteLength > MAX_ARCHIVE_BYTES) return json({ error: "Generated archive exceeds the 500 MB limit" }, 413);
      if ((await storageUsage(client, userId)) + bytes.byteLength > MAX_WORKSPACE_BYTES) return json({ error: "Workspace storage quota exceeded" }, 413);
      const storagePath = `${userId}/${crypto.randomUUID()}/${archiveName}`;
      const upload = await client.storage.from(BUCKET).upload(storagePath, bytes, { contentType: "application/zip", upsert: false });
      if (upload.error) return json({ error: upload.error.message }, 500);
      const { data: archive, error } = await client.from("engagera_workspace_items").insert({ user_id: userId, parent_id: parentId, kind: "archive", name: archiveName, storage_path: storagePath, mime_type: "application/zip", size_bytes: bytes.byteLength }).select("*").single();
      if (error) { await client.storage.from(BUCKET).remove([storagePath]); return json({ error: error.message }, 500); }
      await logAction(client, userId, "create_zip", archive.id, { selectedItemCount: selected.length, sizeBytes: bytes.byteLength });
      return json({ item: displayItem(archive as Item) }, 201);
    }

    const deleteMatch = path.match(/^item\/(\d+)$/);
    if (req.method === "DELETE" && deleteMatch) {
      const id = numberId(deleteMatch[1]);
      const items = await allItems(client, userId);
      const selected = descendants(items, id === null ? [] : [id]);
      if (!id || !selected.length) return json({ error: "Item not found" }, 404);
      const paths = selected.filter((item) => item.storage_path).map((item) => item.storage_path!);
      if (paths.length) await client.storage.from(BUCKET).remove(paths);
      const { error } = await client.from("engagera_workspace_items").delete().eq("id", id).eq("user_id", userId);
      if (error) return json({ error: error.message }, 500);
      await logAction(client, userId, "delete", id, { deletedItemCount: selected.length });
      return json({ deleted: true, deletedItemCount: selected.length });
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    console.error("workspace error", error);
    return json({ error: "Workspace operation failed" }, 500);
  }
});
