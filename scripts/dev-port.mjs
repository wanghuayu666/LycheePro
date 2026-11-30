// 跨平台：开启开发控制端口后启动开发模式（默认 17322，可用 LIZHI_DEV_PORT 覆盖）
import { spawn } from 'node:child_process'
const env = { ...process.env, LIZHI_DEV_PORT: process.env.LIZHI_DEV_PORT || '17322' }
const child = spawn('npx', ['electron-vite', 'dev'], { stdio: 'inherit', env, shell: process.platform === 'win32' })
child.on('exit', (code) => process.exit(code ?? 0))
