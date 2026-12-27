/**
 * Get effective config: saved settings override the plug-in's options
 * @param {object} application - Application instance
 * @param {object} [options] - Plugin options
 * @returns {Promise<object>} Options, with effective apiKey and username
 */
export async function getEffectiveConfig(
  application,
  options = application.lastfmConfig,
) {
  let settings;
  try {
    settings = await application.collections
      ?.get("lastfmMeta")
      ?.findOne({ key: "settings" });
  } catch {
    // Fall through to options
  }

  return {
    ...options,
    apiKey: settings?.apiKey || options.apiKey || "",
    username: settings?.username || options.username || "",
  };
}
