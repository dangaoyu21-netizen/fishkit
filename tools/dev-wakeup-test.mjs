// 自发唤醒 · 本地验证（2026-11-29）
// 跑法：node plugins/dsh-fishkit-dev/tools/dev-wakeup-test.mjs

import assert from 'node:assert/strict'
import { 默认, 读设置, 能排, 收拾记录 } from '../lib/wakeup.js'

const 说 = (s) => process.stdout.write(s + '\n')
let 过 = 0
const 查 = (名, fn) => {
  try { fn(); 过 += 1; 说('  ✓ ' + 名) } catch (error) { 说('  ✗ ' + 名 + ' —— ' + String((error && error.message) || error)); process.exitCode = 1 }
}

const 现在 = 1_800_000_000_000
const 分钟 = 60_000

说('== 默认是最小权限 ==')
查('默认值：关、十分钟、每小时 6 次', () => {
  assert.equal(默认.enabled, false)
  assert.equal(默认.最短间隔分钟, 10)
  assert.equal(默认.每小时上限, 6)
})
查('什么都没配置时读出来就是默认（而且是关的）', () => {
  const 设 = 读设置(undefined)
  assert.equal(设.enabled, false)
})
查('乱写的值也能收敛成默认', () => {
  const 设 = 读设置({ enabled: 'yes', 最短间隔分钟: -3, 每小时上限: 0 })
  assert.equal(设.enabled, false, '只有真正的 true 才算开')
  assert.equal(设.最短间隔分钟, 默认.最短间隔分钟)
  assert.equal(设.每小时上限, 默认.每小时上限)
})

说('== 闸门 ①：没开就排不了 ==')
查('没开时，就算从来没排过也拦', () => {
  const 判 = 能排({ 设置: { enabled: false }, 上次: 0, 最近一小时次数: 0, 现在 })
  assert.equal(判.ok, false)
  assert.ok(判.说.includes('没开'), 判.说)
})

说('== 闸门 ②：最短间隔 ==')
const 开 = { enabled: true, 最短间隔分钟: 10, 每小时上限: 6 }
查('从没排过 → 放行', () => {
  assert.equal(能排({ 设置: 开, 上次: 0, 现在 }).ok, true)
})
查('刚排过 1 分钟 → 拦，并说清还差几分钟', () => {
  const 判 = 能排({ 设置: 开, 上次: 现在 - 1 * 分钟, 现在 })
  assert.equal(判.ok, false)
  assert.ok(判.说.includes('还差 9 分钟'), 判.说)
})
查('刚好满 10 分钟 → 放行', () => {
  assert.equal(能排({ 设置: 开, 上次: 现在 - 10 * 分钟, 现在 }).ok, true)
})

说('== 闸门 ③：每小时上限 ==')
查('一小时已经排满 6 次 → 拦', () => {
  const 判 = 能排({ 设置: 开, 上次: 现在 - 60 * 分钟, 最近一小时次数: 6, 现在 })
  assert.equal(判.ok, false)
  assert.ok(判.说.includes('排够了'), 判.说)
})
查('第 6 次之前（5 次）还能排', () => {
  assert.equal(能排({ 设置: 开, 上次: 现在 - 60 * 分钟, 最近一小时次数: 5, 现在 }).ok, true)
})

说('== 记录只留一小时内的 ==')
查('一小时外的旧记录会被清掉', () => {
  const 旧 = 现在 - 2 * 60 * 分钟
  const 新 = 现在 - 5 * 分钟
  const 剩 = 收拾记录([旧, 新, '垃圾', null], 现在)
  assert.deepEqual(剩, [新])
})
查('乱传也不炸', () => {
  assert.deepEqual(收拾记录(undefined, 现在), [])
  assert.deepEqual(收拾记录([], 现在), [])
})

说('')
说(process.exitCode ? '✗ 有没过的' : '✅ 全过（' + 过 + ' 项）')
