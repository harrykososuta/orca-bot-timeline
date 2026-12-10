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
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function statSync(path: string): { mtimeMs: number; size: number; isDirectory(): boolean }
  export function mkdirSync(path: string, options?: { recursive?: boolean }): unknown
  export function writeFileSync(path: string, data: string, encoding: 'utf8'): void
  export function renameSync(from: string, to: string): void
}
declare module 'node:os' {
  export function homedir(): string
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
  export function isAbsolute(path: string): boolean
  export function resolve(...parts: string[]): string
}
declare const process: {
  platform: string
  execPath: string
  env: Record<string, string | undefined>
}
