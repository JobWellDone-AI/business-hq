import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import type { Tables } from "../../lib/database.types";
import { Field, inputCls } from "../../components/ui";
import type { TabProps } from "./DealDetail";

export default function DocumentsTab({ deal, userId }: TabProps) {
  const [docs, setDocs] = useState<Tables<"documents">[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [fileName, setFileName] = useState("");
  const [docType, setDocType] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const [notes, setNotes] = useState("");

  async function load() {
    const { data, error } = await supabase
      .from("documents")
      .select("*")
      .eq("deal_id", deal.id)
      .order("uploaded_at", { ascending: false });
    if (error) setError(error.message);
    else setDocs(data);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal.id]);

  async function addDoc(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { error } = await supabase.from("documents").insert({
      deal_id: deal.id,
      file_name: fileName,
      document_type: docType || null,
      file_url: fileUrl || null,
      notes: notes || null,
      uploaded_by: userId,
    });
    if (error) {
      setError(error.message);
      return;
    }
    setFileName("");
    setDocType("");
    setFileUrl("");
    setNotes("");
    await load();
  }

  async function remove(id: string) {
    const { error } = await supabase.from("documents").delete().eq("id", id);
    if (error) setError(error.message);
    await load();
  }

  return (
    <div className="max-w-3xl space-y-5">
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      <form onSubmit={(e) => void addDoc(e)} className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="File name">
            <input required value={fileName} onChange={(e) => setFileName(e.target.value)} className={inputCls} placeholder="Proposal — Smith Plumbing.pdf" />
          </Field>
          <Field label="Type">
            <input value={docType} onChange={(e) => setDocType(e.target.value)} className={inputCls} placeholder="proposal, agreement, SOW…" />
          </Field>
          <Field label="Link (Drive/Dropbox URL)" className="col-span-2">
            <input type="url" value={fileUrl} onChange={(e) => setFileUrl(e.target.value)} className={inputCls} placeholder="https://…" />
          </Field>
          <Field label="Notes" className="col-span-2">
            <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <button type="submit" className="mt-3 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700">
          Add document
        </button>
      </form>
      <p className="text-xs text-slate-400">
        For now documents are links (Drive, Dropbox, etc.). Direct file upload to
        Supabase Storage can be added later.
      </p>

      {docs.length === 0 ? (
        <p className="text-sm text-slate-400">No documents for this deal.</p>
      ) : (
        <ul className="space-y-2">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
              <span>📄</span>
              <div className="min-w-0 flex-1">
                {d.file_url ? (
                  <a href={d.file_url} target="_blank" rel="noreferrer" className="font-medium text-emerald-700 hover:underline">
                    {d.file_name}
                  </a>
                ) : (
                  <p className="font-medium">{d.file_name}</p>
                )}
                <p className="text-xs text-slate-500">
                  {[d.document_type, new Date(d.uploaded_at).toLocaleDateString(), d.notes]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button type="button" onClick={() => void remove(d.id)} className="text-xs text-red-600 hover:underline">
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
