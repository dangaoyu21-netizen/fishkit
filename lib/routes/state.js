// 状态与存档类路由（2026-11-10 从 index.js 拆出来的第四批）
//
// 设置页要的那一大坨状态、存档案、备份、校验码、查更新、更新历史，六条。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { 建检索 } from '../recall.js'

export function 挂状态路由(依赖) {
  const {
    路线, 读体, 回, 记账, ctx,
    档案, 账号本, 会话本, 出门本, 平台们, 列账号,
    模式, 备份根, 本目录,
  } = 依赖

  路线('/dsh-fishsoul/state', async (req, res) => {
    let 账号们 = []
    let 会话们 = []
    try { 账号们 = 列账号(账号本) } catch (error) { 账号们 = [] }
    try { 会话们 = 会话本.一览() } catch (error) { 会话们 = [] }
    // 2026-11-06：归档掉的会话别再列（以前只要 agent 还活着就会被记进来，比工作区里多）
    const 归档 = (() => {
      try {
        const 登记 = ctx.workspaceRegistry || ctx.get('workspaceRegistry')
        return new Set((((登记 && 登记.archivedSessionIds) || [])).map((x) => String(x).replace(/^session-/, '')))
      } catch (error) { return new Set() }
    })()
    const 没归档 = (x) => !归档.has(String((x && x.id) || '').replace(/^session-/, ''))
    会话们 = 会话们.filter(没归档)
    const 名表 = new Map(会话们.map((x) => [String(x.id).replace(/^session-/, ''), x.名]))
    回(res, {
      ok: true, mode: 模式, ...档案.读状态(), 账号们, 会话们,
      // 出门中 / 出门记录（2026-11-07）：设置页那个「进度条」
      出门: 出门本.一句话(),
      出门记录: 出门本.读(),
      // 现在活着的会话（带完整 id + 标题）：加 QQ 绑定时选会话用（2026-11-06）
      活会话: (() => {
        try {
          return (ctx.agents.list() || [])
            .map((a) => {
              const id = String((a && a.id) || '')
              const 名 = String((a && (a.title || a.name)) || '') || 名表.get(id.replace(/^session-/, '')) || ''
              return { id, 名 }
            })
            .filter(没归档)
        } catch (error) { return [] }
      })(),
      平台名: 平台们.map((p) => p.名),
    })
  })

  路线('/dsh-fishsoul/save', async (req, res) => {
    const 来 = await 读体(req)
    const 状态 = 档案.保存(来 || {})
    记账('档案已保存' + (来 && Object.keys(来).length ? '：' + Object.keys(来).join('、') : ''))
    回(res, { ok: true, ...状态 })
  })

  路线('/dsh-fishsoul/backup', async (req, res) => {
    const 结果 = 档案.备份(备份根)
    记账('档案备份：' + 结果.路径)
    回(res, 结果)
  })

  路线('/dsh-fishsoul/checksum', async (req, res) => {
    回(res, { ok: true, digest: 档案.算校验码() })
  })

  // 检查更新：查仓库最新版本（只查不装，装还得隔离试跑）
  路线('/dsh-fishsoul/update', async (req, res) => {
    // 2026-11-29 修：这里原来写死 '0.1.0'，结果「检查更新」永远说「有新版本」。
    // 现在读插件自己的 package.json —— 发版改版本号就够了，不用再记着改这一行。
    const 当前 = (() => {
      try {
        return String(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '')
      } catch (error) { return '' }
    })()
    const 仓库 = 'https://github.com/dangaoyu21-netizen/fishkit'
    const 包名 = 'dsh-fishkit'
    let 最新 = ''
    let 错误 = ''
    let tarball = ''
    try {
      const r = await fetch('https://registry.npmjs.org/' + 包名 + '/latest', {
        headers: { 'user-agent': 'dsh-fishkit', accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      })
      if (r.ok) {
        const j = await r.json()
        最新 = String(j.version || '')
        tarball = String((j.dist && j.dist.tarball) || '')
      } else if (r.status === 404) {
        错误 = 'npm 上还没有这个包'
      } else {
        错误 = 'HTTP ' + r.status
      }
    } catch (error) {
      错误 = String((error && error.message) || error)
    }
    回(res, { ok: true, 当前, 最新, tarball, 仓库, 错误, 有新版本: Boolean(最新 && 最新 !== 当前) })
  })

  // 证据（2026-11-14）：某个维度是被哪几条记忆撑起来的。
  // 以前设置页那块是写死的「证据：<维度名>」加一句固定话，从来没动过。
  路线('/dsh-fishsoul/evidence', async (req, res) => {
    try {
      const u = new URL(String(req.url || ''), 'http://localhost')
      const key = String(u.searchParams.get('key') || '').trim()
      if (!key) return 回(res, { ok: true, key: '', 条们: [] })
      const 词们 = key.split('-').map((x) => x.trim()).filter(Boolean)
      const 检索 = 建检索({ 根: 档案.根 })
      const 见过 = new Set()
      const 条们 = []
      for (const 词 of 词们) {
        for (const e of 检索.找(词, { 条数: 8 })) {
          const 文 = String((e && e.summary) || '').trim()
          if (!文 || 见过.has(文)) continue
          // 2026-11-14：跳过系统注入——「（没人找你…」「（月度回顾…」这类是插件塞的，不是「撑起这个维度的事」
          if (文.startsWith('（') || 文.startsWith('(')) continue
          // 2026-11-14：还得是「事」，不是聊天碎片。
          //   有区的：只要「我会什么 / 我栽过什么 / 我和谁」——那才是我长成什么样的证据；
          //   没区（老事件）：短于 15 字的多半是「这行字」「删掉」这种指代，跳过。
          const 区 = String((e && e.区) || '')
          if (区) {
            if (区 !== '我会什么' && 区 !== '我栽过什么' && 区 !== '我和谁') continue
          } else if (文.length < 15) {
            continue
          }
          见过.add(文)
          条们.push({ 文, 时间: String((e && e.time) || '') })
        }
      }
      回(res, { ok: true, key, 条们: 条们.slice(0, 4) })
    } catch (error) {
      回(res, { ok: false, 说: String((error && error.message) || error), 条们: [] })
    }
  })

  // 更新历史：读插件根目录的 CHANGELOG.md
  路线('/dsh-fishsoul/changelog', async (req, res) => {
    let 文 = ''
    try { 文 = readFileSync(join(本目录, '..', 'CHANGELOG.md'), 'utf8') } catch (error) {}
    回(res, { ok: true, 文 })
  })
}
