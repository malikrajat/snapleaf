declare const __APP_VERSION__: string;

/**
 * Application version injected at build time from package.json.
 *
 * package.json is the single source of truth. Change the version there and
 * main, preload, renderer, installer metadata, and tray/About output all follow.
 */
export const APP_VERSION: string = __APP_VERSION__;
