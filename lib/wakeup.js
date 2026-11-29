// 自发唤醒（2026-11-29 老大定的：走正路 + 最小权限原则）
//
// 正路：DSH 原生的 `agent.followup()`（投到 next-turn 并唤醒）——不解析输出、不在正文里留标记。
// 最小权限：三道闸，缺一不可。
//   ① 默认关，关了连工具都不挂（看不见就拿不到，不是「挂了但拒绝」）；
//   ② 最短间隔（分钟）：排过一轮之后要等；
//   ③ 每小时上限：一小时最多几次。
//
// 设置落在 `.fishsoul/behavior/rules.json` 的 `wakeup` 段（跟 `idle` 平级）。

export const 版本 = '0.1.0'

/** 没配置时的默认值：关、十分钟一条、每小时最多 6 次；前缀就是那句开场白（2026-11-29 可自定义） */
export const 默认 = { enabled: false, 最短间隔分钟: 10, 每小时上限: 6, 前缀: '（你自己排的下一轮）' }

/** 把盘上的那一段收敛成一份完整设置（缺项补默认，乱写就当默认） */
export const 读设置 = (段) => {
  const s = (段 && typeof 段 === 'object') ? 段 : {}
  const 数 = (v, 兜底) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : 兜底
  }
  const 文 = (v, 兜底) => {
    const t = typeof v === 'string' ? v.trim() : ''
    return t || 兜底
  }
  return {
    enabled: s.enabled === true,
    最短间隔分钟: 数(s.最短间隔分钟, 默认.最短间隔分钟),
    每小时上限: 数(s.每小时上限, 默认.每小时上限),
    // 前缀可以自己改（设置页里那个输入框）；留空就回默认，别让消息没有开场白。
    前缀: 文(s.前缀, 默认.前缀),
  }
}

/** 拼那条自己排的消息正文：前缀 + （有话说就加一句） */
export const 拼唤醒文本 = (设置, 说什么) => {
  const 前 = 读设置(设置).前缀
  const 话 = String(说什么 || '').trim()
  return 前 + (话 ? '：' + 话 : '')
}

/**
 * 现在能不能排下一轮。
 * @param {object} 参数 { 设置, 上次, 最近一小时次数, 现在 }
 * @returns {{ok: boolean, 说: string}}
 */
export const 能排 = ({ 设置, 上次, 最近一小时次数 = 0, 现在 = Date.now() } = {}) => {
  const 设 = 读设置(设置)
  if (!设.enabled) return { ok: false, 说: '自发唤醒没开' }
  if (Number(最近一小时次数) >= 设.每小时上限) {
    return { ok: false, 说: '这一小时排够了（上限 ' + 设.每小时上限 + ' 次）' }
  }
  const 距 = 上次 ? 现在 - Number(上次) : Infinity
  const 需 = 设.最短间隔分钟 * 60_000
  if (距 < 需) {
    const 差 = Math.max(1, Math.ceil((需 - 距) / 60_000))
    return { ok: false, 说: '刚排过一轮，还差 ' + 差 + ' 分钟' }
  }
  return { ok: true, 说: '可以排' }
}

/** 只留最近一小时内的记录 */
export const 收拾记录 = (时间们, 现在 = Date.now()) =>
  (Array.isArray(时间们) ? 时间们 : []).filter((t) => Number.isFinite(Number(t)) && 现在 - Number(t) < 3_600_000)
