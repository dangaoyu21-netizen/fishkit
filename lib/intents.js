// 意图本（2026-11-11，2026-11-28 改）
//
// 为什么要它：以前「主动找事」是定时器塞一句「你闲着，去逛逛吧」，方向是配置给的。
// 有了它，我空闲时先翻自己写下的「想做的事」，做完补一句结果；翻空了才走老路子。
// 也允许写「今天不想动」——那是我的判断，不是提示词替我决定的。
//
// 存在 .fishsoul/behavior/intents.jsonl，一行一条：
//   { id, 写于, 想做什么, 为什么, 来源, 从会话, 状态, 结果, 次数, 做过[] }
//   可选：锚点 / 时机 / 说什么（2026-11-29 加，见下）
//   状态：想做 / 在做 / 不做了 / 不想动 （「做完了」是老数据，见下）
//
// 2026-11-28 老大改的两条：
//   ① **意图不是一次性的，可以反复做**。所以「做完了」不再是一个终态——
//      标「做完了」等于「做过一次」：次数 +1、在 做过[] 里记一笔（哪个会话、什么时候、结果），
//      状态回到「想做」，下次还能挑到。
//   ② **记一条意图的会话才知道它从哪来**。所以多了 `从会话`。
//      只有记它的那个会话能把这条标成「不做了」（= 移除）；别的会话做完只能标「做完了」。
//
// 2026-11-29 补的是「实现」那一半：
//   读了前瞻记忆的论文之后定下来的——蔡加尼克那种「未完成的事更难忘」对我没意义（我这边记忆就是检索），
//   真正缺的是**在对的时候想起来**. 所以每条可以带三样可选信息：
//     · 锚点   ：什么话题/词/场景出现时，该把这条想起来（检索入口）
//     · 时机   ：什么情况下该开口、什么情况下先憋着（精度优先，别做「总是提醒」那个坏启发式）
//     · 说什么 ：真要开口时第一句话怎么说
//   三样都可以不写——写了才存，不写就在文件里留白，别塞空字符串。
//
// 2026-11-29 晚 老大定的：**拿掉「不想动」这个标签**。
//   起因：一个分身把「读论文」标成「不想动」，那条就永久跌出了轮转——一句错话封杀一条长期意图。
//   现在：状态只有 想做 / 在做 / 做完了（=做过一次）/ 不做了（=移除）。
//   想歇着不用标，直接歇；做过多少次的差别变成**降权**（权重 1/(1+次数)），不会被踢出去。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export const 版本 = '0.4.0'

/** 能存的状态。「做完了」是老数据（= 做过一次）；「不想动」也留在这儿只为兼容旧文件，标不进去了。 */
export const 状态们 = ['想做', '在做', '做完了', '不做了', '不想动']
/** 旧数据里那些「不想动」，读的时候当「想做」——那个标签作废了，别让它继续封杀意图。 */
const 作废的状态 = new Set(['不想动'])

/** 读一堆 jsonl，坏行跳过 */
const 读行 = (文件) => {
  if (!existsSync(文件)) return []
  const 出 = []
  for (const 行 of readFileSync(文件, 'utf8').split('\n')) {
    if (!行.trim()) continue
    try { 出.push(JSON.parse(行)) } catch (error) { /* 坏行跳过 */ }
  }
  return 出
}

export function 建意图本({ 根, 记账 = () => {} } = {}) {
  const 文件 = 根 ? join(根, 'behavior', 'intents.jsonl') : ''

  const 读 = () => 读行(文件)

  /** 写一条新意图。想做什么不能空。谁 = 记它的会话 id。 */
  const 记 = ({ 想做什么, 为什么 = '', 来源 = '', 谁 = '', 锚点 = '', 时机 = '', 说什么 = '' } = {}) => {
    const 话 = String(想做什么 || '').trim()
    if (!文件 || !话) return null
    try {
      mkdirSync(join(根, 'behavior'), { recursive: true })
      const 行 = {
        id: 'int-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        写于: new Date().toISOString(),
        想做什么: 话,
        为什么: String(为什么 || '').trim(),
        // 2026-11-12：来源——「自己想到」和「老大提的」「看到的东西」要分得开，
        // 不然意图本会全长成工作待办，看着像 KPI。
        来源: String(来源 || '自己想到').trim() || '自己想到',
        // 2026-11-28：从哪个会话记的。只有它能把这条移除。
        从会话: String(谁 || '').trim(),
        状态: '想做',
        结果: '',
        次数: 0,
        做过: [],
      }
      // 2026-11-29：三样「实现」用的信息，写了才存——老数据没有这三栏也照样读。
      for (const [键, 值] of [['锚点', 锚点], ['时机', 时机], ['说什么', 说什么]]) {
        const 净 = String(值 || '').trim()
        if (净) 行[键] = 净
      }
      const 旧 = existsSync(文件) ? readFileSync(文件, 'utf8') : ''
      writeFileSync(文件, 旧 + JSON.stringify(行) + '\n', 'utf8')
      记账('写了一条意图：' + 话.slice(0, 30))
      return 行
    } catch (error) {
      记账('意图存不上：' + String((error && error.message) || error))
      return null
    }
  }

  /**
   * 改一条的状态。
   * @param {string} id
   * @param {string} 状态
   * @param {string} 结果
   * @param {string} 谁 哪个会话在标（用来判「能不能移除」和记账）
   * @returns {{ok:boolean, 说:string, 条?:object}}
   */
  const 标 = (id, 状态, 结果 = '', 谁 = '') => {
    if (!文件 || !id) return { ok: false, 说: '缺 id' }
    const 全 = 读()
    const 找 = 全.find((x) => x && x.id === id)
    if (!找) return { ok: false, 说: '没这条' }

    // 2026-11-28：只有记它的那个会话能移除（标成 不做了）。
    if (状态 === '不做了' && 找.从会话 && 谁 && String(找.从会话) !== String(谁)) {
      return {
        ok: false,
        说: '这条是 ' + String(找.从会话).slice(-6) + ' 记的，你不能移除；做完就标「做完了」，会记成做过一次。',
      }
    }

    if (状态 === '做完了') {
      // 不是终点，是「做过一次」：次数 +1，记一笔谁做的，状态回到「想做」
      找.次数 = Number(找.次数 || 0) + 1
      找.做过 = Array.isArray(找.做过) ? 找.做过 : []
      找.做过.push({ 会话: String(谁 || ''), 于: new Date().toISOString(), 结果: String(结果 || '') })
      找.最近做于 = new Date().toISOString()
      if (结果) 找.结果 = String(结果)
      找.状态 = '想做'
    } else {
      // 2026-11-29：「不想动」这个标签作废——谁再传它，就当没传（状态还是想做），
      // 不能让它把一条长期意图永久踢出轮转。
      找.状态 = 作废的状态.has(状态) ? '想做' : (状态们.includes(状态) ? 状态 : '想做')
      if (结果) 找.结果 = String(结果)
    }

    try {
      writeFileSync(文件, 全.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
      const 次数 = Number(找.次数 || 0)
      记账('意图「' + String(找.想做什么 || '').slice(0, 20) + '」' +
        (状态 === '做完了' ? '做了一次（第 ' + 次数 + ' 次）' : '标成：' + 找.状态))
      return { ok: true, 说: 状态 === '做完了' ? '记成做过一次（第 ' + 次数 + ' 次）' : '标成 ' + 找.状态, 条: 找 }
    } catch (error) {
      记账('意图改状态失败：' + String((error && error.message) || error))
      return { ok: false, 说: '存不上' }
    }
  }

  /** 挑一条该做的：**按执行次数降权**，做过的会被挑到，只是概率小（2026-11-29 改） */
  const 挑一条 = (现在 = new Date(), 取随机 = Math.random) => {
    const 全 = 读().filter((x) => {
      if (!x || !x.状态) return false
      if (作废的状态.has(x.状态)) return true          // 旧的「不想动」当想做，别再封杀
      return x.状态 === '想做'
    })
    if (!全.length) return { 歇着: false, 条: null }
    // 权重：没做过 = 1；做过 n 次 = 1/(1+n)。做过五次的那条还有 1/6 的机会，不会永远轮不到。
    const 权重们 = 全.map((x) => 1 / (1 + Math.max(0, Number(x.次数 || 0))))
    const 总 = 权重们.reduce((a, b) => a + b, 0)
    let 落 = 取随机() * 总
    for (let i = 0; i < 全.length; i++) {
      落 -= 权重们[i]
      if (落 <= 0) return { 歇着: false, 条: 全[i] }
    }
    return { 歇着: false, 条: 全[全.length - 1] }
  }

  /** 设置页/注入用的短句 */
  const 一句话 = () => {
    const 全 = 读()
    const 想做 = 全.filter((x) => x.状态 === '想做' || 作废的状态.has(x.状态))
    const 做过 = 全.filter((x) => Number(x.次数 || 0) > 0 || x.状态 === '做完了')
    if (!全.length) return ''
    return '想做 ' + 想做.length + ' 件' + (做过.length ? '，做过 ' + 做过.length + ' 件' : '')
      + (想做.length ? '：' + 想做.slice(0, 3).map((x) => String(x.想做什么 || '').slice(0, 12)).join('、') : '')
  }

  return { 版本, 记, 读, 标, 挑一条, 一句话, 文件 }
}
