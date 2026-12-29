import { useCallback, useEffect, useState } from 'react';
import type { Settings } from '@shared/settings';
import { localeInfo } from '@shared/i18n';
import type {
  AppInfo,
  HotkeyStatus,
  UpdateCheckResult,
  UpdateDismissKind,
  UpdateProgress,
  WhatsNewInfo
} from '@shared/types';
import { api, errorMessage } from './api';

export function useSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.settings
      .get()
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch((reason) => {
        if (alive) setError(errorMessage(reason));
      });
    const unsubscribe = api.settings.onChanged((value) => setSettings(value));
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!settings) return;
    const theme = settings.general.theme;
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
    root.style.colorScheme = theme === 'system' ? 'light dark' : theme === 'contrast' ? 'dark' : theme;
    const locale = localeInfo(settings.general.language);
    root.lang = locale.code;
    root.dir = locale.direction;
    root.style.setProperty('--app-font', locale.fontStack);
  }, [settings]);

  async function update(next: Settings): Promise<Settings | null> {
    setSettings(next);
    try {
      const saved = await api.settings.update(next);
      setSettings(saved);
      setError(null);
      return saved;
    } catch (reason) {
      setError(errorMessage(reason));
      return null;
    }
  }

  async function reset(): Promise<Settings | null> {
    try {
      const value = await api.settings.reset();
      setSettings(value);
      return value;
    } catch (reason) {
      setError(errorMessage(reason));
      return null;
    }
  }

  return { settings, setSettings, update, reset, error };
}

export function useAppInfo() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    let alive = true;
    api.app
      .info()
      .then((value) => {
        if (alive) setInfo(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

const IDLE_PROGRESS: UpdateProgress = {
  state: 'idle',
  received: 0,
  total: 0,
  percent: 0
};

export function useUpdates(autoCheck = false) {
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress>(IDLE_PROGRESS);

  useEffect(() => {
    let alive = true;
    api.updates
      .status()
      .then((value) => {
        if (alive) setResult(value);
      })
      .catch(() => undefined);
    api.updates
      .progress()
      .then((value) => {
        if (alive) setProgress(value);
      })
      .catch(() => undefined);
    const unsubscribe = api.updates.onChanged((value) => {
      if (alive) setResult(value);
    });
    const unsubscribeProgress = api.updates.onProgress((value) => {
      if (alive) setProgress(value);
    });
    if (autoCheck) {
      api.updates
        .check(false)
        .then((value) => {
          if (alive) setResult(value);
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
      unsubscribe();
      unsubscribeProgress();
    };
  }, [autoCheck]);

  const check = useCallback(async (manual = true) => {
    setChecking(true);
    try {
      const value = await api.updates.check(manual);
      setResult(value);
      return value;
    } finally {
      setChecking(false);
    }
  }, []);

  const dismiss = useCallback(async (kind: UpdateDismissKind) => {
    const value = await api.updates.dismiss(kind);
    setResult(value);
    return value;
  }, []);

  const install = useCallback(async () => {
    const value = await api.updates.install();
    setProgress(value);
    return value;
  }, []);

  const download = useCallback(async () => {
    const value = await api.updates.download();
    setProgress(value);
    return value;
  }, []);

  const cancel = useCallback(async () => {
    const value = await api.updates.cancel();
    setProgress(value);
    return value;
  }, []);

  return { result, checking, progress, check, dismiss, install, download, cancel };
}

/**
 * The one-time "What's New" card. It asks the main process after the window is
 * ready, so a first run is recorded without showing a changelog for a version
 * the user never had.
 */
export function useWhatsNew() {
  const [info, setInfo] = useState<WhatsNewInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    api.updates
      .whatsNew()
      .then((value) => {
        if (alive) setInfo(value);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const dismiss = useCallback(async () => {
    setInfo(null);
    await api.updates.markWhatsNewSeen().catch(() => undefined);
  }, []);

  return { info, loading, dismiss };
}

export function useHotkeyStatus() {
  const [statuses, setStatuses] = useState<HotkeyStatus[]>([]);
  useEffect(() => {
    let alive = true;
    api.settings
      .getHotkeyStatus()
      .then((value) => {
        if (alive) setStatuses(value);
      })
      .catch(() => undefined);
    const unsubscribe = api.settings.onHotkeyStatus(setStatuses);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return statuses;
}
