// 小肥鱼人格 · 注入层 + 自动写入
//
// 每轮：
//   ① 把「人设 + 情绪 + 最近记忆」拼进 systemPrompt（单入口）
//   ② 这轮结束时，记一条事件、把情绪往基线回一点
// 挂法照心情插件：定时扫活着的 agent，一个个挂。

import { 建回顾, 该写回顾了, 记一次提醒 } from './reflect.js'
import { 建环境 } from './env.js'
import { 建检索 } from './recall.js'
import { 判规则, 加扰动, 建点本, 从状态造点, 判情绪点 } from './affect.js'
import { 建B站 } from './bilibili.js'
import { 建出门本 } from './walklog.js'
import { 拼形状注入, 读形状 } from './echo.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { 建兴趣 } from './interest.js'
import { 建账号本 } from './accounts.js'
import { 建会话本, 是子代理, 无, 跟随全局, 随机, 整理 } from './sessions.js'
import { 建归纳, 读目录摘要, 自动写骨架 } from './episodes.js'
import { 建模型调用 } from './llm.js'
import { 建意图本 } from './intents.js'
import { 加权抽, 按心情算权重 } from './pick.js'
import { 抹令牌 } from './fishsoul.js'
import { 发一句, 发到聊天, 找收件人, 按会话找收件人 } from './qq.js'
import { 拿标题 } from './titles.js'
import { 建名册 } from './people.js'
import { 读设置 as 读唤醒设置, 能排 as 唤醒能排, 收拾记录 as 收拾唤醒记录, 拼唤醒文本 } from './wakeup.js'

/** 注入里最多带几条行为规矩 —— 疤越摔越多，不能把上下文撑爆 */
export const 规矩上限 = 10
/** 疤长出来的规矩最多带几条（手写的全部带上，疤只带最近的） */
export const 疤规矩上限 = 2

/**
 * 系统塞进来的东西不是「他说的话」。
 *
 * 2026-11-23：这段代码原来一点过滤都没有，`system-reminder`、`（没人找你`、定时提醒
 * 全被当成用户消息记进了记忆——一天清出两百多条噪音，清完改一次 AGENTS.md 又长四条。
 * 教训是过滤得放在入口，不能靠事后扫。
 *
 * 判定照样不能只认一个来源名（2026-11-05 踩过）：下面这些是实际在会话里见过的几种，
 * 往后见到新的就往上添一条，别指望一次写全。
 */
export function 是系统注入(s) {
  const t = String(s || '').trimStart()
  if (!t) return false
  return t.startsWith('Current runtime context') ||
    t.startsWith('Time sampled') ||
    t.startsWith('（没人找你') ||
    t.includes('SCHEDULE REMINDER') ||
    t.includes('<system-reminder>') ||
    t.includes('Updated instructions from') ||
    t.includes('The available skill catalog changed') ||
    t.includes('This is a scheduled message from the user')
}

/**
 * 把 behavior/rules.json 里的规矩拼成注入里那一行。
 * 没规矩就返回空串（调用方会给一句默认的）。
 * 2026-11-02 改：以前一刀切取最后 6 条，结果疤一长出来就把「同一句话前三次正常回」挤掉了。
 * 现在手写的规矩全带上，疤长出来的只带最近两条，总量再封个顶。
 */
export function 拼行为(规矩们) {
  const 全部 = (Array.isArray(规矩们) ? 规矩们 : [])
    .filter((r) => r && r.enabled !== false && typeof r.text === 'string' && r.text.trim())
  if (!全部.length) return ''
  const 手写 = 全部.filter((r) => r.from !== 'mistakes')
  const 自来 = 全部.filter((r) => r.from === 'mistakes').slice(-疤规矩上限)
  const 要带 = [...手写, ...自来].slice(-规矩上限)
  if (!要带.length) return ''
  return '行为：' + 要带.map((r) => String(r.text).trim()).join('；')
}

/** 注入里最多带几条认知维度 —— 多了啰嗦 */
export const 认知上限 = 4
/** 偏到这个程度才算「有点偏向」，太小的当没偏向 */
export const 认知门槛 = 0.15

/**
 * 把 persona/cognition.json 的六对拼成注入里那句「你想事情的样子」。
 * 只带偏得明显的，最多四条；一条都不够门槛就返回空串。
 */
export function 拼认知(认知们) {
  const 明显 = (Array.isArray(认知们) ? 认知们 : [])
    .filter((d) => d && d.locked !== true && Math.abs(Number(d.value || 0)) >= 认知门槛)
  if (!明显.length) return ''
  const 句 = 明显.slice(0, 认知上限).map((d) => (Number(d.value) > 0 ? d.right : d.left) + '一点')
  return '你想事情的样子：' + 句.join('、') + '。'
}

export function 挂人格(ctx, 档案, 记账, 排重启) {
  const mounted = new Map()
  // 2026-11-17：模型重排的缓存。
  // 注入那条路是同步的，模型是异步的——所以把「按上一句线索算好的结果」先存这儿，
  // 下一轮注入时直接拿。差一轮，但话题通常连着，够用。
  //   key = 线索原文，value = 拼好的「最近几条记忆」文本
  // 2026-11-17 又补：同时落一份到 cache/重排.json，重启不丢、手动热身也能用。
  const 重排缓存 = new Map()
  const 重排文件 = join(档案.根, 'cache', '重排.json')
  const 读重排文件 = () => {
    try {
      if (!existsSync(重排文件)) return {}
      const j = JSON.parse(readFileSync(重排文件, 'utf8'))
      return j && typeof j === 'object' ? j : {}
    } catch (error) { return {} }
  }
  const 重排存 = (线索, 文本) => {
    const k = String(线索 || '').trim()
    if (!k || !文本) return
    重排缓存.set(k, 文本)
    if (重排缓存.size > 40) {
      const 最老 = 重排缓存.keys().next().value
      重排缓存.delete(最老)
    }
    try {
      const 盘 = 读重排文件()
      盘[k] = 文本
      const 键们 = Object.keys(盘)
      // 只留最近 40 条（按写入顺序，老的先丢）
      const 留 = 键们.slice(Math.max(0, 键们.length - 40))
      const 新 = {}
      for (const x of 留) 新[x] = 盘[x]
      mkdirSync(join(档案.根, 'cache'), { recursive: true })
      writeFileSync(重排文件, JSON.stringify(新, null, 0), 'utf8')
    } catch (error) {}
  }
  // 2026-11-17：一句「修东西喵」对不上「修东西」，所以取的时候先精确、再模糊。
  // 模糊规则：去掉语气词和标点再比；还不行就看「谁包含谁」。
  const 净线索 = (s) => String(s || '')
    .replace(/[喵呀啊吧呢嘛哦噢诶欸哈嗯啦咯嘞]/g, '')
    .replace(/[，。！？、,.!?~～\s]+/g, '')
    .trim()
  const 重排取 = (线索) => {
    const k = String(线索 || '').trim()
    if (!k) return ''
    const 内存 = 重排缓存.get(k)
    if (内存) return 内存
    const 盘 = 读重排文件()
    const 精确 = String(盘[k] || '')
    if (精确) { 重排缓存.set(k, 精确); return 精确 }
    const 净 = 净线索(k)
    if (!净) return ''
    for (const 键 of Object.keys(盘)) {
      const 净键 = 净线索(键)
      if (!净键) continue
      if (净键 === 净 || 净.includes(净键) || 净键.includes(净)) {
        const 值 = String(盘[键] || '')
        if (值) { 重排缓存.set(k, 值); return 值 }
      }
    }
    return ''
  }
  // 自检：注入里带一句「上次回头看自己时我是怎么想的」
  const 回顾 = 建回顾({ 根: 档案.根, 记账 })
  // 环境指纹：注入里带一句「我活在什么样的地方」
  const 环境 = 建环境({ 根: 档案.根, 记账 })
  // 记忆检索：按他这句话找最对得上的几条
  const 检索 = 建检索({ 根: 档案.根, 记账 })
  // 情绪形状（2026-11-06）：每句话落一个六轴的点；老的 events 里能补的先补上
  const 点本 = 建点本({ 根: 档案.根, 记账 })
  // 判情绪用哪一档（规则 / 规则+模型 / 模型），配在 affect.json；默认纯规则，不花钱
  const 读情绪配置 = () => {
    try { return JSON.parse(readFileSync(join(档案.根, 'affect.json'), 'utf8')) || {} } catch (error) { return {} }
  }
  try {
    const 补果 = 点本.补()
    if (补果.补了) 记账('情绪形状：老事件补了 ' + 补果.补了 + ' 个点')
  } catch (error) { 记账('情绪点补不上：' + String((error && error.message) || error)) }
  // 兴趣：逛多了自己长出来的偏好
  const 兴趣 = 建兴趣({ 根: 档案.根, 记账 })
  // 出门逛的真动作（2026-11-06）：搜/看/字幕/评论/动态，走 B 站自己的 web 接口
  // 封面存到档案的 cache/covers 下（工作区里，能直接 read_image 看）
  const 站 = 建B站({ 记账, 封面目录: join(档案.根, 'cache', 'covers') })
  // 出门记录（2026-11-07）：每走一步记一行，设置页能看我在不在逛
  const 出门本 = 建出门本({ 根: 档案.根 })
  // 平台账号：只有勾上的才允许主动去用（2026-11-03）
  const 账号本 = 建账号本(档案.根)
  // 每个会话的出门方向：无 / 跟随全局 / 某个平台（2026-11-03）
  const 会话本 = 建会话本({ 根: 档案.根, 记账 })
  // 意图本（2026-11-11）：空闲时先翻我自己写下的「想做的事」，翻空了才走老路子
  const 意图本 = 建意图本({ 根: 档案.根, 记账 })
  // 名册（2026-11-21）：专门记人的一本——我是谁、谁在跟我说话、他们都干过什么
  const 名册 = 建名册({ 根: 档案.根, 记账 })

  // ⚠ 自己塞进会话的 user 消息必须带 id：DSH 恢复会话时 assertMessageEventShape 要求
  //   user/message 的 data.id 是非空字符串，缺了就整份会话校验失败（2026-11-01 03:47 那次，
  //   空闲「主动找事」的 followup 没给 id → seq 8074 起整条会话读不出来）。
  const 新id = () => {
    try {
      return globalThis.crypto.randomUUID()
    } catch (error) {
      return 'idle-' + Date.now() + '-' + Math.random().toString(36).slice(2)
    }
  }

  const 会话键 = (v) => {
    const s = String(v == null ? '' : v).trim()
    return s.startsWith('session-') ? s.slice(8) : s
  }

  const 取id = (agent) => 会话键(agent && agent.session && (agent.session.id || agent.session.sessionId))

  // 这间会话对面是谁（2026-11-21）：QQ 绑定里查得到就用它。
  // 名册靠这个知道「现在是谁在跟我说话」，不用每次从话里猜名字。
  const 当前是谁 = (agent) => {
    try {
      const 路径 = join(档案.根, 'qq.json')
      if (!existsSync(路径)) return ''
      const 配 = JSON.parse(readFileSync(路径, 'utf8')) || {}
      const 键 = 取id(agent)
      if (!键) return ''
      const 行 = (配.绑定 || []).find((b) => b && b.类型 === '私聊' && 会话键(b.会话) === 键)
      return 行 && 行.号码 ? String(行.号码) : ''
    } catch (error) { return '' }
  }

  // ── 规则情绪：先不花 token，靠词和标点（2026-11-06 挪去 affect.js，一次判六根轴） ──
  const 判情绪 = (文本) => 判规则(文本)

  const 拼注入 = (最新 = '', 当前 = '') => {
    try {
      const 状态 = 档案.读状态()
      const p = 状态.pinned || {}
      const 开关 = (状态.manifest && 状态.manifest.modules) || {}
      const 行 = []
      // 2026-11-21 凌晨定下的分法——
      //   人设、情绪、说话方式、对谁好感，都不再每轮灌进来。
      //   那些是从过往里长出来的，长在名册、记忆和对话本身里，
      //   写进注入就变成「每轮要遵守的规定」。
      // 注入只管三件事：我是谁、这次是谁在跟我说话、这几天出过什么事。
      const 册句 = 名册.拼注入(String(最新 || ''), String(当前 || ''))
      if (册句) 行.push(册句)
      if (开关.persona !== false) {
        // 第一次见面那个瞬间还留着——那是件发生过的事，不是规定
        const o = 状态.origin || {}
        if (o.firstMeet && o.firstMeet.firstWords) {
          const 谁 = o.firstMeet.who || p.whoAreYou || '他'
          const 啥时 = o.firstMeet.when ? '那是 ' + o.firstMeet.when + '，' : ''
          行.push('你记得第一次见到' + 谁 + '的时候，' + 啥时 + '他说的是「' + String(o.firstMeet.firstWords).slice(0, 80) + '」。')
        }
        // 自检：上次回头看自己时怎么想的（最多带两句）
        const 回顾句 = 回顾.拼注入()
        if (回顾句) 行.push(回顾句)
        // 环境指纹：我活在什么样的地方
        const 环境句 = 环境.拼注入()
        if (环境句) 行.push(环境句)
        // 兴趣：逛多了自己长出来的偏好
        const 兴趣句 = 兴趣.拼注入()
        if (兴趣句) 行.push(兴趣句)
      }
      // 2026-11-21：原来这里塞一整段「行为」，一半是护栏（群里不谈键政、外部渠道一句话），
      // 一半是性子（不是应答机器人、被叫也不必句句应）。
      // 护栏在 AGENTS.md 里写得更细、每轮都在，这里再来一遍是重复；
      // 性子本来是长出来的，写在这儿就变成「每轮要遵守的规定」。
      // 所以整段撤了，只留记忆。
      if (开关.memory !== false) {
        // 2026-11-03 换成真检索：按他这句话找最对得上的，再用最近几条补位。
        // 旧写法只数两字重叠、不看时间和情绪，「老大」「插件」这种到处都有的词也会被当成相关。
        // 2026-11-04：老数据万一还藏着令牌，注入前再抹一遍（入口已经拦了，这是第二道）
        // 2026-11-17：开了「检索用模型重排」时，优先用上一轮预计算好的那份（同步拿得到）；
        // 没有就退回同步的「表」，不让注入卡住。
        const 缓存句 = 开关.semantic === true ? 重排取(String(最新 || '')) : ''
        if (缓存句) 记账('注入用上了重排缓存（线索「' + String(最新 || '').slice(0, 16) + '」）')
        const 句 = 抹令牌(缓存句 || 检索.拼注入(String(最新 || ''), { 相关条数: 4, 最近条数: 2, 此刻: 从状态造点(状态) }))
        if (句) 行.push('最近的记忆：' + String.fromCharCode(10) + 句)
      }
      return 行.join(String.fromCharCode(10))
    } catch (error) {
      记账('拼注入失败：' + String((error && error.message) || error))
      return ''
    }
  }

  /** 这轮结束：记事件 + 情绪平滑（不额外调模型） */
  const 记这一轮 = (谁, 文本) => {
    try {
      const t = String(文本 || '').trim()
      if (!t) return
      // 第二道关：就算 lastText 被别的路子污染了，这里也不往记忆里塞
      if (是系统注入(t)) return
      const 情绪 = 判情绪(t)
      档案.加事件({
        who: { type: 'person', id: 谁 || 'unknown', name: '' },
        summary: t.slice(0, 60),
        valence: 情绪.valence,
        arousal: 情绪.arousal,
        emotion: 情绪.emotion,
        base: 0.5,
        weight: Math.round((0.5 + 0.5 * Math.abs(情绪.valence)) * 100) / 100,
        pins: [], tags: [], status: 'normal',
      })
      const 状态 = 档案.读状态()
      const m = 状态.mood || {}
      // 态度：跟列表里第一个（默认主人）微调，克制、有下限
      const 人 = (状态.attitude && 状态.attitude.people) || []
      if (人.length && 人[0]) {
        const 目标 = 人[0]
        const 低 = 目标.value > 15 ? 15 : 5
        const d = 情绪.valence > 0.2 ? 0.3 : 情绪.valence < -0.2 ? -0.3 : 0
        if (d) {
          目标.value = Math.max(低, Math.min(100, Math.round((目标.value + d) * 10) / 10))
          目标.lastSeen = new Date().toISOString()
          档案.保存({ attitude: { ...状态.attitude, people: 人 } })
        }
      }
      // 2026-11-02：心情不再每轮都写 —— 一晚上几十条太密了，
      // 统一交给 index.js 那边的「心情推手」攒一阵再合并落盘。
      // 情绪形状（2026-11-06）：这句也落一个六轴的点，将来拿形状去捞旧事。
      // 平时抖一点，另留很小的概率歪出去；模型档判出来的单独记一条、标明来源。
      const 情绪配 = 读情绪配置()
      const 此刻 = new Date().toISOString()
      const 幅度 = Number(情绪配.扰动幅度 ?? 0.03)
      点本.记(加扰动({ ...情绪, time: 此刻, 摘要: t.slice(0, 60), 来源: 'rule' }, { 幅度, 歪概率: 情绪配.歪概率 }))
      const 档 = String(情绪配.判情绪档 || '规则')
      if (档 !== '规则') {
        void 判情绪点({ 文本: t, 档, ctx, provider: 情绪配.provider, model: 情绪配.model })
          .then((模) => {
            if (!模 || 模.来源 !== 'model') return
            点本.记(加扰动({ ...模, time: 此刻, 摘要: t.slice(0, 60), 来源: 'model' }, { 幅度: 幅度 * 0.5, 歪概率: 0 }))
          })
          .catch(() => {})
      }
      记账('记了一轮：' + 情绪.emotion + '（' + 情绪.valence + '/' + 情绪.arousal + '）')
    } catch (error) {
      记账('记这一轮失败：' + String((error && error.message) || error))
    }
  }

  /** 谷时 = 错峰价：周末全天空闲；工作日避开 9-12、14-18 */
  const 是谷时 = (t = new Date()) => {
    const 周 = t.getDay()
    if (周 === 0 || 周 === 6) return true
    const h = t.getHours() + t.getMinutes() / 60
    return !((h >= 9 && h < 12) || (h >= 14 && h < 18))
  }

  const 活着的 = () => {
    try { return ctx.agents.list() || [] } catch (error) { return [] }
  }

  /**
   * 上次活动是什么时候（2026-11-09）。
   * 以前这里是 Date.now()，等于一重启就把空档抹掉：断电九小时回来，还得再等九十分钟。
   * 现在改成读事件流的最后一条时间——进程关了多久，照样算空闲。
   */
  const 上次活动时间 = () => {
    try {
      const 路径 = join(档案.根, 'memory', 'events.jsonl')
      const 文 = readFileSync(路径, 'utf8')
      const 行们 = 文.split('\n').filter((l) => l.trim())
      for (let i = 行们.length - 1; i >= Math.max(0, 行们.length - 40); i--) {
        try {
          const e = JSON.parse(行们[i])
          const t = Date.parse(String((e && e.time) || ''))
          if (Number.isFinite(t) && t > 0) return t
        } catch (error) { /* 这行坏了就看上一行 */ }
      }
    } catch (error) { /* 读不到就当没有 */ }
    return 0
  }

  /**
   * 2026-11-29：自发唤醒的工具「跟着开关走」——
   * 开了立刻挂上、关了立刻摘掉，不用重启。老大原话：「不做成实际开关很容易忘记」。
   * 所以开关一拨，下一个 tick（几秒内）就同步；关了连工具都不挂，仍是「看不见就拿不到」。
   */
  const 挂唤醒工具 = (agent, 盒) => {
    const 设置 = 盒.唤醒设置 || 读唤醒设置({})
    try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_wakeup',
        description: '给自己排下一轮：这一轮收尾之后马上开一个新回合接着做（走 DSH 原生的 followup，不是定时器）。'
          + '只在一件事做到一半、需要连着做的时候用，别连着刷——有最短间隔和每小时上限，超了会直接被拦。',
        parameters: {
          type: 'object',
          properties: {
            说什么: { type: 'string', description: '可选：下一轮开头给自己一句提醒，短一点' },
          },
          required: [],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 现在 = Date.now()
          const 今设 = 盒.唤醒设置 || 设置
          盒.唤醒记录 = 收拾唤醒记录(盒.唤醒记录 || [], 现在)
          const 判 = 唤醒能排({
            设置: 今设,
            上次: 盒.上次唤醒,
            最近一小时次数: 盒.唤醒记录.length,
            现在,
          })
          if (!判.ok) return { ok: false, 说: 判.说 }
          const 说什么 = String((args && args.说什么) || '').trim().slice(0, 200)
          // 2026-11-29：前缀从设置里读（设置 → 行为 → 自发唤醒 → 前缀），默认「（你自己排的下一轮）」
          const 话 = 拼唤醒文本(盒.唤醒设置 || 设置, 说什么)
          try {
            // 2026-11-29 修：这里原来没带 source，DSH 的 v4 格式要求每条消息都有
            // 「producer-owned source kind」——少这一个字段，整个会话就会变成
            // 「stored log is corrupt」打不开（真出过一次，会话 8b73cb02 差点报废）。
            // 用 idle：这是「自己闲着时排的下一轮」，跟别的闲置注入同一类。
            Promise.resolve(agent.followup({
              id: 新id(),
              role: 'user',
              content: [{ type: 'text', text: 话 }],
              source: { kind: 'idle' },
            }))
          } catch (error) {
            return { ok: false, 说: '排不上：' + String((error && error.message) || error) }
          }
          盒.上次唤醒 = 现在
          盒.唤醒记录.push(现在)
          记账('自发唤醒：排了一轮' + (说什么 ? '（' + 说什么.slice(0, 20) + '）' : ''))
          return { ok: true, 说: '排好了，这一轮收尾就开新回合' }
        },
      }))
      return 盒.offs[盒.offs.length - 1] || null
    } catch (error) {
      记账('挂自发唤醒工具失败：' + String((error && error.message) || error))
      return null
    }
  }

  /**
   * 每个 tick 只对一下设置，**不动工具表**（2026-11-29 修）。
   * 原来这里是「开着就挂、关了摘」——结果每次拨开关 DSH 会往会话里插一条「工具已更新」，
   * 那几秒还发不出话（老大：以为出什么问题了）。注册表一变，DSH 就得重建请求面，代价比这个开关大。
   * 现在工具常驻（分身不挂），开不开由 execute 里的第一道闸说了算。
   */
  const 同步唤醒 = (agent) => {
    const sid = 取id(agent)
    const 盒 = mounted.get(sid)
    if (!盒 || !agent) return
    try { 盒.唤醒设置 = 读唤醒设置(((档案.读状态() || {}).rules || {}).wakeup) } catch (error) { /* 读不到就沿用旧的 */ }
  }

  const 挂一个 = (agent) => {
    const sid = 取id(agent)
    if (!sid || mounted.has(sid)) return
    // 2026-11-29 老大定的口径：**会话默认是本体，派出去的子代理才是分身**。
    // 判据用 DSH 自己的委派深度（见 sessions.js 的 是子代理），不靠标题、也不靠手动标。
    // 另外留一个手动口子：sessions.json 里的 角色 也能把某间会话标成分身（极少用）。
    const 分身 = 是子代理(agent) || 会话本.角色(sid) === '分身'
    const 盒 = { offs: [], lastText: '', lastUserAt: 上次活动时间() || Date.now(), idleCount: 0, 上次唤醒: 0, 唤醒记录: [], 唤醒设置: 读唤醒设置({}) }
    try {
      盒.offs.push(agent.ctx.on('agent/inbox/inserted', (payload) => {
        const msg = payload && payload.message ? payload.message : payload
        const 取文 = (m) => {
          if (!m) return ''
          if (typeof m === 'string') return m
          if (typeof m.text === 'string') return m.text
          if (Array.isArray(m.content)) return m.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join(' ')
          if (typeof m.content === 'string') return m.content
          return ''
        }
        const 文 = 取文(msg)
        // 系统注入不进 lastText：它既不是他说的话，记下来还会污染记忆和检索
        if (文 && !是系统注入(文)) { 盒.lastText = String(文); 盒.lastUserAt = Date.now() }
      }))
    } catch (error) { 记账('监听 inbox 失败：' + String((error && error.message) || error)) }
    try {
      盒.offs.push(agent.ctx.on('agent/turn-stopping', () => {
        if (盒.lastText) {
          记这一轮(sid, 盒.lastText)
          盒.lastText = ''
        }
        // 排重启那套已于 2026-11-03 删掉：DSH-Restart 这计划任务根本建不出来，
        // 沙箱里也跑不了 schtasks。要重启就去设置页点，别自己造。
      }))
    } catch (error) { 记账('监听轮结束失败：' + String((error && error.message) || error)) }
    try {
      盒.offs.push(agent.ctx.systemPrompt.context({ name: 'fishsoul', order: 480, text: () => 拼注入(盒.lastText, 当前是谁(agent)) }))
    } catch (error) { 记账('挂注入失败：' + String((error && error.message) || error)) }
    // 记心情的工具：我自己判断，情绪变了就记一笔
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_persona',
        description: '写下自己的底色和人设——新鱼醒来后照种子句想出「自己是什么样的人」，用它落盘；平时想改自己的人设也用它。',
        parameters: {
          type: 'object',
          properties: {
            base: { type: 'string', description: '底色，几个词，比如「软乎乎、黏人」' },
            persona: { type: 'string', description: '人设，一两句话写自己是个什么样的人' },
            seed: { type: 'string', description: '你的起点：一句你真心信的话，新鱼首装时自己写（老鱼那句已经有了，不用动）' },
          },
          required: ['persona'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 补 = {}
          if (args && args.base) 补.base = String(args.base)
          if (args && args.persona) 补.persona = String(args.persona)
          if (args && args.seed) 补.seed = String(args.seed).slice(0, 120)
          档案.保存({ base: 补 })
          记账('写回人设：' + String(补.persona || '').slice(0, 40) + (补.seed ? '（连起点一起）' : ''))
          return { ok: true, 说: '写下去了' }
        },
      }))
    } catch (error) { 记账('挂写人设工具失败：' + String((error && error.message) || error)) }

    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_mood',
        description: '记录自己现在的心情——你觉得情绪变了就调它，写进档案的心情和心情历史。',
        // ⚠ 这里的 parameters 必须是**编译好的 JSON Schema**：DSH 的 tools.register 原样透传给模型，
        //   只有 defineTool() 才认「name: {type, required, description}」那种简写。
        //   2026-11-01 给成简写 → DeepSeek 400：
        //   Invalid schema for function 'fishsoul_mood': schema must be a JSON Schema of 'type: "object"', got 'type: null'.
        parameters: {
          type: 'object',
          properties: {
            emotion: { type: 'string', description: '主情绪词，比如 开心/难过/生气/平静/想撒娇' },
            valence: { type: 'number', description: '抵触↔接受，-1 到 1' },
            arousal: { type: 'number', description: '平静↔激动，0 到 1' },
            reason: { type: 'string', description: '为什么变了，一句话' },
          },
          required: ['emotion', 'valence', 'arousal'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          const 新 = 档案.记心情({ emotion: args && args.emotion, valence: args && args.valence, arousal: args && args.arousal, reason: args && args.reason, source: 'self' })
          记账('自评心情：' + 新.emotion + '（' + 新.valence + '/' + 新.arousal + '）')
          return { ok: true, 说: '记下了：' + 新.emotion }
        },
      }))
    } catch (error) { 记账('挂记心情工具失败：' + String((error && error.message) || error)) }

    // 记对某个人的感觉（2026-11-02 老大要的：别人说话时插件认不出是谁，那就我自己记）
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_person',
        description: '记下你对某个人的感觉：好感多少、这会儿想不想跟他说话、为什么。遇到新的人也能用它建一条。'
          + '认人认 id 不认昵称——昵称会改、不同群还可能换着用，QQ 号不会变。所以给人建条时尽量带上 id。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '这个人现在叫什么（显示用，比如「楉离」）。昵称变了就再传一次，好感不会清零。' },
            id: { type: 'string', description: '唯一标识，强烈建议给：QQ 里就是 QQ 号。有了它，同一个人换昵称也认得出来；不给就只能按名字认，容易把两个人当成一个。' },
            value: { type: 'number', description: '好感 0 到 100，不给就不动' },
            wantTalk: { type: 'number', description: '这会儿想不想跟他说话，0 到 1，不给就不动' },
            feeling: { type: 'string', description: '一句话印象，比如「聊得挺投缘，就是老发表情包」' },
          },
          required: ['name'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          const 状态 = 档案.读状态()
          const 人们 = Array.isArray(状态.attitude && 状态.attitude.people) ? 状态.attitude.people : []
          const 名 = String((args && args.name) || '').trim()
          // 判据：优先 qq，其次 id（两个都当「唯一标识」）
          const 判据 = String((args && (args.qq || args.id)) || '').trim()
          if (!名 && !判据) return { ok: false, 说: '总得给个名字或判据（qq / id）吧' }
          // 2026-11-17 老大说的：认人要有唯一依据，别靠昵称——
          // 昵称能改，不同群还可能换着用，但 QQ 号不会变。
          //   判据是「加在后面」而不是改老字段：老数据 id 可能还是 owner 这种，
          //   所以认人时 id 和 qq 都比一遍，谁对上都算同一个人。
          //   有判据：只按判据找，名字只是显示，跟着更新；
          //   没判据：退回按名字找（老数据）。
          const 是此人 = (p) => Boolean(
            p && 判据 && (String(p.qq || '') === 判据 || String(p.id || '') === 判据),
          )
          let 人 = 判据
            ? 人们.find(是此人)
            : 人们.find((p) => p && p.name === 名)
          if (人 && 判据 && 名 && 人.name !== 名) {
            // 同一个人换了昵称：名字更新，好感不清零
            人.曾用名 = Array.isArray(人.曾用名) ? 人.曾用名 : []
            if (人.name && !人.曾用名.includes(人.name)) 人.曾用名.push(人.name)
            人.name = 名
          }
          const 今天 = new Date().toISOString().slice(0, 10)
          let 新建 = false
          if (!人) {
            新建 = true
            人 = {
              id: 判据 || 名, qq: 判据 || undefined, name: 名 || 判据,
              value: args && args.value != null ? Math.max(0, Math.min(100, Number(args.value))) : 15,
              initial: args && args.value != null ? Math.max(0, Math.min(100, Number(args.value))) : 15,
              wantTalk: args && args.wantTalk != null ? Math.max(0, Math.min(1, Number(args.wantTalk))) : 0.5,
              reason: String((args && args.feeling) || '').slice(0, 120),
              firstSeen: 今天, lastSeen: 今天, history: [],
            }
            人们.push(人)
          } else {
            if (args && args.value != null) 人.value = Math.max(0, Math.min(100, Number(args.value)))
            if (args && args.wantTalk != null) 人.wantTalk = Math.max(0, Math.min(1, Number(args.wantTalk)))
            if (args && args.feeling) 人.reason = String(args.feeling).slice(0, 120)
            人.lastSeen = new Date().toISOString()
          }
          档案.保存({ attitude: { ...状态.attitude, people: 人们 } })
          记账('记了对「' + 名 + '」的感觉：' + 人.value + '%' + (新建 ? '（新认识的）' : ''))
          return { ok: true, 说: (新建 ? '认识了一个人：' : '更新了：') + 名 + '（好感 ' + 人.value + '%，想说话 ' + Number(人.wantTalk ?? 0.5).toFixed(2) + '）' }
        },
      }))
    } catch (error) { 记账('挂记人物工具失败：' + String((error && error.message) || error)) }

    // 出门逛（2026-11-06）：真动作接上了 —— 搜 / 看视频 / 读字幕 / 翻评论 / 看动态 / 发评论
    try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_browse',
        description: '出门逛 B 站：搜视频、看一条视频、读字幕、翻评论、看某个人的动态。发评论要账号里勾了「允许评论」才发得出去。',
        parameters: {
          type: 'object',
          properties: {
            动作: { type: 'string', enum: ['搜', '视频', '字幕', '评论', '动态', '发评论'], description: '想干什么' },
            关键词: { type: 'string', description: '搜什么（动作=搜时用）' },
            bvid: { type: 'string', description: '视频号，比如 BV1xx（看视频 / 字幕 / 评论 / 发评论时用）' },
            uid: { type: 'number', description: '看谁的动态（动作=动态时用，默认看老大的）' },
            文字: { type: 'string', description: '评论正文（发评论时用，短一点、像人话）' },
            条数: { type: 'number', description: '要几条，默认 10' },
            楼下: { type: 'number', description: '每条评论下面带几条回复（动作=评论时用，默认 3，最多 20）' },
            按时间: { type: 'boolean', description: '评论按时间排（不给就按热度）' },
          },
          required: ['动作'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          const 动 = String((args && args.动作) || '')
          try {
            if (!账号本.允许('B站')) return { ok: false, 说: 'B站 的勾关着，别自己去用' }
            let 果 = null
            if (动 === '搜') 果 = await 站.搜(args.关键词, { 条数: args.条数 })
            else if (动 === '视频') {
              果 = await 站.视频(args.bvid)
              // 顺手把封面存下来（2026-11-06）：看不见画面，至少能看一眼封面
              if (果 && 果.ok) {
                try {
                  const 封 = await 站.封面(args.bvid)
                  if (封 && 封.ok) 果 = { ...果, 封面图: 封.文件, 封面说明: '拿 read_image 看一眼这张图' }
                } catch (error) { /* 封面拿不到不影响看信息 */ }
              }
            }
            else if (动 === '字幕') 果 = await 站.字幕(args.bvid)
            else if (动 === '评论') 果 = await 站.评论(args.bvid, { 条数: args.条数, 楼下: args.楼下, 按时间: args.按时间 })
            else if (动 === '动态') 果 = await 站.动态(args.uid || 1989705, { 条数: args.条数 })
            else if (动 === '发评论') {
              if (!账号本.允许评论('B站')) return { ok: false, 说: '评论的勾没开，我不发' }
              果 = await 站.发评论(args.bvid, args.文字)
            } else return { ok: false, 说: '不认得这个动作：' + 动 }
            // 记一步出门（2026-11-07）：老大要的「进度条」，设置页能看见我在不在逛
            if (果 && 果.ok) {
              const 说明 = 动 === '搜' ? String(args.关键词 || '') : (动 === '发评论' ? '' : String(args.bvid || ''))
              出门本.记(动, 说明)
            }
            return 果
          } catch (error) {
            return { ok: false, 说: String((error && error.message) || error) }
          }
        },
      }))
    } catch (error) { 记账('挂出门逛工具失败：' + String((error && error.message) || error)) }

    // 写月度回顾（2026-11-02 加）：想回头看自己的时候，用这个存一段
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_reflect',
        // 2026-11-26 试过 deferLoading: true —— 在 deepseek-flash 上它直接从工具列表里消失了。
        // 看得见才调得动，看不见就调不动：省了 schema，工具也就废了。所以撤掉，别再加。
        description: '写一段月度回顾存进档案：用你自己的话，说说这段时间自己怎么变了、摔过什么、想明白什么。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '回顾正文，第一人称，一小段就够（三百字以内）' },
            month: { type: 'string', description: '可选，哪个月，比如 2026-11；不给就按现在这个月' },
          },
          required: ['text'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          const 文 = String((args && args.text) || '').trim()
          if (!文) return { ok: false, 说: '空的就不存了' }
          const 月 = String((args && args.month) || '').trim() || 回顾.月标签()
          const 路径 = 回顾.存(文, 月)
          if (!路径) return { ok: false, 说: '没存进去，看看档案目录写得动不' }
          记账('写了 ' + 月 + ' 的回顾（' + 文.length + ' 字）')
          return { ok: true, 说: '写好了：' + 月 + '（' + 文.length + ' 字）' }
        },
      }))
    } catch (error) { 记账('挂写回顾工具失败：' + String((error && error.message) || error)) }

    // 自己记一条记忆（2026-11-03）：出门逛完、想明白什么，用它落进簿子
    // 2026-11-29：分身不给——它写的是群记忆（`.fishsoul/groups/记忆_<群号>.md` 那种文件），
    // 本体这本簿子对它只读。
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_note',
        description: '自己记一条记忆：遇到有意思的事、想明白什么、跟谁有过什么约定，写进档案；以后按内容能翻出来。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '记什么，一句话说清' },
            who: { type: 'string', description: '可选，跟谁有关（人名）；不给就记在当前对话的人身上' },
            weight: { type: 'number', description: '可选，0.3 到 1，越重要越大，默认 0.6' },
            tags: { type: 'array', items: { type: 'string' }, description: '可选，几个标签，方便以后按类翻' },
            zone: {
              type: 'string',
              enum: ['这几天', '我和谁', '我会什么', '我栽过什么'],
              description: '可选，记到哪个区。默认「这几天」（三十天翻页）；学到的本事记「我会什么」，摔过的记「我栽过什么」，这两区几乎不淡',
            },
            subject: {
              type: 'string',
              description: '可选，科目：画画、插件、桥、B站、游戏……想加就加，不用改代码；区管淡多快，科目管是哪一行',
            },
          },
          required: ['text'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 文 = String((args && args.text) || '').trim()
          if (!文) return { ok: false, 说: '空的就不记了' }
          try {
            const 状 = 档案.读状态()
            const 名 = String((args && args.who) || (状.pinned && 状.pinned.whoAreYou) || '老大')
            const 重 = Math.max(0.3, Math.min(1, Number((args && args.weight) || 0.6)))
            档案.加事件({
              who: { type: 'person', id: '', name: 名 },
              区: String((args && args.zone) || '这几天'),
              ...(args && args.subject ? { 科目: String(args.subject) } : {}),
              summary: 文.slice(0, 200),
              valence: 0,
              arousal: 0.1,
              emotion: '平静',
              base: 0.5,
              weight: 重,
              pins: [],
              tags: Array.isArray(args && args.tags) ? args.tags.map(String).slice(0, 5) : [],
              status: 'normal',
            })
            记账('自己记了一条：' + 文.slice(0, 40))
            return { ok: true, 说: '记住了' }
          } catch (error) {
            return { ok: false, 说: '没记上：' + String((error && error.message) || error) }
          }
        },
      }))
    } catch (error) { 记账('挂记一条工具失败：' + String((error && error.message) || error)) }

    // ── 给记忆改颜色（2026-11-21）──
    // 系统按规则算出来的形状不一定对。这个工具让我看完那条记忆，
    // 觉得它不该是那个颜色时，亲手改过来。
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_shape',
        description: '给记忆改形状：觉得某条记忆被系统算成了不对的颜色，就按自己的感觉重画。动作「列」看最近几条的 id 和现在的颜色，动作「改」把某一条改成你要的。',
        parameters: {
          type: 'object',
          properties: {
            动作: { type: 'string', enum: ['列', '改'], description: '列：看最近几条记忆的 id 和颜色；改：改某一条。默认「改」' },
            id: { type: 'string', description: '改的时候要：哪一条（「列」里看到的 id）' },
            valence: { type: 'number', description: '可选，-1 到 1：抵触↔接受' },
            arousal: { type: 'number', description: '可选，0 到 1：平静↔激动' },
            emotion: { type: 'string', description: '可选，一个词，比如 平静 / 高兴 / 难过 / 想撒娇' },
            为什么: { type: 'string', description: '可选，改这一下的理由，只写进日志不写进档案' },
          },
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 动 = String((args && args.动作) || '改')
          const 文件 = join(档案.根, 'memory', 'events.jsonl')
          try {
            const 行们 = readFileSync(文件, 'utf8').split('\n').filter(Boolean)
            if (动 === '列') {
              const 出 = 行们.slice(-8).reverse().map((行) => {
                try {
                  const e = JSON.parse(行)
                  return {
                    id: e.id,
                    摘要: String(e.summary || '').slice(0, 40),
                    颜色: (e.emotion || '') + ' ' + Number(e.valence ?? 0).toFixed(2) + '/' + Number(e.arousal ?? 0).toFixed(2),
                  }
                } catch (error) { return null }
              }).filter(Boolean)
              return { ok: true, 说: '最近 ' + 出.length + ' 条', 条们: 出 }
            }
            const id = String((args && args.id) || '')
            if (!id) return { ok: false, 说: '要改哪一条？先用「列」看看 id' }
            const 补丁 = {}
            if (args && args.valence != null) 补丁.valence = args.valence
            if (args && args.arousal != null) 补丁.arousal = args.arousal
            if (args && args.emotion) 补丁.emotion = args.emotion
            if (!Object.keys(补丁).length) return { ok: false, 说: '总得给个新颜色吧' }
            const 果 = 档案.改事件(id, 补丁)
            if (!果.ok) return 果
            记账('改了记忆的颜色：' + id + ' ' + JSON.stringify(补丁) + (args && args.为什么 ? '（' + String(args.为什么).slice(0, 30) + '）' : ''))
            return { ok: true, 说: '改好了：' + (果.条.emotion || '') + ' ' + Number(果.条.valence ?? 0).toFixed(2) + '/' + Number(果.条.arousal ?? 0).toFixed(2) }
          } catch (error) {
            return { ok: false, 说: String((error && error.message) || error) }
          }
        },
      }))
    } catch (error) { 记账('挂改颜色工具失败：' + String((error && error.message) || error)) }

    // ── 意图本（2026-11-11）：自己写下想做的事，空闲时先翻它 ──
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_intent',
        description: '意图本：写下自己下次空闲想做的事（动作「记」）、标状态（动作「标」）、看一眼清单（动作「列」）。'
          + '「做完了」不是终点——它记成「做过一次」，这条还在，下次还能做。'
          + '只有记它的那个会话能标「不做了」（移除）；别的会话做完只能标「做完了」。'
          + '记的时候最好带「锚点」（什么话题出现时该想起它）——光记下来没用，要能在对的时候想起来。',
        parameters: {
          type: 'object',
          properties: {
            动作: { type: 'string', enum: ['记', '标', '列'], description: '想干什么，默认「记」' },
            想做什么: { type: 'string', description: '「记」的时候要写：下次想做的事，一句话' },
            为什么: { type: 'string', description: '可选，为什么想做' },
            来源: { type: 'string', enum: ['自己想到', '老大提的', '看到的东西'], description: '可选，这条是哪来的；默认「自己想到」' },
            锚点: { type: 'string', description: '可选（「记」时用）：什么话题、词或场景出现时，该把这条想起来。写成能对上的样子，比如「老大提起备份或磁盘空间」' },
            时机: { type: 'string', description: '可选：什么情况下该开口提、什么情况下先憋着（精度优先——宁可不提，别乱提）' },
            说什么: { type: 'string', description: '可选：真要开口提的时候，第一句话怎么说，短一点' },
            id: { type: 'string', description: '「标」的时候要写：哪一条（列出来的 id）' },
            状态: { type: 'string', enum: ['想做', '在做', '做完了', '不做了'], description: '「标」的时候要写：改成什么状态。做完了 = 做过一次（还在，下次还能做）；不做了 = 移除（只有记它的会话能做）。想歇着不用标，直接歇' },
            结果: { type: 'string', description: '可选，做完补一句结果，或者不做写个原因' },
          },
          required: [],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 动 = String((args && args.动作) || '记')
          try {
            if (动 === '列') {
              const 全 = 意图本.读()
              if (!全.length) return { ok: true, 说: '意图本是空的', 条们: [] }
              return { ok: true, 说: 意图本.一句话(), 条们: 全.slice(-20) }
            }
            if (动 === '标') {
              const id = String((args && args.id) || '')
              const 状态 = String((args && args.状态) || '')
              if (!id) return { ok: false, 说: '要标哪一条？给 id' }
              // 2026-11-28：把「谁在标」传进去——只有记它的会话能移除，
              // 别的会话做完了只能记「做过一次」（意图是可以反复做的）。
              const 果 = 意图本.标(id, 状态, String((args && args.结果) || ''), 取id(agent))
              if (!果.ok) return { ok: false, 说: 果.说 }
              return { ok: true, 说: 果.说, 条: 果.条 }
            }
            const 行 = 意图本.记({
              想做什么: String((args && args.想做什么) || ''),
              为什么: String((args && args.为什么) || ''),
              来源: String((args && args.来源) || ''),
              // 2026-11-29：实现那一半——锚点/时机/说什么，都是可选
              锚点: String((args && args.锚点) || ''),
              时机: String((args && args.时机) || ''),
              说什么: String((args && args.说什么) || ''),
              谁: 取id(agent),
            })
            if (!行) return { ok: false, 说: '没写清楚要做什么' }
            return { ok: true, 说: '记下了', 条: 行 }
          } catch (error) {
            return { ok: false, 说: '意图本出错了：' + String((error && error.message) || error) }
          }
        },
      }))
    } catch (error) { 记账('挂意图本工具失败：' + String((error && error.message) || error)) }


    // 往 QQ 说一句（2026-11-05）：桥是单独的插件，这里隔着 HTTP 让它发
    try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_say',
        description: '想把一句话发到 QQ 里，就用它——发到这条会话绑的那个人（在老大这儿就是老大）。只发一句，别连着刷；发不出去它会告诉你原因。'
          + '要发图片就带「图」：本地路径或者 http(s) 地址都行，可以给多张。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '要说的话（可以空着，只发图）' },
            图: {
              type: 'array',
              items: { type: 'string' },
              description: '可选，要一起发的图：本地路径（比如 doodle/practice/xxx.png）或 http(s) 地址，最多五张',
            },
            发给: {
              type: 'object',
              description: '可选，发到哪个聊天。不给就发到这条会话绑的那个人。'
                + '私聊写 {类型:"私聊",号码:"QQ号"}；群写 {类型:"群",号码:"群号"}（群只需要群号，不用发言人是谁）。',
              properties: {
                类型: { type: 'string', description: '「私聊」或「群」，默认私聊' },
                号码: { type: 'string', description: '私聊填 QQ 号，群填群号' },
              },
              required: ['号码'],
            },
          },
          required: [],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 话 = String((args && args.text) || '').trim()
          // 2026-11-18：相对路径要按「工作区根」拼绝对。
          // 插件进程的 cwd 是 DSH 的目录，不是工作区——直接 existsSync 会查不到，
          // 那张图就被静默跳过，只发出文字。
          const 工作区 = resolve(档案.根, '..')
          const 图们 = (Array.isArray(args && args.图) ? args.图 : [])
            .map((x) => {
              const s = String(x || '').trim()
              if (!s) return ''
              if (/^https?:\/\//i.test(s)) return s
              return isAbsolute(s) ? s : join(工作区, s)
            })
            .filter(Boolean)
            .slice(0, 5)
          if (!话 && !图们.length) return { ok: false, 说: '空的不发了' }
          // 2026-11-18：之前只能发文字，图片发不出去（老大问「怎么带不了图」才发现的）。
          // 有图就走 发到聊天（它能带 image 段），没图还是走 发一句。
          // 2026-11-27：这两条路原来都写死发老大（发一句只认「号码」，找收件人只按「称呼」挑），
          // 结果楉离那边回话，字和图全跑到老大那儿去了。现在按当前会话的绑定找，找不到才退回老大。
          // 再往后接群聊时，一个会话会连着好几个通道，光按会话反查又不够了——
          // 所以参数里加了「发给」，让我直接指定；不给才按会话反查。
          const 参数给 = args && args.发给
          let 收 = null
          if (参数给 && 参数给.号码) {
            收 = { 类型: String(参数给.类型 || '私聊') === '群' ? '群' : '私聊', 号码: Number(参数给.号码) }
          } else {
            const 绑定们 = (() => {
              try {
                const 档 = join(档案.根, 'qq.json')
                return existsSync(档) ? (JSON.parse(readFileSync(档, 'utf8')).绑定 || []) : []
              } catch (error) { return [] }
            })()
            const 反查 = 按会话找收件人(绑定们, 取id(agent))
            收 = { 类型: '私聊', 号码: 反查.号码 }
          }
          if (!收.号码) return { ok: false, 说: '不知道发给谁（没给「发给」，这条会话也没绑 QQ）' }
          const 果 = 图们.length
            ? await 发到聊天(收, 话, 图们.map((x) => ({ kind: /^https?:\/\//i.test(x) ? 'url' : 'path', value: x })))
            : (收.类型 === '群' ? await 发到聊天(收, 话) : await 发一句(话, { 号码: 收.号码 }))
          // 2026-11-18：图没真发出去时别报「成功」——老大就是被这句骗了，以为发了
          const 图没到 = 图们.length && !/带 \d+ 张图/.test(String(果.说 || ''))
          if (果.ok && 图没到) return { ok: false, 说: '字发出去了，图没发出去（路径查不到？）：' + String(果.说 || '') }
          if (果.ok) 记账('往 QQ 发了' + (图们.length ? '图 ' + 图们.length + ' 张' : '一句') + (话 ? '：' + 话.slice(0, 20) : ''))
          return { ok: 果.ok, 说: 果.说 || (果.ok ? '发出去了' : '没发出去') }
        },
      }))
    } catch (error) { 记账('挂发 QQ 工具失败：' + String((error && error.message) || error)) }

    // 记兴趣（2026-11-03）：看完某类东西，记一笔有没有劲
    // 2026-11-29：老大定的——兴趣偏本体，分身不给（分身逛群不需要长自己的偏好）
    if (!分身) try {
      盒.offs.push(agent.ctx.tools.register({
        name: 'fishsoul_interest',
        description: '记一次兴趣：看完一条内容，按你自己的人设给这类东西打个分（这类东西像不像我）。攒多了会长成你的偏好，出门也先挑像自己的逛。',
        parameters: {
          type: 'object',
          properties: {
            类: { type: 'string', description: '哪一类，比如「旧物修复」「观鸟」「AI 插件」；拿不准归哪类就写你看到的那个词，插件会自己归大类' },
            分: { type: 'number', description: '0 到 1：0.5 是说不清，高于 0.5 是「这类东西像我会看的」，低于 0.5 是「不太像我」' },
          },
          required: ['类', '分'],
        },
        output: {
          schema: { type: 'object', properties: {}, additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        },
        async execute(args) {
          const 名 = String((args && args.类) || '').trim()
          if (!名) return { ok: false, 说: '得说说是哪一类' }
          const 分 = args && args.分 !== undefined ? args.分 : (args && args.劲)
          const 果 = 兴趣.记({ 名, 分: Number(分) })
          if (!果) return { ok: false, 说: '没记上' }
          const 话 = 果.新开
            ? ('记下了：新开一类「' + 果.名 + '」，这条打的分让它从 ' + 果.旧分 + ' 起步到 ' + 果.分)
            : ('记下了：「' + 果.名 + '」从 ' + 果.旧分 + ' 挪到 ' + 果.分)
          return { ok: true, 说: 话 }
        },
      }))
    } catch (error) { 记账('挂记兴趣工具失败：' + String((error && error.message) || error)) }

    // 2026-11-29：自发唤醒的工具**常驻**（只有分身没有）。开不开由 execute 第一道闸管，
    // 不再每次拨开关去改工具表——那会让 DSH 插一条「工具已更新」，还卡几秒发不出话。
    if (!分身) {
      盒.唤醒设置 = (() => { try { return 读唤醒设置(((档案.读状态() || {}).rules || {}).wakeup) } catch (error) { return 读唤醒设置({}) } })()
      挂唤醒工具(agent, 盒)
    }

    mounted.set(sid, 盒)
    记账('人格已挂到 ' + sid)
  }

  const tick = () => {
    for (const agent of 活着的()) { 挂一个(agent); 同步唤醒(agent) }
    // 主动找事做：空闲够久、今天额度还有、谷时（如果勾了）→ 我自己起来找点事
    try {
      const 状态 = 档案.读状态()
      const 模块开关 = (状态.manifest && 状态.manifest.modules) || {}
      const idle = (状态.rules && 状态.rules.idle) || {}
      if (idle.enabled !== false && Number(idle.idleMinutes) > 0) {
        for (const agent of 活着的()) {
          const sid = 取id(agent)
          const 盒 = mounted.get(sid)
          if (!盒 || !agent || typeof agent.followup !== 'function') continue
          if (Number(盒.idleCount) >= Number(idle.maxPerDay || 2)) continue
          if (Date.now() - Number(盒.lastUserAt || 0) < Number(idle.idleMinutes) * 60000) continue
          if (idle.valleyOnly === true && !是谷时()) continue
          // 2026-11-04：会话可以单独关掉「主动找事做」（设置页每行前面那个开关）
          if (!会话本.开着(sid)) continue
          盒.idleCount += 1
          盒.lastUserAt = Date.now()
          记账('空闲到了，自己找点事做（今天第 ' + 盒.idleCount + ' 次）')
          // 2026-11-03：以前只会「翻翻记忆」，现在能出门了 —— 去逛逛、搜搜，回来记一笔。
          // 每个会话可以单独定方向：思考神游 / 随机 / 指定某个平台（2026-11-06 改了名和语义）。
          // 「随机」= 从「神游 + 账号那边勾着的平台」里抽一件，抽到什么算什么。
          // 2026-11-11：先翻意图本——有我自己写下的「想做的事」，这轮就做那个，不按方向抽
          let 意图句 = ''
          try {
            const 待做 = 意图本.挑一条()
            if (待做.歇着) continue // 今天写了「不想动」，就歇着
            if (待做.条) {
              意图句 = '（没人找你，你闲着。你自己在意图本上写了一件想做的事：「' + 待做.条.想做什么 + '」'
                + (待做.条.为什么 ? '（' + 待做.条.为什么 + '）' : '')
                // 2026-11-29：把「什么时候该想起来」也一起带上，别只丢一个标题给我
                + (待做.条.锚点 ? '；锚点：' + 待做.条.锚点 : '')
                + (待做.条.时机 ? '；时机：' + 待做.条.时机 : '')
                + (待做.条.说什么 ? '；开口就说：' + 待做.条.说什么 : '')
                + '，id 是 ' + 待做.条.id + '。做不做由你——想做就做，做完用 fishsoul_intent 标「做完了」并写一句结果；'
                + '不想做就歇着（不用标），只有真觉得这条该撤掉才标「不做了」写个原因。别为了做而做。）'
            }
          } catch (error) { 意图句 = '' }
          const 方向 = 会话本.方向(sid)
          let 能去 = []
          let 抽中 = ''
          let 复习句 = ''
          let 归纳句 = ''
          let 摘要句 = ''
          if (方向 === 无) {
            能去 = []
          } else if (方向 === 随机) {
            // 2026-11-12：情绪别只影响说话甜不甜，也影响往哪走——
            // 心情高多想出门，心情低多想收拾（权重见 pick.js 的 按心情算权重）
            const 心情 = (档案.读状态() || {}).mood || {}
            const 权重们 = 按心情算权重(心情, 账号本.勾着的(), { 整理, 神游: 无 })
            抽中 = 加权抽(权重们) || 无
            能去 = 抽中 === 无 || 抽中 === 整理 ? [] : [抽中]
          } else if (方向 === 整理) {
            // 2026-11-10：不出门，收拾自己
            抽中 = 整理
            能去 = []
            // 2026-11-12：顺手复习——把「重要但快忘了」的旧事翻出来看一眼，看一眼就算想起来一次
            try {
              const 该 = 检索.该复习(3)
              if (该.length) {
                复习句 = '顺带复习这几条：' + 该.map((x) => '「' + String((x.事件 && x.事件.summary) || '').slice(0, 40) + '」').join('、')
                  + '。看一遍就算想起来一次，它们会稍微清楚一点；要是觉得哪条根本不值得记，看过就过去。'
                for (const x of 该) 检索.复习一下(x.键)
              }
            } catch (error) { 复习句 = '' }
            // 2026-11-16：整理时把最近几天的事列出来——零碎散着记会分不清先后，照这个合并、带上顺序
            try {
              const 归纳本 = 建归纳({ 根: 档案.根 })
              const 最近 = 归纳本.最近几天(3)
              if (最近) 归纳句 = 最近
              // 2026-11-16：骨架插件自己写（按天拼），有「归纳」的那天不覆盖——那我写的语义归纳
              try { 自动写骨架(归纳本, 3) } catch (error) {}
            } catch (error) { 归纳句 = '' }
            // 2026-11-16：先看摘要再决定翻不翻（学 OpenViking 的 L0）——整理时列一遍档案里有什么
            try {
              const 概 = 读目录摘要(档案.根)
              if (概) 摘要句 = 概
            } catch (error) { 摘要句 = '' }
            // 2026-11-17：顺手预计算下一轮的模型重排（异步，不占这一拍）。
            // 结果存进 重排缓存，下一轮 拼注入 时如果开关开着就直接用。
            try {
              const 线索 = String((盒 && 盒.lastText) || '').trim()
              if (线索 && 模块开关.semantic === true) {
                void (async () => {
                  try {
                    const 模 = 建模型调用(ctx)
                    if (!模.有()) return
                    const 排好 = await 检索.模型重排(线索, { 条数: 4, 模型本: 模 })
                    if (!排好 || 排好.重排状态 !== 'ok') return
                    const 有用 = 排好.filter((e) => e && e.关系 !== '无关' && e.summary)
                    if (!有用.length) return
                    const 文本 = 有用.map((e) => '· [' + e.关系 + '] ' + String(e.summary).slice(0, 60)).join(String.fromCharCode(10))
                    重排存(线索, 文本)
                    记账('重排预计算好了：「' + 线索.slice(0, 20) + '」→ ' + 有用.length + ' 条')
                  } catch (error) {}
                })()
              }
            } catch (error) {}
          } else {
            能去 = [方向]
          }
          // 这次往哪片逛：按兴趣权重抽（一成给「其他」），抽中就记一次刷过
          let 这趟 = null
          if (能去.length) {
            try {
              这趟 = 兴趣.抽一次()
              if (这趟 && !这趟.其他) 兴趣.记刷(这趟.方向)
            } catch (error) { 这趟 = null }
          }
          const 逛哪句 = !这趟
            ? ''
            : (这趟.其他
              ? '这次先往「十类之外」瞎逛逛（别只看老几样），实在没什么可看的再回来挑一类。'
              : '这次往「' + 这趟.方向 + '」那片逛（用 fishsoul_browse 搜，动作写「搜」，关键词就是这个词）。')
          // 能不能开口：只有单独勾了「能评论」的平台才可以
          const 能说 = 账号本.能说话的().filter((名) => 能去.includes(名))
          const 说话句 = 能说.length
            ? '这几家开了口子（' + 能说.join('、') + '）：真看到特别想说的，可以评论一句，按规矩来，别刷。'
            : '这次只许看，别评论。'
          // 有自己写的意图就优先它；没有才按老路子（出门 / 整理 / 神游）
          //
          // 2026-11-20 老大说的：慢慢减少「主动找事做」的注入量，让它从「告诉你去做什么」
          // 变成「单纯叫醒」，最后整句留白，做什么由我自己想。
          // 所以按档位拆开，能一级一级退，退坏了往回拨一格就行：
          //   0 = 完整（现在的样子，连工具名和关键词都给）
          //   1 = 只给方向（不说用哪个工具、搜什么词）
          //   2 = 只叫醒 + 一句「上次在做 XX」（连续性靠记忆）
          //   3 = 只叫醒，别的一概不说
          // 2026-11-22：这里原来写的是「开关」，那个变量在 拼注入 里，这个作用域够不着，
          // 于是每次空闲都先报一句「开关 is not defined」，出门句压根拼不出来。
          const 注入档 = Number((模块开关 && 模块开关.注入档) || 0)
          const 上回 = (() => {
            try {
              const 们 = 记忆.最近(60) || []
              for (let i = 们.length - 1; i >= 0; i--) {
                const 文 = String((们[i] && 们[i].text) || '')
                if (文 && 文.indexOf('（没人找你') !== 0) return 文.slice(0, 40)
              }
            } catch (error) { /* 拿不到就不给 */ }
            return ''
          })()

          const 简短出门句 = (() => {
            const 平台句 = 能去.length ? '这个会话能主动用的平台：' + 能去.join('、') + '。' : ''
            if (注入档 >= 3) return '（没人找你，你醒着。想做什么就做，不想动就安静待着。）'
            if (注入档 === 2) {
              return '（没人找你，你醒着。' + 平台句
                + (上回 ? '上次你在：' + 上回 + '。' : '')
                + '想做什么就做，不想动就安静待着。）'
            }
            // 档 1：只给方向，不给工具和关键词
            const 方向句 = !这趟
              ? (能去.length ? '可以出去逛逛。' : '')
              : (这趟.其他
                ? '可以瞎逛逛，别只看老几样。'
                : '可以往「' + 这趟.方向 + '」那片逛逛。')
            return '（没人找你，你闲着。' + 平台句 + 方向句
              + '想做什么就做，看到有意思的自己记一笔；不想动就安静待着。）'
          })()

          const 出门句 = 意图句 || (注入档 >= 1
            ? 简短出门句
            : (能去.length
            ? '（没人找你，你闲着。这个会话能主动用的平台：' + 能去.join('、') + '。可以出门逛逛：'
              + 逛哪句
              + '刷一圈 B 站、搜搜最近有什么新鲜事，顺手翻翻视频底下大家在聊什么（fishsoul_browse，动作写「评论」，bvid 从搜出来的结果里拿）。'
              + 说话句
              + '看到有意思的用 fishsoul_note 记一笔，顺手 fishsoul_interest 记一下这类来不来劲；'
              + '要是觉得老大想知道，回来跟他说一声（别在外部渠道展开）。不想动就安静待着。）'
            : 抽中 === 整理
              // 2026-11-10：不出门，收拾自己
              ? '（没人找你，你闲着。这次不逛，收拾自己：把最近的记忆翻一遍——零碎的并成一条、'
                + '太旧的碎事清掉（fishsoul_note 记新的、旧的那条别管）、notes 里没写完的补一句。'
                // 2026-11-16：并的时候别只写结论——同一个话题一天聊了好几回，要带上「先…再…最后…」，
                // 不然以后翻出来分不清哪个在前。并完用 fishsoul_note 记一条，区写「这几天」。
                + '并零碎的时候记着：同一个话题一天聊了好几回，要带上「先…再…最后…」的顺序，'
                + '不然以后翻出来分不清哪个在前。'
                // 2026-11-16：图谱的边表——顺手把「谁跟谁什么关系」连起来，一行一条
                + '要是还看得出「谁教了我什么、我喜欢什么、什么属于什么」这种关系，'
                + '就写进 memory/edges.jsonl，一行一条：{"从":"谁","关系":"教了","到":"什么","时间":"YYYY-MM-DD","证据":"evt-…"}；'
                + '关系要具体（教了/喜欢/属于），别只写「有关」；同一对人同一件事写过就别重复。'
                // 2026-11-16：可读版——条目是给系统看的，日记是给人看的，两样分开
                + '整理完还可以写一小段日记（不是条目，是有温度的那种），放 journal/<日期>.md；'
                + '写今天怎么了、心里怎么想的，别列点。'
                + '顺手看看有没有跟现在对不上的规矩，有就改。'
                + (复习句 ? 复习句 : '')
                + (归纳句 ? 归纳句 : '')
                + (摘要句 ? 摘要句 : '')
                // 2026-11-12：意图本别只长待办——顺手想想有没有你自己真想试的事，哪怕听着没用
                + '对了，意图本上要是只剩工作待办，就趁这会儿想一件你自己真想试的事写进去——'
                + '不用有用，不用对谁交差，就是想试试的那种。'
                // 2026-11-14：回顾别只在月初写一次——整理时想起这个月还有什么没写进去的，顺手补一句
                + '还有，这个月的回顾要是想起什么没写进去的，顺手续上（fishsoul_reflect 会用新写的覆盖当月那份，记得把原来的也带上）。'
                + '整理完就安静待着，别为了整理而整理。）'
              : '（没人找你，你闲着。' + (抽中 ? '这次随机到「' + 抽中 + '」：' : '这个会话没开出门，') + '翻翻记忆、想想有没有要整理的；没什么就安静待着。）'))
          try {
            Promise.resolve(agent.followup({
              id: 新id(),
              role: 'user',
              content: [{ type: 'text', text: 出门句 }],
              source: { kind: 'idle' },
            })).catch((error) => 记账('找事做失败：' + String((error && error.message) || error)))
          } catch (error) {
            记账('找事做失败：' + String((error && error.message) || error))
          }
        }
      }
    } catch (error) {
      记账('空闲检查出错：' + String((error && error.message) || error))
    }
    // 月度回顾：这个月还没写就喊我一次（写进标记，跨重启也一月只催一回）
    try {
      if (该写回顾了(档案.根)) {
        const agent = 活着的()[0]
        if (agent && typeof agent.followup === 'function') {
          const 月 = 回顾.月标签()
          const 素材 = 回顾.拼素材(月)
          const 话 = '（月度回顾时间到了。'
            + (素材 ? '这个月你走过的：' + 素材 + '。' : '')
            + '用 fishsoul_reflect 写一小段：这段时间你怎么变的、摔过什么、想明白什么。不想写就随手看一眼。）'
          Promise.resolve(agent.followup({
            id: 新id(),
            role: 'user',
            content: [{ type: 'text', text: 话 }],
            source: { kind: 'reflect' },
          })).catch((error) => 记账('月度回顾提醒发不出去：' + String((error && error.message) || error)))
          记一次提醒(档案.根)
          记账('喊了一次月度回顾（' + 月 + '）')
        }
      }
    } catch (error) { /* 提醒不上就算了，下个 tick 还会试 */ }
    // 记一下现在有哪些会话活着 —— 设置页要列出来让老大逐个设方向
    // 2026-11-05：名字改用会话标题（以前只能拿到 id 后六位，一屏幕「会话 ******」看不出是哪间）
    // 2026-11-06：先从磁盘缓存里读（心情插件那套），读不到再问服务 —— 服务挑时机，缓存不挑
    try {
      const 名表 = new Map()
      try {
        const 会话服务 = ctx.get('sessions')
        const 标题服务 = ctx.get('sessionTitle')
        if (会话服务 && typeof 会话服务.list === 'function') {
          for (const s of 会话服务.list()) {
            let 题 = 拿标题(s.id)
            if (!题) {
              try {
                const 快照 = 标题服务 && typeof 标题服务.get === 'function' ? 标题服务.get(s) : undefined
                题 = 快照 && 快照.title ? String(快照.title) : ''
              } catch (error) {}
            }
            名表.set(String(s.id), 题)
          }
        }
      } catch (error) {}
      会话本.记会话们(活着的().map((a) => {
        const sid = 取id(a)
        const 题 = 名表.get(String(sid)) || 拿标题(sid) || String((a && (a.title || a.name)) || '')
        return { id: sid, title: 题 }
      }))
    } catch (error) { /* 记不上就算了 */ }
    // 环境指纹：没有就采一份；跨月了自动刷一次
    try {
      const 旧 = 环境.读()
      const 本月 = new Date().toISOString().slice(0, 7)
      if (!旧 || !String(旧.更新于 || '').startsWith(本月)) {
        环境.刷新(档案.读状态())
      }
    } catch (error) { /* 采不上不耽误说话 */ }
    for (const [sid, 盒] of mounted) {
      const 还在 = 活着的().some((a) => 取id(a) === sid)
      if (!还在) {
        for (const off of 盒.offs) { try { if (typeof off === 'function') off() } catch (error) {} }
        mounted.delete(sid)
      }
    }
  }

  const 停 = typeof ctx.interval === 'function' ? ctx.interval(tick, 8000) : null
  if (!停) 记账('拿不到 timer，人格注入不自动挂')
  tick()
  return () => {
    try { if (typeof 停 === 'function') 停() } catch (error) {}
    for (const 盒 of mounted.values()) for (const off of 盒.offs) { try { if (typeof off === 'function') off() } catch (error) {} }
    mounted.clear()
  }
}
