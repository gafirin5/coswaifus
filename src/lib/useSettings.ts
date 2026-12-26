import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS } from "../admin/seed";
import { ensureState, subscribeState } from "../admin/store";
import type { SiteSettings } from "../admin/types";

/** Public site settings that react to admin edits. */
export function useSiteSettings(): SiteSettings {
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SETTINGS);

  useEffect(() => {
    let active = true;
    const apply = (next: SiteSettings) => {
      if (active) setSettings(next);
    };
    ensureState()
      .then((state) => apply(state.settings))
      .catch(() => undefined);
    const unsubscribe = subscribeState(() => {
      void ensureState().then((state) => apply(state.settings));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return settings;
}
