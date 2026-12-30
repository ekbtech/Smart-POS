import { useEffect, useRef, useState } from "react";
import type { IdleScreenSettings } from "./api";

type IdleScreenProps = {
  settings: IdleScreenSettings;
  onWake: () => void;
};

export function IdleScreen({ settings, onWake }: IdleScreenProps) {
  const wakeButton = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    wakeButton.current?.focus();
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    return () => {
      window.clearInterval(clock);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <div className={`idle-screen-overlay idle-screen--${settings.background}`} role="dialog" aria-modal="true" aria-label={`${settings.companyName} screensaver`}>
      <button ref={wakeButton} type="button" className="idle-screen-wake" onClick={onWake}>
        <span className="idle-screen-brand">
          {settings.logoDataUrl && <img className="idle-screen-logo" src={settings.logoDataUrl} alt="" />}
          <span className="idle-screen-company">{settings.companyName}</span>
          <span className="idle-screen-rule" />
          <time className="idle-screen-clock" dateTime={now.toISOString()}>
            {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(now)}
          </time>
          <span className="idle-screen-date">
            {new Intl.DateTimeFormat(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(now)}
          </span>
        </span>
        <span className="idle-screen-prompt">Touch anywhere to continue</span>
      </button>
    </div>
  );
}
