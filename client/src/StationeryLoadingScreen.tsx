import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { useIsFetching } from "@tanstack/react-query";

type NavigationLoadingOverlayProps = { locationKey: string };
type PageLoadErrorBoundaryProps = { children: ReactNode };
type PageLoadErrorBoundaryState = { hasError: boolean };

export function StationeryLoadingScreen() {
  return (
    <div className="stationery-loading-screen" role="status" aria-live="polite">
      <div className="stationery-loading-content">
        <div className="stationery-loading-art" aria-hidden="true">
          <span className="stationery-item stationery-pencil" />
          <span className="stationery-item stationery-exercise-book" />
          <span className="stationery-item stationery-notebook" />
          <span className="stationery-item stationery-pen" />
          <span className="stationery-item stationery-ruler" />
          <span className="stationery-item stationery-eraser" />
          <svg className="stationery-cart" viewBox="0 0 240 180" fill="none">
            <path d="M22 25h23l19 82h119l20-62H54" />
            <path d="m66 47 10 54m23-54 6 54m24-54 2 54m24-54-4 54M61 70h132m-127 19h121" />
            <path d="M70 111h106" />
            <circle cx="91" cy="139" r="10" />
            <circle cx="174" cy="139" r="10" />
          </svg>
        </div>
        <p>Preparing your workspace...</p>
        <span className="stationery-loading-caption">Getting everything ready</span>
      </div>
    </div>
  );
}

export function NavigationLoadingOverlay({ locationKey }: NavigationLoadingOverlayProps) {
  const [visible, setVisible] = useState(false);
  const previousLocationKey = useRef(locationKey);
  const hideTimer = useRef<number | null>(null);
  const maximumTimer = useRef<number | null>(null);
  const active = useRef(false);
  const routeChanged = useRef(false);
  const isFetching = useIsFetching();
  const finish = useRef<() => void>(() => undefined);
  const start = useRef<() => void>(() => undefined);

  useEffect(() => {
    finish.current = () => {
      active.current = false;
      routeChanged.current = false;
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (maximumTimer.current !== null) window.clearTimeout(maximumTimer.current);
      hideTimer.current = null;
      maximumTimer.current = null;
      setVisible(false);
    };
    start.current = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (maximumTimer.current !== null) window.clearTimeout(maximumTimer.current);
      active.current = true;
      routeChanged.current = false;
      setVisible(true);
      maximumTimer.current = window.setTimeout(() => finish.current(), 15_000);
    };
  });

  useEffect(() => {
    const handleNavigationStart = () => start.current();
    window.addEventListener("smartpos:navigation-start", handleNavigationStart);
    window.addEventListener("popstate", handleNavigationStart);
    return () => {
      window.removeEventListener("smartpos:navigation-start", handleNavigationStart);
      window.removeEventListener("popstate", handleNavigationStart);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (maximumTimer.current !== null) window.clearTimeout(maximumTimer.current);
    };
  }, []);

  useEffect(() => {
    if (previousLocationKey.current === locationKey) return;
    previousLocationKey.current = locationKey;
    if (!active.current) start.current();
    routeChanged.current = true;
  }, [locationKey]);

  useEffect(() => {
    if (!active.current || !routeChanged.current) return;
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    if (isFetching > 0) return;
    hideTimer.current = window.setTimeout(() => finish.current(), 180);
  }, [isFetching, locationKey]);

  return visible ? <StationeryLoadingScreen /> : null;
}

export class PageLoadErrorBoundary extends Component<PageLoadErrorBoundaryProps, PageLoadErrorBoundaryState> {
  state: PageLoadErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): PageLoadErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, _errorInfo: ErrorInfo) {
    console.error("Smart POS page failed to load.", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="stationery-load-error" role="alert">
          <div className="stationery-load-error-mark">!</div>
          <h1>This page couldn't be loaded</h1>
          <p>Reload the workspace to try again.</p>
          <button type="button" className="button button-dark" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
        </main>
      );
    }

    return this.props.children;
  }
}
