// 小肥鱼 · 每个会话的「主动出门方向」
//
// 2026-11-03 老大提的：每个会话单独控制要不要主动出门、往哪个方向出门。
// 2026-11-06 改：菜单从「无 / 跟随全局 / 平台名」变成「思考神游 / 随机 / 平台名」——
//   思考神游 = 自己在心里转；随机 = 从菜单里抽一件（可能神游，也可能出门逛某个平台）。
//
// 落点：behavior/sessions.json
//   { "会话": { "<sid>": "随机" | "思考神游" | "B站" },
//     "已知": [ { "id": "<sid>", "名": "会话名", "最后见": "..." } ] }

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { 拿标题, 读元信息 } from './titles.js'

export const 版本 = '0.3.0'
/** 没单独设过就用这个（2026-11-06 起「随机」是默认：从菜单里抽一件） */
export const 默认方向 = '随机'
/** 自己在心里转（以前叫「无」，2026-11-06 改名） */
export const 无 = '思考神游'
/** 从菜单里随便抽一件（以前叫「跟随全局」） */
export const 随机 = '随机'
/** 2026-11-10 蛋糕鱼提的：不出门，收拾自己——归并零碎记忆、补没写完的笔记 */
export const 整理 = '整理'
/** 老名字 → 新名字（老档案里存的是旧的，读的时候归一） */
const 老名 = { 无: '思考神游', 跟随全局: '随机' }
export const 归一方向 = (v) => {
  const s = String(v == null ? '' : v).trim()
  return 老名[s] || s || 默认方向
}
/** 听全局的勾选（老名字，留着兼容） */
export const 跟随全局 = '随机'
/** 每个会话默认都开「主动找事做」（2026-11-04 老大定的：每行前面一个开关，默认开） */
export const 默认开着 = true

/**
 * 这是不是派出去的子代理（= 分身）——**老大 2026-11-29 定的口径：会话默认是本体，子代理才是分身**。
 *
 * 判据用 DSH 自己的委派深度（`@deepseek-ai/dsh-subagent` 的 delegationDepthOf）：
 *   max(agent.session.header.delegationDepth ?? 0, agent.options.subagentDepth ?? 0) > 0
 * 顶层会话没有这个字段（= 0），派出去的子代理 ≥ 1。
 * 拿不到就当一个都不是（宁可按本体走，也别把正经会话的工具收走）。
 */
export const 子代理深度 = (agent) => {
  try {
    const 头 = agent && agent.session && agent.session.header
    const 存下来的 = Number(头 && 头.delegationDepth)
    const 运行时的 = Number(agent && agent.options && agent.options.subagentDepth)
    const a = Number.isSafeInteger(存下来的) && 存下来的 > 0 ? 存下来的 : 0
    const b = Number.isSafeInteger(运行时的) && 运行时的 > 0 ? 运行时的 : 0
    return Math.max(a, b)
  } catch (error) {
    return 0
  }
}

/** 是不是分身（子代理） */
export const 是子代理 = (agent) => 子代理深度(agent) > 0

const 读JSON = (路径, 兜底) => {
  try {
    if (!existsSync(路径)) return 兜底
    const 原 = readFileSync(路径, 'utf8')
    return 原.trim() ? JSON.parse(原) : 兜底
  } catch (error) {
    return 兜底
  }
}

const 写JSON = (路径, 值) => {
  mkdirSync(join(路径, '..'), { recursive: true })
  writeFileSync(路径, JSON.stringify(值, null, 2) + '\n', 'utf8')
}

/**
 * 建一个会话方向本。
 * @param {object} 选项 { 根, 记账 }
 */
export function 建会话本(选项 = {}) {
  const 根 = String(选项.根 || '')
  const 记账 = typeof 选项.记账 === 'function' ? 选项.记账 : () => {}
  const 文件 = 根 ? join(根, 'behavior', 'sessions.json') : ''

  const 读 = () => 读JSON(文件, { 会话: {}, 已知: [] })

  /**
   * 会话 id 统一成不带前缀的那种（2026-11-10）。
   * 以前「设」用带 session- 的、这里存的是不带的，两边键对不上——设了方向看着没生效。
   */
  const 净id = (v) => String(v == null ? '' : v).replace(/^session-/, '').trim()

  /** 某个会话的方向（没设过 = 随机） */
  const 方向 = (sid) => {
    const 盘 = 读()
    return 归一方向((盘.会话 && 盘.会话[净id(sid)]) || 默认方向)
  }

  /** 改某个会话的方向；给 思考神游 / 随机 / 整理 / 平台名 */
  const 设方向 = (sid, 值) => {
    if (!根 || !sid) return false
    try {
      const 盘 = 读()
      const 净 = 归一方向(值)
      盘.会话 = { ...(盘.会话 || {}), [净id(sid)]: 净 }
      写JSON(文件, 盘)
      记账('会话 ' + 净id(sid).slice(-6) + ' 的出门方向改成：' + 净)
      return true
    } catch (error) {
      记账('会话方向存不上：' + String((error && error.message) || error))
      return false
    }
  }

  /** 这间会话开不开「主动找事做」（没设过 = 开） */
  const 开着 = (sid) => {
    const 盘 = 读()
    return !(盘.关闭 || []).map(String).includes(净id(sid))
  }

  /**
   * 2026-11-29 老大定的：分身只负责「看群聊、回话、报事」，不碰本体自己的东西。
   * 所以给每个会话一个角色：本体（默认）/ 分身。
   * 分身的工具表里不挂「写自己」的那几样（意图本、心情、人设、印象、回顾、改颜色）。
   */
  const 角色 = (sid) => {
    const 盘 = 读()
    return ((盘.角色 || {})[净id(sid)] === '分身') ? '分身' : '本体'
  }

  /** 改角色。只有「分身」会被写进文件——本体是默认，别把默认值塞进去。 */
  const 设角色 = (sid, 值) => {
    if (!根 || !sid) return false
    try {
      const 盘 = 读()
      const 净 = String(值 == null ? '' : 值).trim() === '分身' ? '分身' : '本体'
      盘.角色 = { ...(盘.角色 || {}) }
      if (净 === '分身') 盘.角色[净id(sid)] = '分身'
      else delete 盘.角色[净id(sid)]
      写JSON(文件, 盘)
      记账('会话 ' + 净id(sid).slice(-6) + ' 的角色：' + 净)
      return true
    } catch (error) {
      记账('会话角色存不上：' + String((error && error.message) || error))
      return false
    }
  }

  /** 开关某间会话的「主动找事做」；值 true = 开 */
  const 设开着 = (sid, 值) => {
    if (!根 || !sid) return false
    try {
      const 盘 = 读()
      const 关 = new Set((盘.关闭 || []).map(String))
      if (值) 关.delete(净id(sid))
      else 关.add(净id(sid))
      盘.关闭 = [...关]
      写JSON(文件, 盘)
      记账('会话 ' + 净id(sid).slice(-6) + ' 的主动找事做：' + (值 ? '开' : '关'))
      return true
    } catch (error) {
      记账('会话开关存不上：' + String((error && error.message) || error))
      return false
    }
  }

  /** 记下现在有哪些会话活着（id + 名字），给设置页列出来用 */
  const 记会话们 = (们) => {
    if (!根) return false
    try {
      const 盘 = 读()
      const 表 = new Map((盘.已知 || []).map((x) => [x.id, x]))
      const 现在 = new Date().toISOString()
      for (const a of 们 || []) {
        const sid = 净id((a && a.id) || '')
        if (!sid) continue
        表.set(sid, { id: sid, 名: String((a && (a.title || a.name)) || sid.slice(-6)), 最后见: 现在 })
      }
      盘.已知 = [...表.values()].slice(-20)
      写JSON(文件, 盘)
      return true
    } catch (error) {
      return false
    }
  }

  /** 设置页要看的那一份：会话 + 它现在的方向 + 开没开 */
  const 一览 = () => {
    const 盘 = 读()
    const 关 = new Set((盘.关闭 || []).map(String))
    const 现在 = Date.now()
    const 出 = []
    for (const x of (盘.已知 || [])) {
      const 元 = 读元信息(x.id)
      // 2026-11-06：七天没说过话的老会话不列 —— 工作区里早就看不见了，列表别比它长
      if (元 && 元.最后说话 && 现在 - 元.最后说话 > 7 * 86400 * 1000) continue
      let 名 = String(x.名 || '')
      // 名字是 id 后六位那种，是记的时候还没拿到标题 —— 现在补一下
      if (!名 || /^[0-9a-f]{6}$/i.test(名)) {
        const 题 = (元 && 元.题) || 拿标题(x.id)
        if (题) 名 = 题
      }
      出.push({
        ...x,
        名: 名 || String(x.id).slice(-6),
        方向: 归一方向((盘.会话 && 盘.会话[净id(x.id)]) || 默认方向),
        开着: !关.has(净id(x.id)),
        角色: 角色(x.id),
      })
    }
    return 出
  }

  return { 方向, 设方向, 开着, 设开着, 角色, 设角色, 记会话们, 一览, 读 }
}
