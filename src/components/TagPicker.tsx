import { useEffect, useId, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import type { Tag } from "../lib/contacts";

export function TagChip({ tag, onRemove }: { tag: Pick<Tag, "label" | "color">; onRemove?: () => void }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ring-slate-200"
      style={tag.color ? { backgroundColor: `${tag.color}22`, color: tag.color } : undefined}
    >
      {tag.label}
      {onRemove && (
        <button type="button" onClick={onRemove} className="opacity-60 hover:opacity-100" aria-label={`Remove ${tag.label}`}>
          ✕
        </button>
      )}
    </span>
  );
}

/** Tags on one contact or deal. Typing a name that doesn't exist creates the tag. */
export default function TagPicker({
  entity,
  recordId,
  userId,
  onChanged,
}: {
  entity: "contact" | "deal";
  recordId: string;
  userId: string;
  onChanged?: () => void;
}) {
  const listId = useId();
  const [all, setAll] = useState<Tag[]>([]);
  const [attached, setAttached] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const tags = await supabase.from("tags").select("*").order("label");
    const links =
      entity === "contact"
        ? await supabase.from("contact_tags").select("tag_id").eq("contact_id", recordId)
        : await supabase.from("deal_tags").select("tag_id").eq("deal_id", recordId);
    const err = tags.error ?? links.error;
    if (err) setError(err.message);
    setAll(tags.data ?? []);
    setAttached((links.data ?? []).map((l) => l.tag_id as string));
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, recordId]);

  async function attach(tagId: string) {
    const { error } =
      entity === "contact"
        ? await supabase.from("contact_tags").insert({ contact_id: recordId, tag_id: tagId, created_by: userId })
        : await supabase.from("deal_tags").insert({ deal_id: recordId, tag_id: tagId, created_by: userId });
    if (error && !error.message.includes("duplicate key")) setError(error.message);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const label = input.trim();
    if (!label) return;
    setError(null);
    let tag = all.find((t) => t.label.toLowerCase() === label.toLowerCase());
    if (!tag) {
      const { data, error } = await supabase
        .from("tags")
        .insert({ label, created_by: userId, updated_by: userId })
        .select("*")
        .single();
      if (error) {
        setError(error.message);
        return;
      }
      tag = data;
    } else if (tag.is_archived) {
      await supabase.from("tags").update({ is_archived: false, updated_by: userId }).eq("id", tag.id);
    }
    await attach(tag.id);
    setInput("");
    await load();
    onChanged?.();
  }

  async function remove(tagId: string) {
    setError(null);
    const { error } =
      entity === "contact"
        ? await supabase.from("contact_tags").delete().eq("contact_id", recordId).eq("tag_id", tagId)
        : await supabase.from("deal_tags").delete().eq("deal_id", recordId).eq("tag_id", tagId);
    if (error) setError(error.message);
    await load();
    onChanged?.();
  }

  const attachedTags = all.filter((t) => attached.includes(t.id));
  const choices = all.filter((t) => !t.is_archived && !attached.includes(t.id));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {attachedTags.map((t) => (
          <TagChip key={t.id} tag={t} onRemove={() => void remove(t.id)} />
        ))}
        <form onSubmit={(e) => void add(e)} className="inline-flex">
          <input
            list={listId}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="+ tag"
            className="w-28 rounded-full border border-dashed border-slate-300 bg-white px-2 py-0.5 text-xs focus:border-emerald-500 focus:outline-none"
          />
          <datalist id={listId}>
            {choices.map((t) => <option key={t.id} value={t.label} />)}
          </datalist>
        </form>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
