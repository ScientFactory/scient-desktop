/**
 * The state-directory file in which startup recovery records the last version that started its
 * backend. Startup timing reads it from the window's module graph, which must not pull in startup
 * recovery's updates and backend modules.
 * @module lastStartedVersionFile
 */
export const LAST_STARTED_VERSION_FILE = "desktop-last-started-version";
