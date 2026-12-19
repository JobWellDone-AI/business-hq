import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAutomationOptions } from "../hooks/useAutomationOptions";
import type { Rule } from "../lib/automationRegistry";
import RulesTab from "./automations/RulesTab";
import RoutingTab from "./automations/RoutingTab";
import CadencesTab from "./automations/CadencesTab";
import ActivityTab from "./automations/ActivityTab";
import HealthTab from "./automations/HealthTab";
import { NAV_LABELS } from "../lib/brand";

const TABS = [
  ["rules", "Automations"],
  ["routing", "Lead routing"],
  ["cadences", "Cadences"],
  ["activity", "Activity"],
  ["health", "Health"],
] as const;
type Tab = (typeof TABS)[number][0];

export default function Automations() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some(([k]) => k === params.get("tab")) ? params.get("tab") : "rules") as Tab;
  const setTab = (t: string) => setParams(t === "rules" ? {} : { tab: t });
  const o = useAutomationOptions({ places: true });
  const [seed, setSeed] = useState<Partial<Rule> | null>(null);
  const clearSeed = useCallback(() => setSeed(null), []);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-6">
        <h1 className="text-2xl font-bold tracking-tight">{NAV_LABELS.automations}</h1>
        <nav className="flex flex-wrap gap-1">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                tab === k ? "bg-emerald-50 text-emerald-700" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>
      {tab === "rules" && <RulesTab o={o} seed={seed} onSeedUsed={clearSeed} />}
      {tab === "routing" && <RoutingTab o={o} />}
      {tab === "cadences" && <CadencesTab o={o} />}
      {tab === "activity" && <ActivityTab />}
      {tab === "health" && (
        <HealthTab
          onCreate={(r) => {
            setSeed(r);
            setTab("rules");
          }}
          onOpenTab={setTab}
        />
      )}
    </div>
  );
}
