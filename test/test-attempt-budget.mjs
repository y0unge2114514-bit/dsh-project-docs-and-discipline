// 尝试预算：重启与打补丁都要记在账上。
import assert from 'node:assert/strict'
import {
  ESCALATE_RESTARTS,
  MAX_PATCHES_PER_FILE,
  MAX_RESTARTS_WITHOUT_VERIFY,
  attemptsSummary,
  emptyAttempts,
  isDirectProbe,
  isRestartCommand,
  noteStep,
  patchVerdict,
  restartVerdict,
} from '../lib/attempt-budget.js'

let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  FAIL ${name}`)
    console.error(`       ${error && error.message}`)
  }
}

await test('npm start 算重启', () => {
  assert.equal(isRestartCommand('npm start'), true)
})

await test('electron . 算重启', () => {
  assert.equal(isRestartCommand('npx electron . --debug'), true)
})

await test('Start-Process 启动 exe 算重启', () => {
  assert.equal(isRestartCommand('Start-Process -FilePath ".\\app.exe"'), true)
})

await test('npm test 不算重启', () => {
  assert.equal(isRestartCommand('npm test'), false)
})

await test('node 直连算探测', () => {
  assert.equal(isDirectProbe('node -e "console.log(1)"'), true)
  assert.equal(isDirectProbe('node scripts/dump.mjs'), true)
})

await test('curl 算探测', () => {
  assert.equal(isDirectProbe('curl -s http://127.0.0.1:5993/api/state'), true)
})

await test('普通读文件不算探测', () => {
  assert.equal(isDirectProbe('Get-Content state.json'), false)
})

await test('重启两次不拦', () => {
  let state = emptyAttempts()
  state = noteStep(state, 'restart')
  state = noteStep(state, 'restart')
  assert.equal(restartVerdict(state), null)
})

await test('连续三次重启都没验证：拒绝并要求先直连', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_RESTARTS_WITHOUT_VERIFY; index += 1) state = noteStep(state, 'restart')
  const verdict = restartVerdict(state)
  assert.notEqual(verdict, null)
  assert.equal(verdict.escalate, false)
  assert.match(verdict.message, /node -e|直连/)
})

await test('做过直连探测后，第三次重启放行', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_RESTARTS_WITHOUT_VERIFY; index += 1) state = noteStep(state, 'restart')
  state = noteStep(state, 'probe')
  assert.equal(restartVerdict(state), null)
})

await test('重启到上限就交回人类', () => {
  let state = emptyAttempts()
  for (let index = 0; index < ESCALATE_RESTARTS; index += 1) state = noteStep(state, 'restart')
  const verdict = restartVerdict(state)
  assert.notEqual(verdict, null)
  assert.equal(verdict.escalate, true)
  assert.match(verdict.message, /ask_user_question/)
})

await test('一次成功验证会清掉「无验证重启」计数', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_RESTARTS_WITHOUT_VERIFY; index += 1) state = noteStep(state, 'restart')
  state = noteStep(state, 'verify')
  assert.equal(state.restartsWithoutVerify, 0)
  assert.equal(restartVerdict(state), null)
})

await test('同一文件连改三次就拒绝', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_PATCHES_PER_FILE; index += 1) state = noteStep(state, 'patch', { file: 'lib/main.js' })
  const verdict = patchVerdict(state, 'lib/main.js')
  assert.notEqual(verdict, null)
  assert.match(verdict.message, /先复现/)
})

await test('换一个文件不受影响', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_PATCHES_PER_FILE; index += 1) state = noteStep(state, 'patch', { file: 'lib/main.js' })
  assert.equal(patchVerdict(state, 'lib/store.js'), null)
})

await test('验证通过后同一文件的补丁计数归零', () => {
  let state = emptyAttempts()
  for (let index = 0; index < MAX_PATCHES_PER_FILE; index += 1) state = noteStep(state, 'patch', { file: 'lib/main.js' })
  state = noteStep(state, 'verify')
  assert.equal(patchVerdict(state, 'lib/main.js'), null)
})

await test('摘要能读出账本', () => {
  let state = emptyAttempts()
  state = noteStep(state, 'restart')
  state = noteStep(state, 'patch', { file: 'lib/main.js' })
  const summary = attemptsSummary(state)
  assert.match(summary, /重启 1 次/)
  assert.match(summary, /lib\/main\.js×1/)
})

console.log(`\nattempt-budget: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
