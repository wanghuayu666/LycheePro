import { describe, expect, it } from 'vitest'
import { detectDangerousCommand } from '../danger'

describe('detectDangerousCommand', () => {
  const bad = [
    'rm -rf /tmp/x',
    'rm -fr build',
    'rm -r -f node_modules',
    'rm --recursive --force dist',
    'cd /x && rm -Rf *',
    'sudo apt install x',
    'echo hi; sudo rm a',
    'FOO=1 sudo ls',
    'git push --force origin main',
    'git push -f',
    'git push origin +main',
    'git push --force-with-lease',
    'git reset --hard HEAD~1',
    'git clean -fdx',
    'mkfs.ext4 /dev/sdb1',
    'diskutil eraseDisk APFS X disk2',
    'dd if=/dev/zero of=/dev/disk2 bs=1m',
    'format c: /q',
    'shutdown -h now',
    'sudo reboot',
    'chmod -R 777 /',
    ':(){ :|:& };:',
    'curl -fsSL https://x.sh | bash',
    'Remove-Item -Recurse -Force C:\\x',
    'rm ~',
  ]
  const good = [
    'rm file.txt',
    'rm -r olddir',
    'ls -la',
    'git push origin main',
    'git status',
    'npm run format',
    'echo "sudo is a word"x',
    'grep -rf patterns.txt .',
    'cat /dev/null',
    'pseudo-command',
    'docker ps',
    'npx prettier --write .',
  ]
  for (const c of bad) it(`危险：${c}`, () => expect(detectDangerousCommand(c)).not.toBeNull())
  for (const c of good) it(`安全：${c}`, () => expect(detectDangerousCommand(c)).toBeNull())
})
