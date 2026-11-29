// 意图本 · 本地验证（2026-11-11，2026-11-28 按「可以反复做」改过）
// 跑法：node plugins/dsh-fishkit-dev/tools/dev-intents-test.mjs

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { 建意图本 } from '../lib/intents.js'

const 说 = (s) => process.stdout.write(s + '\n')
let 过 = 0
const 查 = (名, fn) => {
  try { fn(); 过 += 1; 说('  ✓ ' + 名) } catch (error) { 说('  ✗ ' + 名 + ' —— ' + String((error && error.message) || error)); process.exitCode = 1 }
}

const 目录 = mkdtempSync(join(tmpdir(), 'fishkit-intents-'))
const 本 = 建意图本({ 根: 目录 })

说('== 空的时候 ==')
查('没写过意图，挑一条是空的', () => {
  const r = 本.挑一条()
  assert.equal(r.歇着, false)
  assert.equal(r.条, null)
})
查('没写过时 一句话 是空串', () => { assert.equal(本.一句话(), '') })

说('== 写和读 ==')
const 甲 = 本.记({ 想做什么: '把切图接进看图流程', 为什么: '省得每次手动喊', 谁: 'session-aaa' })
const 乙 = 本.记({ 想做什么: '看看环世界 RIMAPI 能不能连上', 谁: 'session-aaa' })
查('记返回了一条带 id 的', () => {
  assert.ok(甲 && 甲.id)
  assert.equal(甲.状态, '想做')
})
查('记的时候把「从哪个会话记的」存下来了', () => { assert.equal(甲.从会话, 'session-aaa') })
查('次数和做过都初始化了', () => {
  assert.equal(甲.次数, 0)
  assert.deepEqual(甲.做过, [])
})
查('读得到两条', () => { assert.equal(本.读().length, 2) })
查('想做什么空的不记', () => { assert.equal(本.记({ 想做什么: '   ' }), null) })

说('== 挑哪条（2026-11-29 起是加权随机）==')
const 抽到底 = () => 0            // 取随机固定成 0，等于每次抽第一个；测试里要确定
查('随机数取 0 时，挑写在前面的那条', () => {
  const r = 本.挑一条(new Date(), 抽到底)
  assert.equal(r.条.id, 甲.id)
})
查('没动过之前，再挑还是同一条', () => {
  assert.equal(本.挑一条(new Date(), 抽到底).条.id, 甲.id)
})

说('== 标「做完了」= 做过一次，不是终点（2026-11-28 改）==')
查('标做完了：次数 +1、做过里记一笔、状态回到「想做」', () => {
  const 果 = 本.标(甲.id, '做完了', '接上了，自动切', 'session-bbb')
  assert.equal(果.ok, true)
  const 条 = 本.读().find((x) => x.id === 甲.id)
  assert.equal(条.状态, '想做', '做完不等于消失，下次还能做')
  assert.equal(条.次数, 1)
  assert.equal(条.结果, '接上了，自动切')
  assert.equal(条.做过.length, 1)
  assert.equal(条.做过[0].会话, 'session-bbb', '别的会话做的也要记下来')
})
查('做完之后，随机数高一点会先挑没做过的那件', () => {
  // 甲做了一次（权重 1/2），乙没做过（权重 1）；随机 0.9 时落点落在乙
  assert.equal(本.挑一条(new Date(), () => 0.9).条.id, 乙.id)
})
查('再来一次：次数累到 2', () => {
  本.标(甲.id, '做完了', '第二次')
  assert.equal(本.读().find((x) => x.id === 甲.id).次数, 2)
})
查('做过的不会被踢出去：做五次的那条，抽 200 次里也会中几次，只是少', () => {
  本.标(乙.id, '做完了', '连上了')
  const 甲直 = 本.读().find((x) => x.id === 甲.id)
  const 乙直 = 本.读().find((x) => x.id === 乙.id)
  const 甲次数 = Number(甲直.次数 || 0)
  const 乙次数 = Number(乙直.次数 || 0)
  let 中甲 = 0
  let 共 = 2000
  for (let i = 0; i < 共; i++) {
    const r = 本.挑一条(new Date(), () => Math.random())
    if (r.条.id === 甲.id) 中甲 += 1
  }
  // 甲做得多，权重低，但必须仍有余地
  assert.ok(中甲 > 0, '做过的也得有机会，不能被永久踢出')
  assert.ok(中甲 < 共, '也不能每次都挑同一条')
  assert.ok(甲次数 >= 2 && 乙次数 >= 1)
})

说('== 谁能移除（2026-11-28 加的）==')
查('不是记它的会话，标「不做了」会被拦', () => {
  const 果 = 本.标(甲.id, '不做了', '别人的会话想删', 'session-bbb')
  assert.equal(果.ok, false)
  assert.ok(String(果.说).includes('不能移除'), 果.说)
  assert.equal(本.读().find((x) => x.id === 甲.id).状态, '想做', '被拦住就不该改')
})
查('记它的那个会话可以移除', () => {
  const 果 = 本.标(甲.id, '不做了', '想想还是算了', 'session-aaa')
  assert.equal(果.ok, true)
  assert.equal(本.读().find((x) => x.id === 甲.id).状态, '不做了')
})
查('标不存在的 id 返回 ok:false', () => {
  const 果 = 本.标('int-不存在', '做完了')
  assert.equal(果.ok, false)
  assert.equal(果.说, '没这条')
})
查('状态写错就当归「想做」', () => {
  本.标(乙.id, '乱写的状态')
  assert.equal(本.读().find((x) => x.id === 乙.id).状态, '想做')
})

说('== 「不想动」作废了（2026-11-29 老大定的）==')
查('标「不想动」不再生效，状态还是想做', () => {
  const 歇 = 本.记({ 想做什么: '今天不想动', 为什么: '累了' })
  本.标(歇.id, '不想动')
  assert.equal(本.读().find((x) => x.id === 歇.id).状态, '想做')
})
查('旧文件里已经是「不想动」的条，照样能被挑到（不再封杀）', () => {
  const 老 = 本.记({ 想做什么: '老数据里被标成不想动的' })
  // 直接改盘，模拟旧数据
  const 文件 = join(目录, 'behavior', 'intents.jsonl')
  const 行们 = readFileSync(文件, 'utf8').trim().split('\n').map((s) => JSON.parse(s))
  const 改 = 行们.map((x) => (x.id === 老.id ? { ...x, 状态: '不想动' } : x))
  writeFileSync(文件, 改.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
  const 挑到了 = new Set()
  for (let i = 0; i < 400; i++) {
    const r = 本.挑一条(new Date(), () => Math.random())
    if (r.条) 挑到了.add(r.条.id)
  }
  assert.ok(挑到了.has(老.id), '旧「不想动」不该再把一条意图永久藏起来')
})
查('挑一条 不再返回「歇着」', () => {
  assert.equal(本.挑一条().歇着, false)
})

说('== 一句话 ==')
查('一句话带上件数（做过的算「做过」不叫「做完」）', () => {
  const 话 = 本.一句话()
  assert.ok(话.includes('想做'))
  assert.ok(话.includes('做过'))
})

说('== 锚点 / 时机 / 说什么（2026-11-29 加：实现那一半）==')
const 丙 = 本.记({
  想做什么: '跟老大提一下备份删不删',
  为什么: '两份 1.4G 一直挂着',
  锚点: '老大提起备份或磁盘空间',
  时机: '他问起来、或者闲着没别的事',
  说什么: '那两份 1.4G 备份还留着，删不删？',
  谁: 'session-aaa',
})
查('三样都存下来了', () => {
  assert.equal(丙.锚点, '老大提起备份或磁盘空间')
  assert.equal(丙.时机, '他问起来、或者闲着没别的事')
  assert.equal(丙.说什么, '那两份 1.4G 备份还留着，删不删？')
})
查('不写就不留空字段（别往文件里塞空字符串）', () => {
  assert.equal('锚点' in 乙, false)
  assert.equal('时机' in 乙, false)
  assert.equal('说什么' in 乙, false)
})
查('只写锚点也行，另外两样照样不出现', () => {
  const 丁 = 本.记({ 想做什么: '看观鸟那篇', 锚点: '聊到鸟的时候' })
  assert.equal(丁.锚点, '聊到鸟的时候')
  assert.equal('时机' in 丁, false)
  assert.equal('说什么' in 丁, false)
})
查('老数据（没有这三栏）照样读得出来', () => {
  const 老 = 本.读().find((x) => x.id === 甲.id)
  assert.ok(老)
  assert.equal(老.锚点, undefined)
})
查('空白字符串不算写了', () => {
  const 戊 = 本.记({ 想做什么: '白空格测试', 锚点: '   ', 时机: '' })
  assert.equal('锚点' in 戊, false)
  assert.equal('时机' in 戊, false)
})

rmSync(目录, { recursive: true, force: true })
说('')
说(process.exitCode ? '✗ 有没过的' : '✅ 全过（' + 过 + ' 项）')
