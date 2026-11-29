// 自发唤醒 · 本地验证（2026-11-29）
// 跑法：node plugins/dsh-fishkit-dev/tools/dev-wakeup-test.mjs

import assert from 'node:assert/strict'
import { 默认, 读设置, 能排, 收拾记录, 拼唤醒文本 } from '../lib/wakeup.js'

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

// ── 2026-11-29 加：塞消息必须带 source ──
//
// 起因：自唤醒漏了 `source` 字段，DSH 的 v4 格式要求每条消息都有
// 「producer-owned source kind」。少这一个字段，整个会话日志就变成
// 「stored log is corrupt」——打不开（真出过，会话 8b73cb02 差点报废）。
//
// 这条用静态检查：源码里每个 agent.followup( 后面几行必须有 source: { kind:
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const 这里 = dirname(fileURLToPath(import.meta.url))
const lib目录 = join(这里, '..', 'lib')

const 查源码 = (文件名) => {
  const 文 = readFileSync(join(lib目录, 文件名), 'utf8')
  const 行们 = 文.split('\n')
  const 缺 = []
  for (let i = 0; i < 行们.length; i++) {
    if (!/followup\(\s*\{?\s*$/.test(行们[i].trim()) && !/followup\(\{/.test(行们[i])) {
      // 只看真正的调用行；注释里提到 followup 的不算
      if (!/agent\.followup\(/.test(行们[i])) continue
    }
    if (!/agent\.followup\(/.test(行们[i])) continue
    // 往后 12 行里找 source
    const 片 = 行们.slice(i, i + 12).join('\n')
    if (!/source\s*:\s*\{\s*kind\s*:/.test(片)) 缺.push(i + 1)
  }
  return 缺
}

说('')
说('== 每个 followup 都得带 source（2026-11-29 加）==')
查('soul.js 里的 followup 都带 source', () => {
  const 缺 = 查源码('soul.js')
  assert.deepEqual(缺, [], '这几行附近的 followup 没带 source：' + 缺.join(','))
})
查('index.js 里的 followup 都带 source', () => {
  const 缺 = 查源码('index.js')
  assert.deepEqual(缺, [], '这几行附近的 followup 没带 source：' + 缺.join(','))
})

说('== 前缀可自定义（2026-11-29）==')
查('默认前缀就是「（你自己排的下一轮）」', () => {
  assert.equal(默认.前缀, '（你自己排的下一轮）')
  assert.equal(读设置(undefined).前缀, 默认.前缀)
})
查('自定义的前缀读得出来，两头空格会去掉', () => {
  assert.equal(读设置({ 前缀: '  【自己安排】  ' }).前缀, '【自己安排】')
})
查('前缀留空 / 写成别的类型 → 回默认（别让消息没有开场白）', () => {
  assert.equal(读设置({ 前缀: '   ' }).前缀, 默认.前缀)
  assert.equal(读设置({ 前缀: 123 }).前缀, 默认.前缀)
})
查('拼文本：有话说就加一句，没话说只有前缀', () => {
  assert.equal(拼唤醒文本({ 前缀: '【自己安排】' }, '接着读论文'), '【自己安排】：接着读论文')
  assert.equal(拼唤醒文本({ 前缀: '【自己安排】' }, ''), '【自己安排】')
  assert.equal(拼唤醒文本({ 前缀: '【自己安排】' }, '   '), '【自己安排】')
})
查('拼文本：没设前缀时用默认', () => {
  assert.equal(拼唤醒文本({}, '再来一轮'), '（你自己排的下一轮）：再来一轮')
})

说('')
说(process.exitCode ? '✗ 有没过的' : '✅ 全过（' + 过 + ' 项）')

