import { describe, expect, it } from 'vitest'
import {
  AUTO_START_ENTRY_NAME,
  AUTO_START_RUN_KEY,
  buildWindowsAutoStartCommand,
  resolveAutoStartExecutable
} from '../src/main/services/autoStart'

describe('开机自启路径', () => {
  it('使用稳定且唯一的 Windows 登录项名称', () => {
    expect(AUTO_START_ENTRY_NAME).toBe('dev.codextide.monitor')
    expect(AUTO_START_RUN_KEY).toBe(
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    )
  })

  it('便携版使用外层可长期存在的启动器', () => {
    expect(
      resolveAutoStartExecutable(
        'C:\\Users\\tester\\AppData\\Local\\Temp\\portable\\Codex 余量监控.exe',
        'D:\\Tools\\Codex 余量监控-便携版.exe'
      )
    ).toBe('D:\\Tools\\Codex 余量监控-便携版.exe')
  })

  it('安装版和无效便携路径回退到当前可执行文件', () => {
    const installed = 'C:\\Program Files\\Codex 余量监控\\Codex 余量监控.exe'
    expect(resolveAutoStartExecutable(installed, undefined)).toBe(installed)
    expect(resolveAutoStartExecutable(installed, 'relative\\launcher.exe')).toBe(installed)
    expect(resolveAutoStartExecutable(installed, 'D:\\Tools\\launcher.txt')).toBe(installed)
  })

  it('便携版环境变量缺失时，从临时内层进程回退到外层启动器', () => {
    expect(
      resolveAutoStartExecutable(
        'C:\\Users\\tester\\AppData\\Local\\Temp\\portable\\Codex 余量监控.exe',
        undefined,
        'D:\\Tools\\Codex 余量监控-便携版.exe',
        'C:\\Users\\tester\\AppData\\Local\\Temp'
      )
    ).toBe('D:\\Tools\\Codex 余量监控-便携版.exe')
  })

  it('安装版不会把普通父进程误当成启动器', () => {
    const installed = 'C:\\Program Files\\Codex 余量监控\\Codex 余量监控.exe'
    expect(
      resolveAutoStartExecutable(
        installed,
        undefined,
        'C:\\Windows\\explorer.exe',
        'C:\\Users\\tester\\AppData\\Local\\Temp'
      )
    ).toBe(installed)
  })

  it('生成无 shell 拼接的 Windows 登录命令值', () => {
    expect(buildWindowsAutoStartCommand('D:\\Tools\\Codex 余量监控.exe')).toBe(
      '"D:\\Tools\\Codex 余量监控.exe" --autostart'
    )
    expect(() => buildWindowsAutoStartCommand('D:\\bad"name.exe')).toThrow(
      '开机自启程序路径不能包含引号'
    )
  })
})
