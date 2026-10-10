import { env } from "./config/env";
import { purgeLegacySharedCache } from "./services/api";

App({
  globalData: {
    apiBaseUrl: env.apiBaseUrl,
  },
  onLaunch() {
    purgeLegacySharedCache();
  },
});
