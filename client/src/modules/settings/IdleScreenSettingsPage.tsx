import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, getErrorMessage, type IdleScreenSettings } from "../../api";
import { ErrorBanner, LoadingRows } from "../../shared";

const defaultSettings: IdleScreenSettings = {
  companyName: "Smart POS",
  logoDataUrl: null,
  idleTimeoutSeconds: 300,
  background: "evergreen",
};

const backgroundOptions: Array<{ value: IdleScreenSettings["background"]; label: string }> = [
  { value: "evergreen", label: "Evergreen — brand green" },
  { value: "midnight", label: "Midnight — charcoal" },
  { value: "ocean", label: "Ocean — deep blue" },
  { value: "warm", label: "Warm — soft amber" },
];

export function IdleScreenSettingsPage() {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["idle-screen-settings"],
    queryFn: async () => (await api.get<IdleScreenSettings>("/idle-screen/settings")).data,
  });
  const [draft, setDraft] = useState<IdleScreenSettings>(defaultSettings);
  const [logoError, setLogoError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (values: IdleScreenSettings) => api.put("/idle-screen/settings", values),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ["idle-screen-settings"] });
    },
  });

  const chooseLogo = (file: File | undefined) => {
    setLogoError("");
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setLogoError("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > 50 * 1024) {
      setLogoError("Choose an image smaller than 50 KB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        setLogoError("The selected logo could not be read.");
        return;
      }
      const logoDataUrl = reader.result;
      setDraft((current) => ({ ...current, logoDataUrl }));
      setSaved(false);
    };
    reader.onerror = () => setLogoError("The selected logo could not be read.");
    reader.readAsDataURL(file);
  };

  const update = <K extends keyof IdleScreenSettings>(key: K, value: IdleScreenSettings[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  return <section className="page-content enterprise-page">
    <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-dot" /> POS PERSONALIZATION</div><h1>Idle screen</h1></div></div>
    <div className="enterprise-grid idle-settings-grid">
      <section className="panel enterprise-form-panel">
        <div className="panel-heading"><div><div className="eyebrow">SCREENSAVER SETTINGS</div><h2>Store display</h2></div></div>
        {settings.isPending ? <LoadingRows /> : settings.isError ? <ErrorBanner message={getErrorMessage(settings.error)} onRetry={() => void settings.refetch()} /> : <>
          {save.isError && <ErrorBanner message={getErrorMessage(save.error)} onRetry={() => save.mutate(draft)} />}
          {saved && <div role="status" className="success-banner">Idle screen settings saved.</div>}
          {logoError && <div role="alert" className="error-banner">{logoError}</div>}
          <form className="enterprise-form idle-settings-form" onSubmit={(event) => {
            event.preventDefault();
            setSaved(false);
            save.mutate(draft);
          }}>
            <label>Company name
              <input required maxLength={150} value={draft.companyName} onChange={(event) => update("companyName", event.target.value)} />
            </label>
            <label>Idle timeout
              <select value={draft.idleTimeoutSeconds} onChange={(event) => update("idleTimeoutSeconds", Number(event.target.value))}>
                {[60, 120, 180, 300, 600, 900, 1800, 3600].map((seconds) =>
                  <option key={seconds} value={seconds}>{seconds < 3600 ? `${seconds / 60} minute${seconds === 60 ? "" : "s"}` : "60 minutes"}</option>)}
              </select>
            </label>
            <label>Background
              <select value={draft.background} onChange={(event) => update("background", event.target.value as IdleScreenSettings["background"])}>
                {backgroundOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label>Company logo <small>PNG, JPEG, or WebP · 50 KB maximum</small>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => chooseLogo(event.target.files?.[0])} />
            </label>
            {draft.logoDataUrl && <div className="idle-logo-preview">
              <img src={draft.logoDataUrl} alt="Current company logo" />
              <button type="button" className="button button-light" onClick={() => update("logoDataUrl", null)}>Remove logo</button>
            </div>}
            <button type="submit" className="button button-dark" disabled={save.isPending || !draft.companyName.trim()}>
              {save.isPending ? "Saving…" : "Save idle screen"}
            </button>
          </form>
        </>}
      </section>
      <section className="panel idle-preview-panel">
        <div className="panel-heading"><div><div className="eyebrow">PREVIEW</div><h2>Cashier idle screen</h2></div></div>
        <div className={`idle-preview idle-screen--${draft.background}`}>
          <div className="idle-preview-brand">
            {draft.logoDataUrl && <img src={draft.logoDataUrl} alt="" />}
            <strong>{draft.companyName || "Your company"}</strong>
            <span className="idle-preview-clock">10:24:52</span>
            <small>Monday, December 30, 2026</small>
          </div>
          <span>Touch anywhere to continue</span>
        </div>
        <p className="operation-note">The POS remains open underneath the screensaver. Your active cart and unsaved work are preserved.</p>
      </section>
    </div>
  </section>;
}
