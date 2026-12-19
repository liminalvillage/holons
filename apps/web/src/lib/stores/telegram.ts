import { writable, derived, get } from "svelte/store";
import { browser } from "$app/environment";

// A Telegram user. `id` is the Telegram user id.
export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

// Minimal Telegram Mini App (WebApp) surface used for detection + theming.
export interface TelegramWebApp {
  initData: string;
  initDataUnsafe: {
    query_id?: string;
    user?: {
      id: number;
      first_name: string;
      last_name?: string;
      username?: string;
      photo_url?: string;
    };
    auth_date?: number;
    hash?: string;
    start_param?: string;
  };
  version: string;
  platform: string;
  colorScheme: "light" | "dark";
  themeParams: Record<string, string>;
  isExpanded: boolean;
  ready: () => void;
  expand: () => void;
  close: () => void;
}

// Whether the dashboard runs inside Telegram. `user` and the key fields are
// kept for the components that read them; no sign-in fills them any more.
interface TelegramAuthState {
  isAuthenticated: boolean;
  user: TelegramUser | null;
  isTelegramWebApp: boolean;
  isLoading: boolean;
  error: string | null;
  // The derived signing key for this session (also mirrored into nostrStore).
  nostrPrivateKey: string | null;
  nostrPublicKey: string | null;
}

const initialState: TelegramAuthState = {
  isAuthenticated: false,
  user: null,
  isTelegramWebApp: false,
  isLoading: true,
  error: null,
  nostrPrivateKey: null,
  nostrPublicKey: null,
};

function createTelegramStore() {
  const { subscribe, set, update } = writable<TelegramAuthState>(initialState);

  function detectWebApp(): TelegramWebApp | null {
    if (!browser) return null;
    return (window as any).Telegram?.WebApp ?? null;
  }

  return {
    subscribe,

    /**
     * Note whether the dashboard runs inside Telegram (a Mini App). Nobody
     * signs in here with Telegram: people come through Holons ID with their
     * key, so `user` stays empty and the key's identity is the one in use.
     */
    init: async (): Promise<null> => {
      if (!browser) return null;
      const webApp = detectWebApp();
      const inTelegram = Boolean(
        webApp?.initData && webApp.initData.length > 0,
      );
      if (inTelegram && webApp) {
        try {
          webApp.ready();
          webApp.expand();
        } catch {
          /* not fatal */
        }
      }
      update((state) => ({
        ...state,
        isTelegramWebApp: inTelegram,
        isLoading: false,
      }));
      return null;
    },

    logout: async () => {
      set({ ...initialState, isLoading: false });
    },

    setError: (error: string) => {
      update((state) => ({ ...state, error, isLoading: false }));
    },

    getWebApp: (): TelegramWebApp | null => detectWebApp(),

    getState: (): TelegramAuthState => get({ subscribe }),
  };
}

export const telegramStore = createTelegramStore();

// Derived stores for convenience
export const isAuthenticated = derived(
  telegramStore,
  ($s) => $s.isAuthenticated,
);
export const telegramUser = derived(telegramStore, ($s) => $s.user);
export const isTelegramWebApp = derived(
  telegramStore,
  ($s) => $s.isTelegramWebApp,
);
export const isLoading = derived(telegramStore, ($s) => $s.isLoading);
