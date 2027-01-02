// 长命令门禁：纯逻辑，不依赖 Cordis / fs。
import assert from 'node:assert/strict'

import {
	AUTO_PROMOTE_TIMEOUT,
	BACKGROUND_TOOLS,
	longCommandOf,
	longCommandMessage,
	normalizeLongCommandConfig,
	shouldDefer,
} from '../lib/long-command.js'

let passed = 0
let failed = 0

function test(name, fn) {
	try {
		fn()
		passed += 1
		console.log(`  ok  ${name}`)
	} catch (error) {
		failed += 1
		console.log(`  FAIL ${name}`)
		console.log(`       ${error && error.message}`)
	}
}

console.log('long-command')

test('后台类工具含当前 Harness 的 fl_bash 与 run_code（不再只认 pwsh / bash / terminal）', () => {
	assert.deepEqual([...BACKGROUND_TOOLS].sort(), ['bash', 'fl_bash', 'pwsh', 'run_code', 'terminal'])
})

test('30 秒是自动转后台的门槛', () => {
	assert.equal(AUTO_PROMOTE_TIMEOUT, 30000)
})

test('识别装依赖/构建/测试/克隆这类会跑很久的命令', () => {
	for (const command of [
		'npm install',
		'pnpm i',
		'yarn add lodash',
		'pnpm build',
		'npm run build',
		'cargo build --release',
		'go test ./...',
		'pytest -q',
		'docker compose up -d',
		'git clone https://example.com/a/b.git',
		'robocopy D:\\a E:\\b /MIR',
		'ffmpeg -i a.mp4 b.mp4',
	]) {
		assert.notEqual(longCommandOf('pwsh', { command }), undefined, command)
	}
})

test('秒级命令不拦', () => {
	for (const command of ['git status', 'Get-ChildItem', 'node test/test-store.mjs', 'echo hi']) {
		assert.equal(longCommandOf('pwsh', { command }), undefined, command)
	}
})

test('非后台类工具完全不掺和', () => {
	assert.equal(longCommandOf('read', { command: 'npm install' }), undefined)
	assert.equal(longCommandOf('project_docs_write', { command: 'npm install' }), undefined)
})

test('没有 command 参数就放行（语法不同不硬猜）', () => {
	assert.equal(longCommandOf('pwsh', {}), undefined)
	assert.equal(longCommandOf('pwsh', { command: '   ' }), undefined)
})

test('已经带 run_in_background 的调用放行', () => {
	assert.equal(shouldDefer({ command: 'npm install', run_in_background: true }), false)
	assert.equal(shouldDefer({ command: 'npm install', run_in_background: false }), true)
})

test('timeoutMs 不超过 30 秒也算已托底（到点自动移入后台 job）', () => {
	assert.equal(shouldDefer({ command: 'npm install', timeoutMs: 30000 }), false)
	assert.equal(shouldDefer({ command: 'npm install', timeoutMs: 5000 }), false)
	assert.equal(shouldDefer({ command: 'npm install', timeoutMs: 600000 }), true)
	assert.equal(shouldDefer({ command: 'npm install', timeoutMs: '30000' }), true)
})

test('说明文字要求补后台参数，并给出两条退路', () => {
	const matched = longCommandOf('pwsh', { command: 'npm install' })
	const message = longCommandMessage('pwsh', { command: 'npm install' }, matched)
	assert.match(message, /长命令/, message)
	assert.match(message, /pwsh/, message)
	assert.match(message, /run_in_background: true/, message)
	assert.match(message, /timeoutMs: 30000/, message)
})

test('说明文字写清与超时纪律的分工：效率 vs 前台可用', () => {
	const matched = longCommandOf('pwsh', { command: 'npm install' })
	const message = longCommandMessage('pwsh', { command: 'npm install' }, matched)
	assert.match(message, /效率/, message)
	assert.match(message, /前台可用/, message)
	assert.match(message, /超时纪律/, message)
})

test('开关默认开，关掉后不拦任何东西', () => {
	assert.deepEqual(normalizeLongCommandConfig(undefined), { enabled: true, patterns: undefined })
	assert.deepEqual(normalizeLongCommandConfig({}), { enabled: true, patterns: undefined })
	assert.deepEqual(normalizeLongCommandConfig({ longCommandGuard: false }), { enabled: false, patterns: undefined })
})

test('可以用自定义模式覆盖内置清单', () => {
	const config = normalizeLongCommandConfig({ longCommandPatterns: ['dotnet publish'] })
	assert.equal(config.enabled, true)
	assert.notEqual(longCommandOf('pwsh', { command: 'dotnet publish -c Release' }, config.patterns), undefined)
	assert.equal(longCommandOf('pwsh', { command: 'npm install' }, config.patterns), undefined)
})

test('fl_bash / run_code 的长命令同样被识别（command / code 参数都认）', () => {
	assert.notEqual(longCommandOf('fl_bash', { command: 'npm install' }), undefined)
	assert.notEqual(longCommandOf('run_code', { code: 'npm install' }), undefined)
	assert.equal(longCommandOf('run_code', { code: 'git status' }), undefined)
})

test('run_code 的说明提示它没有后台参数，应拆到 pwsh 后台执行', () => {
	const matched = longCommandOf('run_code', { code: 'npm install' })
	const message = longCommandMessage('run_code', { code: 'npm install' }, matched)
	assert.match(message, /run_code/)
	assert.match(message, /pwsh/)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
