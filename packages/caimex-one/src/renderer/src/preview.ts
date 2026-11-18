// A file on this computer as the preview protocol serves it (main/studio.ts). Only
// folders and files the main process has allowed are served.
export const previewURL = (path: string) => `preview://file${encodeURI(path)}`
