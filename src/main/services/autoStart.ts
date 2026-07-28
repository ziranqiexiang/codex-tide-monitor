import { isAbsolute, normalize, resolve, sep } from 'node:path'

export const AUTO_START_ENTRY_NAME = 'dev.codextide.monitor'
export const AUTO_START_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

export function resolveAutoStartExecutable(
  runningExecutable: string,
  portableExecutable: string | undefined,
  parentExecutable?: string,
  temporaryDirectory?: string
): string {
  const portable = portableExecutable?.trim()
  if (isExecutablePath(portable)) {
    return portable
  }
  const parent = parentExecutable?.trim()
  if (
    temporaryDirectory &&
    isExecutablePath(parent) &&
    isPathInside(runningExecutable, temporaryDirectory) &&
    !isPathInside(parent, temporaryDirectory)
  ) {
    return parent
  }
  return runningExecutable
}

export function buildWindowsAutoStartCommand(executable: string): string {
  if (executable.includes('"')) {
    throw new Error('开机自启程序路径不能包含引号')
  }
  return `"${executable}" --autostart`
}

function isExecutablePath(value: string | undefined): value is string {
  return Boolean(value && isAbsolute(value) && value.toLocaleLowerCase().endsWith('.exe'))
}

function isPathInside(candidate: string, directory: string): boolean {
  const normalizedCandidate = normalize(resolve(candidate)).toLocaleLowerCase()
  const normalizedDirectory = normalize(resolve(directory)).toLocaleLowerCase()
  return (
    normalizedCandidate === normalizedDirectory ||
    normalizedCandidate.startsWith(`${normalizedDirectory}${sep}`)
  )
}
