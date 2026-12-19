import { useEffect, useRef, useState, type DragEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { DealListRow } from "../../lib/deals";
import { nextTask } from "../../lib/deals";
import type { PipelineStage } from "../../hooks/usePipelines";
import type { CardFieldSet } from "../../lib/cardFields";
import { daysSince, fmtMoney } from "../../components/ui";
import { TagChip } from "../../components/TagPicker";
import DealBadges from "../../components/DealBadges";
import { describeTerms } from "../../lib/proposals";
import { mailtoHref } from "../../lib/contacts";

interface KanbanViewProps {
  rows: DealListRow[];
  stages: PipelineStage[];
  /** Which data points the cards show (the pipeline's "Card display" setting). */
  fields: CardFieldSet;
  onStageChange: (dealId: string, stageId: string) => Promise<void>;
}

const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.5;
const COLUMN_W = 288; // w-72
const GAP = 12; // gap-3
const PAD = 8; // p-2
const clampZoom = (z: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;

function loadZoom() {
  try {
    const z = Number(localStorage.getItem("dealsBoardZoom"));
    return z ? clampZoom(z) : 1;
  } catch {
    return 1;
  }
}

export default function KanbanView({ rows, stages, fields, onStageChange }: KanbanViewProps) {
  const navigate = useNavigate();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [zoom, setZoomState] = useState(loadZoom);
  const viewport = useRef<HTMLDivElement>(null);

  const setZoom = (z: number | ((cur: number) => number)) =>
    setZoomState((cur) => {
      const next = clampZoom(typeof z === "function" ? z(cur) : z);
      try {
        localStorage.setItem("dealsBoardZoom", String(next));
      } catch {
        // per-device convenience only
      }
      return next;
    });

  // pinch / ctrl+scroll over the board zooms the board, not the whole page
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => z * Math.exp(-e.deltaY * 0.01));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function fitAll() {
    const el = viewport.current;
    if (!el || stages.length === 0) return;
    const natural = stages.length * COLUMN_W + (stages.length - 1) * GAP + PAD * 2;
    setZoom(Math.floor(((el.clientWidth - 2) / natural) * 100) / 100);
  }

  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex items-center justify-end gap-2 text-sm text-slate-600">
        <span className="text-xs text-slate-400">Zoom</span>
        <button
          type="button"
          onClick={() => setZoom((z) => z - 0.1)}
          disabled={zoom <= ZOOM_MIN}
          className="h-7 w-7 rounded-md border border-slate-300 leading-none hover:bg-slate-100 disabled:opacity-40"
          aria-label="Zoom out"
        >
          −
        </button>
        <input
          type="range"
          min={ZOOM_MIN}
          max={ZOOM_MAX}
          step={0.05}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="w-28 accent-emerald-600"
          aria-label="Board zoom"
        />
        <button
          type="button"
          onClick={() => setZoom((z) => z + 0.1)}
          disabled={zoom >= ZOOM_MAX}
          className="h-7 w-7 rounded-md border border-slate-300 leading-none hover:bg-slate-100 disabled:opacity-40"
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          title="Reset to 100%"
          className="w-12 rounded-md px-1 py-1 text-xs tabular-nums hover:bg-slate-100"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={fitAll}
          title="Zoom so every stage fits across the screen"
          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-100"
        >
          Fit all stages
        </button>
      </div>

      {/* the board scrolls on its own, both ways, so the page doesn't have to */}
      <div
        ref={viewport}
        className="board-scroll min-h-80 flex-1 overflow-auto rounded-lg border border-slate-200 bg-white"
      >
        <div className="flex min-h-full w-max items-stretch gap-3 p-2" style={{ zoom }}>
          {stages.map((stage) => {
            const cards = rows.filter((r) => r.stage_id === stage.id);
            const value = sum(cards.map((c) => c.total_value));
            const mrr = sum(cards.map((c) => c.monthly_amount));
            const weighted = stage.probability != null ? (value * Number(stage.probability)) / 100 : null;
            const isOver = over === stage.id;
            return (
              <div
                key={stage.id}
                onDragOver={(e) => {
                  if (!dragging) return;
                  e.preventDefault();
                  setOver(stage.id);
                }}
                onDragLeave={() => setOver((o) => (o === stage.id ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData("text/deal-id");
                  setOver(null);
                  setDragging(null);
                  const deal = rows.find((r) => r.id === id);
                  if (deal && deal.stage_id !== stage.id) void onStageChange(id, stage.id);
                }}
                className={`flex w-72 shrink-0 flex-col rounded-lg transition-colors ${
                  isOver ? "bg-emerald-100 ring-2 ring-emerald-300" : "bg-slate-100"
                }`}
              >
                <div
                  className={`sticky top-0 z-10 rounded-t-lg px-3 pt-2 pb-1 transition-colors ${
                    isOver ? "bg-emerald-100" : "bg-slate-100"
                  }`}
                >
                  <div className="flex items-baseline justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      {stage.label}
                    </h3>
                    <span className="text-xs font-medium text-slate-400">{cards.length}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {fmtMoney(value)} value · {fmtMoney(mrr)}/mo
                    {weighted != null && (
                      <span title={`Weighted at ${stage.probability}% stage probability`}>
                        {" "}· {fmtMoney(weighted)} wtd
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex min-h-16 flex-col gap-2 px-2 pb-2">
                  {cards.length === 0 ? (
                    <p className="px-1 pb-2 text-xs text-slate-400">—</p>
                  ) : (
                    cards.map((deal) => (
                      <DealCard
                        key={deal.id}
                        deal={deal}
                        stage={stage}
                        stages={stages}
                        f={fields}
                        dragging={dragging === deal.id}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/deal-id", deal.id);
                          e.dataTransfer.effectAllowed = "move";
                          setDragging(deal.id);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setOver(null);
                        }}
                        onOpen={() => navigate(`/deals/${deal.id}`)}
                        onStageChange={onStageChange}
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DealCard({
  deal,
  stage,
  stages,
  f,
  dragging,
  onDragStart,
  onDragEnd,
  onOpen,
  onStageChange,
}: {
  deal: DealListRow;
  stage: PipelineStage;
  stages: PipelineStage[];
  f: CardFieldSet;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onOpen: () => void;
  onStageChange: (dealId: string, stageId: string) => Promise<void>;
}) {
  const task = f.next_task ? nextTask(deal.tasks) : undefined;
  const days = f.days_in_stage ? deal.badges?.days_in_stage : null;
  const contact = deal.primary_contact;
  const phone = f.phone ? contact?.primary_phone : null;
  const email = f.email ? contact?.email : null;
  const company = deal.company;
  const location = f.location ? [company?.city, company?.state].filter(Boolean).join(", ") : "";
  const lastContact = f.last_contact ? daysSince(deal.last_contact_date) : null;
  const labels = [
    f.industry && company?.industry?.label,
    f.service && deal.service?.label,
    f.temperature && deal.lead_temperature?.label,
  ].filter(Boolean);
  const fees = f.fees
    ? describeTerms({ oneTimeAmount: deal.one_time_amount, monthlyAmount: deal.monthly_amount, termMonths: deal.term_months })
    : null;
  const showFees = fees != null && (deal.one_time_amount != null || deal.monthly_amount != null);
  const showValue = f.total_value && deal.total_value != null;
  const tags = f.tags ? deal.deal_tags : [];
  const showBadges = f.badges && (deal.badges || deal.is_parked);

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      className={`cursor-grab rounded-md border bg-white p-2.5 text-sm shadow-sm hover:border-emerald-300 active:cursor-grabbing ${
        dragging ? "border-emerald-400 opacity-50" : "border-slate-200"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold text-slate-900">{company?.name ?? contact?.full_name ?? "Unnamed"}</p>
          {f.contact_name && company && contact && (
            <p className="truncate text-xs text-slate-600">
              {contact.full_name}
              {contact.job_title && <span className="text-slate-400">, {contact.job_title}</span>}
            </p>
          )}
        </div>
        {days != null && (
          <span
            className={`shrink-0 text-[11px] ${days > 30 ? "font-semibold text-red-600" : "text-slate-400"}`}
            title="Days in this stage"
          >
            {days}d
          </span>
        )}
      </div>
      <dl className="mt-1 space-y-0.5 text-xs text-slate-600">
        {(phone || email) && (
          <div className="flex flex-wrap gap-x-2">
            {phone && (
              <a
                href={`tel:${phone}`}
                onClick={(e) => e.stopPropagation()}
                className="font-medium text-emerald-700 hover:underline"
              >
                {phone}
              </a>
            )}
            {email && (
              <a
                href={mailtoHref(email)}
                onClick={(e) => e.stopPropagation()}
                className="truncate text-slate-500 hover:underline"
              >
                {email}
              </a>
            )}
          </div>
        )}
        {location && <p className="truncate">{location}</p>}
        {f.campaign && deal.campaign && (
          <p className="truncate text-slate-400" title="Campaign / list">
            {deal.campaign}
          </p>
        )}
        {lastContact != null && (
          <p className={lastContact > 14 ? "font-medium text-red-600" : "text-slate-500"}>
            Last contact {lastContact}d ago
          </p>
        )}
        {labels.length > 0 && <p className="text-slate-500">{labels.join(" · ")}</p>}
      </dl>
      {(showFees || showValue) && (
        <p className="mt-1 flex flex-wrap gap-x-2 text-xs">
          {showFees && <span className="text-slate-600">{fees}</span>}
          {showValue && <span className="font-semibold text-slate-900">{fmtMoney(deal.total_value)} value</span>}
        </p>
      )}
      {task && (
        <p className="mt-1 truncate text-xs text-slate-500">
          ☐ {task.title}
          {task.due_date && <span className="text-slate-400"> · {task.due_date}</span>}
        </p>
      )}
      {(tags.length > 0 || showBadges) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {showBadges && <DealBadges badges={deal.badges} isParked={deal.is_parked} />}
          {tags.slice(0, 3).map((t) => t.tag && <TagChip key={t.tag.id} tag={t.tag} />)}
        </div>
      )}
      {/* keyboard / touch fallback for drag-and-drop */}
      {f.stage_select && (
        <select
          value={stage.id}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => void onStageChange(deal.id, e.target.value)}
          className="mt-2 w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-xs text-slate-600"
          aria-label="Move to stage"
        >
          {stages.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
      )}
    </div>
  );
}
