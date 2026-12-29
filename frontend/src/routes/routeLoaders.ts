import { lazy, type ComponentType, type LazyExoticComponent } from "react";

type PageModule = { default: ComponentType };

const ROUTE_IMPORTERS: Record<string, () => Promise<PageModule>> = {
  "/login": () => import("../pages/LoginPage"),
  "/": () => import("../pages/DashboardPage"),
  "/editor": () => import("../pages/EditorPage"),
  "/review": () => import("../pages/ReviewPage"),
  "/projects": () => import("../pages/ProjectsPage"),
  "/files": () => import("../pages/FilesAndAssignPage"),
  "/queue": () => import("../pages/QueuePage"),
  "/exports": () => import("../pages/ExportPage"),
  "/accounts": () => import("../pages/AccountsPage"),
  "/admin": () => import("../pages/AdminConsolePage"),
  "/tts": () => import("../pages/TtsPlaceholderPage"),
  "/guide": () => import("../pages/GuidePage"),
};

const prefetched = new Set<string>();

function normalizeRouteKey(routeKey: string): string {
  if (routeKey.startsWith("/editor")) return "/editor";
  return routeKey;
}

/** Prefetch a lazy route chunk on hover/focus without preloading unused pages upfront. */
export function prefetchRoute(routeKey: string): void {
  const key = normalizeRouteKey(routeKey);
  if (prefetched.has(key)) return;
  const loader = ROUTE_IMPORTERS[key];
  if (!loader) return;
  prefetched.add(key);
  loader().catch(() => {
    prefetched.delete(key);
  });
}

function makeLazy(key: string): LazyExoticComponent<ComponentType> {
  return lazy(ROUTE_IMPORTERS[key]);
}

export const lazyPages = {
  LoginPage: makeLazy("/login"),
  DashboardPage: makeLazy("/"),
  EditorPage: makeLazy("/editor"),
  ReviewPage: makeLazy("/review"),
  ProjectsPage: makeLazy("/projects"),
  FilesAndAssignPage: makeLazy("/files"),
  QueuePage: makeLazy("/queue"),
  ExportPage: makeLazy("/exports"),
  AccountsPage: makeLazy("/accounts"),
  AdminConsolePage: makeLazy("/admin"),
  TtsPlaceholderPage: makeLazy("/tts"),
  GuidePage: makeLazy("/guide"),
};
