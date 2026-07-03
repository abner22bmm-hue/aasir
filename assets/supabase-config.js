(function () {
  "use strict";

  window.AASIR_SUPABASE_CONFIG = {
    url: "SUPABASE_URL_PLACEHOLDER",
    anonKey: "SUPABASE_ANON_KEY_PLACEHOLDER"
  };

  window.createAasirSupabaseClient = function createAasirSupabaseClient() {
    const config = window.AASIR_SUPABASE_CONFIG;
    const isConfigured =
      config &&
      config.url &&
      config.anonKey &&
      !config.url.includes("PLACEHOLDER") &&
      !config.anonKey.includes("PLACEHOLDER");

    if (!isConfigured) {
      throw new Error("Supabase ainda nao foi configurado em assets/supabase-config.js.");
    }

    if (!window.supabase || !window.supabase.createClient) {
      throw new Error("Biblioteca do Supabase nao carregou.");
    }

    return window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        persistSession: true,
        flowType: "pkce"
      }
    });
  };
})();
