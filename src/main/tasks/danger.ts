/**
 * 危险命令识别：rm -rf、sudo、git push --force、格式化磁盘、dd 写设备、关机等。
 * 返回命中的原因（中文），未命中返回 null。
 */

interface Rule {
  re: RegExp
  reason: string
}

// 命令分隔：行首或 ; & | ( ` $( 之后，可带 env 赋值 / nohup / time 等前缀
const START = String.raw`(?:^|[;&|\n(\x60]|\$\()\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:(?:nohup|time|exec|command|xargs(?:\s+-\S+)*)\s+)*`

const RULES: Rule[] = [
  { re: new RegExp(START + String.raw`sudo\b`), reason: '使用 sudo 提权' },
  { re: new RegExp(START + String.raw`(?:doas|su)\s`), reason: '切换到其他用户 / root' },
  // rm 同时带递归与强制（-rf / -fr / -r -f / --recursive --force）
  {
    re: new RegExp(
      START +
        String.raw`rm\s+(?=(?:[^;&|\n]*\s)?(?:-[A-Za-z]*[rR][A-Za-z]*|--recursive)\b)(?=(?:[^;&|\n]*\s)?(?:-[A-Za-z]*f[A-Za-z]*|--force)\b)`
    ),
    reason: '递归强制删除（rm -rf）'
  },
  { re: new RegExp(START + String.raw`rm\s+(?:-\S+\s+)*(?:/|~|\$HOME|/\*|~/\*)\s*(?:$|[;&|\n])`), reason: '删除根目录或主目录' },
  { re: new RegExp(START + String.raw`git\s+(?:-\S+\s+)*push\b[^;&|\n]*(?:\s--force(?:-with-lease)?\b|\s-[A-Za-z]*f\b|\s\+\S+)`), reason: '强制推送（git push --force）' },
  { re: new RegExp(START + String.raw`git\s+(?:-\S+\s+)*reset\s+[^;&|\n]*--hard\b`), reason: '丢弃本地改动（git reset --hard）' },
  { re: new RegExp(START + String.raw`git\s+(?:-\S+\s+)*clean\s+[^;&|\n]*-[A-Za-z]*f`), reason: '删除未跟踪文件（git clean -f）' },
  { re: new RegExp(START + String.raw`mkfs(?:\.\w+)?\b`), reason: '格式化文件系统（mkfs）' },
  { re: new RegExp(START + String.raw`(?:newfs\w*|fdisk|sfdisk|parted|gdisk|wipefs)\b`), reason: '磁盘分区 / 格式化' },
  { re: /diskutil\s+(?:erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk|reformat|apfs\s+delete\w*)\b/i, reason: '抹掉磁盘（diskutil erase）' },
  { re: /\bdd\b[^;&|\n]*\bof=\/dev\//, reason: 'dd 直接写入设备' },
  { re: />\s*\/dev\/(?:sd[a-z]|disk\d|nvme\d|hd[a-z]|rdisk\d)/, reason: '重定向写入磁盘设备' },
  { re: /\bformat(?:\.com)?\s+[a-z]:/i, reason: '格式化磁盘（format）' },
  { re: /\b(?:Format-Volume|Clear-Disk|Remove-Partition)\b/i, reason: '格式化 / 清除磁盘（PowerShell）' },
  { re: /\bRemove-Item\b[^;&|\n]*-Recurse\b[^;&|\n]*-Force\b|\bRemove-Item\b[^;&|\n]*-Force\b[^;&|\n]*-Recurse\b/i, reason: '递归强制删除（Remove-Item）' },
  { re: /\b(?:rd|rmdir|del)\s+[^;&|\n]*\/s\b[^;&|\n]*\/q\b/i, reason: '递归静默删除（del /s /q）' },
  { re: new RegExp(START + String.raw`(?:shutdown|reboot|halt|poweroff)\b`), reason: '关机 / 重启' },
  { re: /\binit\s+[06]\b/, reason: '关机 / 重启（init）' },
  { re: new RegExp(START + String.raw`(?:chmod|chown)\s+(?:-\S+\s+)*-[A-Za-z]*R[A-Za-z]*\s+(?:\S+\s+)?(?:/|~|\$HOME)\s*(?:$|[;&|\n])`), reason: '递归修改根目录 / 主目录权限' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork 炸弹' },
  { re: /\b(?:curl|wget)\b[^;&\n]*\|\s*(?:sudo\s+)?(?:ba|z|fi|da|k)?sh\b/, reason: '下载脚本直接执行（curl | sh）' },
  { re: /\bcsrutil\s+disable\b|\bspctl\s+--master-disable\b/, reason: '关闭系统安全保护' },
  { re: /\blaunchctl\s+(?:unload|bootout)\s+[^;&|\n]*\/System\//, reason: '卸载系统服务' }
]

/** 识别危险命令。命中返回原因，否则 null */
export function detectDangerousCommand(command: string | undefined | null): string | null {
  if (!command) return null
  const cmd = String(command)
  for (const r of RULES) if (r.re.test(cmd)) return r.reason
  return null
}

export function isDangerousCommand(command: string | undefined | null): boolean {
  return detectDangerousCommand(command) !== null
}
