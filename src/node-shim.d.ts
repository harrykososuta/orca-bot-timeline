// The few Node APIs the worker uses, so `tsc` checks it without installing @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      env?: Record<string, string | undefined>
      windowsHide?: boolean
      timeout?: number
      maxBuffer?: number
      encoding?: 'utf8'
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): unknown
}
declare module 'node:fs' {
  export function existsSync(path: string | URL): boolean
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
}
declare const process: {
  platform: string
  execPath: string
  env: Record<string, string | undefined>
}
