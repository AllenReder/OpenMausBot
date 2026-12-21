import { useRef, useState } from "react";
import { CODEX_REPLY_MODELS } from "../../shared/codex-reply";
import { t } from "@/lib/i18n";
import { api, type ConfigStatus } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { FIELD_EDGE, SETTINGS_INPUT, SETTINGS_INLINE_INPUT, SettingRow, Switch } from "./SettingsPrimitives";
import { Select } from "./Select";

export function PiReplySettings({ section = "smartVoice" }: { section?: "smartVoice" | "chatUpdates" }) {
  const config = useStoreSelector(s => s.config);
  const current = config?.[section];
  const updates = section === "chatUpdates";
  const instances = useStoreSelector(s => s.instances);
  const dispatch = useStoreDispatch();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const queue = useRef(Promise.resolve());
  if (!current) return null;
  const title = updates ? t("piReply.updates") : t("piReply.voice");
  const codexTitle = updates ? t("piReply.codexProgress") : t("piReply.codexVoice");
  const models = new Set(instances.filter(i => i.driverKind === "piAgent" && !i.policy)
    .flatMap(i => i.models.options.filter(m => !m.orgBlocked && !m.needsCliUpdate && m.id.includes("/")).map(m => m.id)));
  function save(field: string, value: string | boolean | number) {
    setSaving(true);
    const next = queue.current.then(async () => {
      try {
        const config = await api<ConfigStatus>("/api/config", {
          method: "PUT", body: JSON.stringify({ [section]: { [field]: value } }),
        });
        dispatch({ type: "configStatus", config });
        setDraft(previous => {
          if (previous[field]?.trim() !== String(value)) return previous;
          const copy = { ...previous };
          delete copy[field];
          return copy;
        });
        setError("");
      } catch {
        setError(t("settings.profile.saveError"));
      } finally {
        if (queue.current === next) setSaving(false);
      }
    });
    queue.current = next;
  }
  function edit(field: string, saved: string | number | undefined, label: string) {
    return {
      "aria-label": label, value: draft[field] ?? saved ?? "",
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const value = event.target.value;
        setDraft(previous => ({ ...previous, [field]: value }));
      },
      onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (draft[field] === undefined) return;
        if (!event.target.validity.valid) return setError(t("piReply.invalid"));
        const value = event.target.value.trim();
        save(field, typeof saved === "number" ? Number(value) : value);
      },
    };
  }
  function prompt(field: string, saved: string | undefined, label: string) {
    return <label className="flex flex-col gap-1 text-[13px] text-ink">{label}
      <textarea rows={3} maxLength={4000} placeholder={t("piReply.blank")} {...edit(field, saved, label)}
        className={`w-full resize-y rounded-lg ${FIELD_EDGE} bg-app px-2 py-1.5 text-ink placeholder:text-ink-tertiary focus-visible:outline-focus`} />
    </label>;
  }
  return <>
    <SettingRow title={title} subtitle={updates ? t("piReply.all") : t("piReply.scope")}
      message={error ? <span role="alert" className="text-danger">{error}</span> : saving ? <span role="status" className="sr-only">{t("settings.threads.saving")}</span> : undefined}>
      <Switch checked={current.enabled} disabled={saving} aria-label={title} onClick={() => save("enabled", !current.enabled)} />
    </SettingRow>
    <SettingRow title={codexTitle} subtitle={updates ? t("piReply.codexProgressInfo") : t("piReply.codexVoiceInfo")}>
      <Switch checked={current.codexEnabled === true} disabled={saving} aria-label={codexTitle} onClick={() => save("codexEnabled", !current.codexEnabled)} />
    </SettingRow>
    {(current.enabled || current.codexEnabled) && <div className="flex flex-col gap-3 px-3 py-2">
      {updates ? <>
        {current.enabled && prompt("acknowledgementPrompt", config?.chatUpdates?.acknowledgementPrompt, t("piReply.ack"))}
        {prompt("progressPrompt", config?.chatUpdates?.progressPrompt, t("piReply.progress"))}
      </> : <>
      <SettingRow title={t("piReply.mode")}>
        <Select aria-label={t("piReply.mode")} value={config?.smartVoice?.mode ?? "auto"} disabled={saving} onChange={e => save("mode", e.target.value)}>
          <option value="auto">{t("piReply.auto")}</option>
          <option value="always">{t("piReply.always")}</option>
        </Select>
      </SettingRow>
      {prompt("prompt", config?.smartVoice?.prompt, t("piReply.prompt"))}
      </>}
      <details>
        <summary className="cursor-pointer text-[13px] text-ink-secondary">{t("piReply.more")}</summary>
        {current.codexEnabled && <p className="mt-2 text-[12px] text-ink-secondary">{t("piReply.codexModels")} {CODEX_REPLY_MODELS.join(", ")}</p>}
        {updates && <SettingRow title={t("piReply.interval")}>
          <input className={SETTINGS_INLINE_INPUT} type="number" required min={5000} max={600000} {...edit("intervalMs", config?.chatUpdates?.intervalMs ?? 5000, t("piReply.interval"))} />
        </SettingRow>}
        {current.enabled && <label className="mt-2 flex flex-col gap-1 text-[13px] text-ink">{t("piReply.model")}
          <input className={SETTINGS_INPUT} maxLength={256} list={section + "-models"} placeholder={t("piReply.follow")}
            pattern={String.raw`[^\/\s]+/\S+`} {...edit("model", current.model, t("piReply.model"))} />
          <datalist id={section + "-models"}>{Array.from(models, model => <option key={model} value={model} />)}</datalist>
          <span className="text-[12px] text-ink-secondary">{t("piReply.warning")}</span>
        </label>}
        <SettingRow title={t("piReply.effort")}>
          <Select aria-label={t("piReply.effort")} value={current.effort ?? "low"} disabled={saving} onChange={e => save("effort", e.target.value)}>
            {(["low", "medium", "high"] as const).map(level => <option key={level} value={level}>{t(`model.effort.${level}`)}</option>)}
          </Select>
        </SettingRow>
        <SettingRow title={t("piReply.timeout")}>
          <input className={SETTINGS_INLINE_INPUT} type="number" required min={500} max={30000} {...edit("timeoutMs", current.timeoutMs ?? (updates ? 6000 : 12000), t("piReply.timeout"))} />
        </SettingRow>
      </details>
    </div>}
  </>;
}
