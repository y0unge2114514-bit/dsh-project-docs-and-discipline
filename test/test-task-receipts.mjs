/**
 * 后台任务回执（0.6.0 4.6）：`collectReceipts({ tasks, seen, limit })`。
 *
 * 为什么需要它：`/api/update` 转成后台任务之后，工具调用立刻返回「已开始」，
 * 人真正关心的是「拉完了没有」。回执必须出现在下一轮系统提示里，而且**只能出现
 * 一次** —— 每轮重复报同一个已完成任务，等于把上下文预算烧在旧消息上。
 */

import assert from 'node:assert/strict'
import { collectReceipts } from '../lib/async-tasks.js'

let passed = 0
let failed = 0

async function test(name, fn) {
	try {
		await fn()
		passed += 1
		console.log(`ok - ${name}`)
	} catch (error) {
		failed += 1
		console.error(`not ok - ${name}`)
		console.error(error && error.stack ? error.stack : error)
	}
}

const done = (id, label, ms = 1500) => ({ id, label, state: 'done', ms, error: null })
const failedTask = (id, label, error = 'fetch_failed') => ({ id, label, state: 'failed', ms: 900, error })
const running = (id, label) => ({ id, label, state: 'running', ms: 0, error: null })

await test('collectReceipts：已完成与已失败都出回执，还在跑的不报', () => {
	const result = collectReceipts({
		tasks: [done('a', '拉取更新'), failedTask('b', '探针'), running('c', '构建')],
		seen: [],
	})
	assert.equal(result.lines.length, 2, `应出 2 条回执，实际 ${result.lines.length}`)
	assert.ok(result.lines[0].includes('拉取更新'), result.lines[0])
	assert.ok(result.lines[0].includes('完成'), result.lines[0])
	assert.ok(result.lines[1].includes('探针'), result.lines[1])
	assert.ok(result.lines[1].includes('失败'), result.lines[1])
	assert.ok(result.lines[1].includes('fetch_failed'), `失败原因要带上，实际 ${result.lines[1]}`)
})

await test('collectReceipts：同一任务第二次不再报（幂等），未结束的不进 seen', () => {
	const first = collectReceipts({ tasks: [done('a', '拉取更新'), running('c', '构建')], seen: [] })
	assert.equal(first.lines.length, 1)
	assert.equal(first.seen.includes('a'), true, '已完成任务应进 seen')
	assert.equal(first.seen.includes('c'), false, '还在跑的任务不能进 seen，否则它完成时会被永久忽略')

	const second = collectReceipts({ tasks: [done('a', '拉取更新'), running('c', '构建')], seen: first.seen })
	assert.equal(second.lines.length, 0, '第二次不该重复报同一个任务')

	const third = collectReceipts({ tasks: [done('a', '拉取更新'), done('c', '构建')], seen: second.seen })
	assert.equal(third.lines.length, 1, '此前还在跑的任务完成后要补报')
	assert.ok(third.lines[0].includes('构建'), third.lines[0])
})

await test('collectReceipts：limit 限制条数，且只把真正报过的 id 记为已见', () => {
	const tasks = [done('a', 'A'), done('b', 'B'), done('c', 'C'), done('d', 'D')]
	const result = collectReceipts({ tasks, seen: [], limit: 2 })
	assert.equal(result.lines.length, 2, `limit=2 时应只报 2 条，实际 ${result.lines.length}`)
	assert.deepEqual(result.seen.sort(), ['a', 'b'], '没报过的 c/d 不能进 seen，否则它们永远等不到回执')
})

await test('collectReceipts：空输入与脏输入返回空结果，不抛', () => {
	assert.deepEqual(collectReceipts({ tasks: [], seen: [] }), { lines: [], seen: [] })
	assert.deepEqual(collectReceipts({ tasks: null, seen: null }), { lines: [], seen: [] })
	assert.deepEqual(collectReceipts({}), { lines: [], seen: [] })
	const dirty = collectReceipts({ tasks: [null, 'x', { id: undefined, state: 'done', label: 'x' }, done('ok', 'OK')], seen: [] })
	assert.equal(dirty.lines.length, 1, `脏记录要跳过，只留合法那一条，实际 ${JSON.stringify(dirty.lines)}`)
	assert.deepEqual(dirty.seen, ['ok'])
})

await test('collectReceipts：seen 里有重复 id 时会去重，不重复累积', () => {
	const result = collectReceipts({ tasks: [done('a', 'A')], seen: ['a', 'a', 'a'] })
	assert.equal(result.lines.length, 0)
	assert.deepEqual(result.seen, ['a'], `seen 应去重，实际 ${JSON.stringify(result.seen)}`)
})

await test('collectReceipts：不修改传入的 tasks/seen（纯函数）', () => {
	const tasks = [done('a', 'A')]
	const seen = ['z']
	const copyTasks = JSON.parse(JSON.stringify(tasks))
	const copySeen = [...seen]
	collectReceipts({ tasks, seen })
	assert.deepEqual(tasks, copyTasks, 'tasks 被改了')
	assert.deepEqual(seen, copySeen, 'seen 被改了')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)