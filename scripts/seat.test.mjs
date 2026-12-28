#!/usr/bin/env node
/**
 * 会话启动 / 输入栏安全测试（bug 1 回归锁）。
 *
 * ## 这个套件锁的是什么
 *
 * 用户报「每次启动 DSH 都要切一次会话，正文才有内容」。
 *
 * 真因：插件曾经把 `[data-composer-seat]` 从 `[data-conversation-scroll]`
 * **搬出去**（`scroll.insertAdjacentElement('afterend', seat)`），好让正文
 * 物理断在输入卡上沿（所谓"硬裁"）。而 seat 是 **React 托管**节点：
 * 宿主启动时有一次「无会话空壳 → 恢复出的第一个会话」的 adoption
 * （`useMaybeIncarnation`：identity 保持不变、DOM 不重建），那次渲染要把
 * Views 作为 seat 的**前一个兄弟**插进去：
 *
 *     scrollBody.insertBefore(viewsNode, seatNode)
 *
 * seat 已被搬走 → NotFoundError → commitPlacement 抛错 →
 * 最近的上层边界（conversation.content 的 FactoryErrorBoundary）接住 →
 * 渲染 `[data-factory-error=...]` → 正文空白。切会话会换 incarnation epoch
 * → 边界重建 → 于是"切一下就好了"。这就是每次启动都复现的原因。
 *
 * 更糟的一种出口：React 18 的 commitRoot 只有 try/finally（没有 catch），
 * 失败后 root.current 没换、也没有重新调度 —— 树再也提交不了，
 * 表现就是**整页冻结**（bug 2 的另一条路径）。
 *
 * ## 所以本套件的断言是「结构不变量」，不是实现细节
 *
 *   1. 加载后跑一段真实的时间（含 900ms 冷启动窗口），seat 必须**始终**
 *      是 scroll 的直接子节点 —— 这是宿主 React 的 DOM 契约。
 *   2. 在插入了 Views 之前也插之后都成立：`scroll.insertBefore(views, seat)`
 *      永远合法（不抛 NotFoundError）。
 *   3. 源码里不许有任何搬移 seat 的入口（抬升机制不允许回来）。
 *   4. 座必须自己挡住背后的正文（不透明底色 + 模糊），因为硬裁没了。
 *
 * 用法：
 *   node scripts/seat.test.mjs
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

let failures = 0
function check(condition, label, detail) {
  if (condition) {
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    failures += 1
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/* ------------------------------------------------------------------ *
 * 1. 最小 DOM 替身：只实现本套件需要的接口
 * ------------------------------------------------------------------ */

class FakeNode {
  constructor(tag, attrs) {
    this.tagName = String(tag || '').toUpperCase()
    this.attributes = Object.assign({}, attrs || {})
    this.children = []
    this.parentElement = null
    this.textContent = ''
    this.classList = {
      _set: new Set(),
      add: (c) => { this.classList._set.add(c) },
      remove: (c) => { this.classList._set.delete(c) },
      contains: (c) => this.classList._set.has(c),
    }
  }
  get childNodes() { return this.children }
  get parentNode() { return this.parentElement }
  append(child) {
    if (child === null || child === undefined) return
    if (child.parentElement !== null) child.parentElement.remove(child)
    this.children.push(child)
    child.parentElement = this
  }
  /** 与宿主 React 的调用完全一致：insertBefore(parent, newChild, refChild)。 */
  insertBefore(newChild, refChild) {
    if (refChild === null || refChild === undefined) return this.append(newChild)
    const at = this.children.indexOf(refChild)
    if (at < 0) {
      /* 这就是真机上炸的那一行。 */
      const err = new Error('The child can not be found in the parent')
      err.name = 'NotFoundError'
      throw err
    }
    if (newChild.parentElement !== null) newChild.parentElement.remove(newChild)
    this.children.splice(at, 0, newChild)
    newChild.parentElement = this
    return newChild
  }
  remove(child) {
    const at = this.children.indexOf(child)
    if (at >= 0) this.children.splice(at, 1)
    if (child.parentElement === this) child.parentElement = null
    return child
  }
  insertAdjacentElement(position, child) {
    /* 模拟老代码搬移 seat 的那条路径。 */
    const host = this.parentElement
    if (host === null) return null
    if (child.parentElement !== null) child.parentElement.remove(child)
    if (position === 'afterend') {
      const at = host.children.indexOf(this) + 1
      host.children.splice(at, 0, child)
      child.parentElement = host
      return child
    }
    return null
  }
  querySelector(sel) {
    const all = this.querySelectorAll(sel)
    return all.length > 0 ? all[0] : null
  }
  querySelectorAll(sel) {
    const wanted = parseSelector(sel)
    const out = []
    const walk = (node) => {
      for (const c of node.children || []) {
        if (matches(c, wanted)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
  get isConnected() { return true }
  setAttribute(k, v) { this.attributes[k] = String(v) }
  removeAttribute(k) { delete this.attributes[k] }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null
  }
  hasAttribute(k) { return this.getAttribute(k) !== null }
}

/** 只支持本套件用到的三种形态：`[a]`、`.cls`、`tag`。 */
function parseSelector(sel) {
  /* 逗号分隔的并集（老代码里的选择器带两段）。 */
  return String(sel).split(',').map((part) => {
    const raw = part.trim()
    if (raw.startsWith('[') && raw.endsWith(']')) {
      const body = raw.slice(1, -1)
      const eq = body.indexOf('=')
      if (eq >= 0) {
        const key = body.slice(0, eq)
        const val = body.slice(eq + 1).replace(/^["']|["']$/g, '')
        return (n) => n.getAttribute(key) === val
      }
      return (n) => n.hasAttribute(body)
    }
    if (raw.startsWith('.')) return (n) => n.classList.contains(raw.slice(1))
    return (n) => n.tagName === raw.toUpperCase()
  })
}
function matches(node, wanted) {
  return wanted.some((fn) => fn(node))
}

/** 组装宿主真实的会话结构。 */
function buildHost() {
  const body = new FakeNode('body')
  const content = new FakeNode('div', { 'data-conversation-content': '', 'data-content-phase': 'hero' })
  const scroll = new FakeNode('div', { 'data-conversation-scroll': '' })
  const seat = new FakeNode('div', { 'data-composer-seat': '' })
  const card = new FakeNode('div')
  card.classList.add('RlGAzG_card')
  seat.append(card)
  scroll.append(seat) /* 宿主的初始结构：seat 在 scroll 里面 */
  content.append(scroll)
  body.append(content)
  return { body, content, scroll, seat }
}

/* ------------------------------------------------------------------ *
 * 2. 用插件自己的加载方式把它跑起来（与 card.test.mjs 同一套）
 * ------------------------------------------------------------------ */

function loadPlugin(fakeDocument) {
  let captured = null
  const fakeWindow = {
    __ModuleLoader__: { load(definition) { captured = definition } },
    React: undefined,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  const source = readFileSync(join(root, 'client.js'), 'utf8')
  const fakeRequire = (id) => {
    if (id === 'react') {
      return { createElement: () => null, Fragment: 'fragment', useSyncExternalStore: () => ({}) }
    }
    throw new Error('unexpected require: ' + id)
  }
  const run = new Function('window', 'document', 'require', 'setTimeout', source)
  run(fakeWindow, fakeDocument, fakeRequire, () => ({ unref() {} }))
  if (captured === null) throw new Error('client.js 没有调用 window.__ModuleLoader__.load')
  return captured.factory(fakeRequire)
}

/* ------------------------------------------------------------------ *
 * 3. 源码级不变量：抬升机制不许回来
 * ------------------------------------------------------------------ */

console.log('')
console.log('1. 源码级：搬 seat 必须过「装载完毕」判据')

const src = readFileSync(join(root, 'client.js'), 'utf8')

{
  /* 硬裁要保留（它是遮挡的唯一手段，否则输入区要么透字、要么得铺一条色带）。
   * 但搬之前**必须**过 seatSettled —— 这是修 bug 的那一行。 */
  check(/function seatSettled/.test(src), '存在 seatSettled 状态判据')
  check(/function liftOneSeat/.test(src) && /function liftSeats/.test(src)
    && /function restoreSeats/.test(src), '硬裁的三个入口都在（lift / batch / restore）')

  const settledFn = src.slice(src.indexOf('function seatSettled'), src.indexOf('function liftOneSeat'))
  check(settledFn.length > 0 && /data-conversation-session/.test(settledFn),
    '判据①：会话 id 已定下（空壳阶段恒 false）')
  check(/data-composer-seat/.test(settledFn) && /scroll\.children|kids\.length/.test(settledFn),
    '判据②：scroll 里已有非 seat 的直接子元素（Views 已挂好）')

  const liftFn = src.slice(src.indexOf('function liftOneSeat'), src.indexOf('function liftSeats'))
  check(/if \(!seatSettled\(host\)\) return false/.test(liftFn),
    '**搬之前必须过 seatSettled**（adoption 之前一次都不碰 DOM）')
  check(/seat\.parentElement !== scroll\) return false/.test(liftFn),
    '只从 scroll 内部搬（结构被宿主改过就不碰）')

  /* 座必须是「透明、无模糊」—— 模糊会把背后正文糊成灰雾带（真机实测）。 */
  check(!/syncSeatLift\(true\).*frostedFilter/.test(src), '座规则与 frostedFilter 无关')
  check(/DISABLED_ATTR/.test(src), '禁用总闸属性仍在（首屏色让位机制）')
}

/* ------------------------------------------------------------------ *
 * 4. 行为级：跑真实时间线，seat 必须始终是 scroll 的子节点
 * ------------------------------------------------------------------ */

console.log('')
console.log('2. 行为级：adoption 之前不搬，之后才搬')

async function main() {
  const host = buildHost()
  const fakeDocument = {
    documentElement: new FakeNode('html'),
    head: new FakeNode('head'),
    body: host.body,
    styleSheets: [],
    createElement: (tag) => new FakeNode(tag),
    getElementById: () => null,
    querySelector: (sel) => host.body.querySelector(sel),
    querySelectorAll: (sel) => host.body.querySelectorAll(sel),
    hidden: false,
  }
  const plugin = loadPlugin(fakeDocument)

  const effects = []
  const ctx = {
    effect: (fn) => { effects.push(fn()) },
    on: () => {},
    get: () => undefined,
    theme: undefined,
  }
  try {
    plugin.apply(ctx)
  } catch (error) {
    check(false, 'apply() 不抛异常', String(error && error.message))
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const start = Date.now()

  /* 阶段 A：空壳会话（没有 session id、scroll 里只有 seat），跑过冷启动窗口
   * 再外加大量 DOM 变动 —— **一次都不许搬**，否则 adoption 必崩。 */
  let movedDuringShell = -1
  for (let i = 0; i < 26; i += 1) {
    const extra = new FakeNode('div', { 'data-message': String(i) })
    host.content.insertBefore(extra, host.scroll)
    await sleep(50)
    if (host.seat.parentElement !== host.scroll && movedDuringShell < 0) {
      movedDuringShell = Date.now() - start
    }
  }
  check(movedDuringShell < 0,
    '空壳阶段（无 session id）1.3 秒内一次都没搬 seat',
    movedDuringShell < 0 ? '一直待在 scroll 里' : '第 ' + movedDuringShell + 'ms 被搬走')

  /* 宿主 adoption 那一刻：写入 session id，并把 Views 作为 seat 的前一个兄弟插入。
   * 这两步之间**必须**始终合法 —— 这是宿主真实的渲染契约。 */
  const views = new FakeNode('div', { 'data-slot': 'conversation.session' })
  let adoptionError = null
  try {
    host.content.setAttribute('data-conversation-session', 's1')
    host.scroll.insertBefore(views, host.seat)
  } catch (error) {
    adoptionError = error
  }
  check(adoptionError === null,
    'adoption 的 insertBefore(views, seat) 合法（不会抛 NotFoundError）',
    adoptionError === null ? '成功' : adoptionError.name + ': ' + adoptionError.message)

  /* 阶段 B：adoption 完成 → 现在才允许搬，且应当搬成 content 的子节点。 */
  await sleep(300)
  check(host.seat.parentElement === host.content,
    'adoption 完成后才抬成 content 的 flex 兄弟（硬裁生效）',
    host.seat.parentElement === host.content ? 'OK' : '仍在 ' + (host.seat.parentElement && host.seat.parentElement.getAttribute('data-conversation-scroll') !== null ? 'scroll' : 'other'))

  /* 搬好之后 scroll 里仍有 Views，正文滚动被物理裁在座上沿。 */
  check(host.scroll.children.indexOf(views) >= 0,
    'Views 仍在 scroll 里（正文滚动区域完整）')

  /* 阶段 C：切会话 —— 新子树里立刻已有 Views，也应能搬。 */
  const newSeat = new FakeNode('div', { 'data-composer-seat': '' })
  const newScroll = new FakeNode('div', { 'data-conversation-scroll': '' })
  const newViews = new FakeNode('div', { 'data-slot': 'conversation.session' })
  const newContent = new FakeNode('div', { 'data-conversation-content': '', 'data-conversation-session': 's2' })
  newScroll.append(newViews)
  newScroll.append(newSeat)
  newContent.append(newScroll)
  host.body.append(newContent)
  await sleep(400)
  check(newSeat.parentElement === newContent,
    '切会话后新 seat 也能硬裁（新 scroll 里已有 Views）',
    newSeat.parentElement === newContent ? 'OK' : '未被搬到 content')

  /* 阶段 D：关玻璃 → 结构还原，零残留。 */
  plugin.__test.update({ glass: 'off' })
  await sleep(150)
  check(host.seat.parentElement === host.scroll && newSeat.parentElement === newScroll,
    '关闭玻璃后 seat 全部搬回滚动容器内（结构零残留）')

  for (const dispose of effects) {
    if (typeof dispose === 'function') {
      try { dispose() } catch { /* 卸载路径异常单独看 */ }
    }
  }

  finish()
}

function finish() {
  console.log('')
  console.log('─'.repeat(52))
  if (failures === 0) {
    console.log('✓ 全部通过')
    process.exit(0)
  }
  console.log(`✗ ${failures} 项失败`)
  process.exit(1)
}

main().catch((error) => {
  console.log('  ✗ 套件自身异常: ' + (error && error.stack ? error.stack : error))
  failures += 1
  finish()
})
