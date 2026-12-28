#!/usr/bin/env node
/**
 * LaTeX 高亮测试。
 *
 * 做法：**把 Sublime 的 `LaTeX.sublime-syntax` / `TeX.sublime-syntax` 整份移植过来**
 * （`tools/build-tex-grammar.py` 编译语法 → `tools/tex-tokenizer.mjs` 跑分词 →
 * `tools/build-mariana-colors.py` 编译配色 → `tools/tex-colors.mjs` 求颜色），
 * 不再靠「按 token 猜颜色」那一套。
 *
 * 本测试锁四件事：
 *   A. 语法/配色/引擎的**生成区与真源一致**（防止手改了 client.js 忘了重新生成）
 *   B. 判定 LaTeX 块的内容特征
 *   C. 渲染出的**每个字符的颜色**与 Sublime 一致
 *   D. 渲染层挂载/卸载：不动宿主的节点，只加兄弟层 + 隐藏原层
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
 * 最小 DOM 替身
 * ------------------------------------------------------------------ */

function makeEl(tag, text) {
  const classes = new Set()
  const node = {
    tagName: String(tag).toUpperCase(),
    children: [],
    parentNode: null,
    isConnected: true,
    dataset: {},
    _classes: classes,
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toString: () => [...classes].join(' '),
    },
    get className() {
      return [...classes].join(' ')
    },
    set className(v) {
      classes.clear()
      String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c))
    },
    appendChild(child) {
      child.parentNode = node
      node.children.push(child)
      return child
    },
    removeChild(child) {
      node.children = node.children.filter((c) => c !== child)
      child.parentNode = null
      return child
    },
    remove() {
      if (node.parentNode !== null) node.parentNode.removeChild(node)
      node.isConnected = false
    },
    querySelectorAll: () => [],
  }
  let inner = text === undefined ? '' : String(text)
  Object.defineProperty(node, 'textContent', {
    get: () => (node.children.length === 0
      ? inner
      : inner + node.children.map((c) => c.textContent).join('')),
    set: (v) => { inner = String(v) },
  })
  let html = ''
  Object.defineProperty(node, 'innerHTML', {
    get: () => html,
    set: (v) => { html = String(v) },
  })
  return node
}

function createFakeDom(pres) {
  const created = []
  const head = { children: [], appendChild(n) { this.children.push(n); n.parentNode = this; created.push(n); return n }, removeChild(n) { this.children = this.children.filter((c) => c !== n) } }
  return {
    pres,
    created,
    document: {
      head,
      documentElement: { attributes: {}, setAttribute() {}, removeAttribute() {} },
      body: { tagName: 'BODY' },
      querySelectorAll(sel) {
        if (sel === 'pre.shiki') return pres
        const m = /^pre\.(.+)$/.exec(sel)
        if (m !== null) return pres.filter((p) => p._classes.has(m[1]))
        return []
      },
      createElement: (tag) => { const el = makeEl(tag); created.push(el); return el },
    },
  }
}

function loadPlugin(dom) {
  let captured = null
  const fakeWindow = {
    __ModuleLoader__: { load: (d) => { captured = d } },
    React: undefined,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  const source = readFileSync(join(root, 'client.js'), 'utf8')
  const fakeRequire = (id) => {
    if (id === 'react') {
      return {
        createElement: (...a) => ({ args: a }), Fragment: 'f',
        useSyncExternalStore: (s, g) => g(), useState: (v) => [v, () => {}],
      }
    }
    throw new Error('unexpected require: ' + id)
  }
  new Function('window', 'document', 'require', 'setTimeout', source)(
    fakeWindow, dom ? dom.document : undefined, fakeRequire, () => ({ unref() {} }),
  )
  if (captured === null) throw new Error('client.js 没有注册 bundle')
  return captured.factory(fakeRequire)
}

/* ------------------------------------------------------------------ *
 * A. 生成区与真源一致
 * ------------------------------------------------------------------ */

console.log('')
console.log('dsh-colorlab LaTeX 测试')
console.log('─'.repeat(56))
console.log('  A. 生成区与 tools/ 真源一致')

const mod = loadPlugin(null)
const t = mod.__test

const truthGrammar = JSON.parse(readFileSync(join(root, 'tools/tex-grammar.json'), 'utf8'))
const truthColors = JSON.parse(readFileSync(join(root, 'tools/mariana-colors.json'), 'utf8'))
check(JSON.stringify(t.TEX_GRAMMAR) === JSON.stringify(truthGrammar),
  '嵌入的语法与 tools/tex-grammar.json 一致',
  `${Object.keys(t.TEX_GRAMMAR.contexts).length} 个 context`)
check(JSON.stringify(t.TEX_COLORS) === JSON.stringify(truthColors),
  '嵌入的配色与 tools/mariana-colors.json 一致',
  `${t.TEX_COLORS.rules.length} 条规则`)

/* 语法确实来自 Sublime：抽查几条原文规则 */
const greeksRule = (truthGrammar.contexts['math-greeks'] || [])[0]
check(greeksRule !== undefined && greeksRule.scope === 'keyword.other.math.greek.tex',
  'math-greeks 的 scope 与 TeX.sublime-syntax 一致', greeksRule && greeksRule.scope)
check(greeksRule !== undefined && greeksRule.captures && greeksRule.captures['1'] === 'punctuation.definition.backslash.tex',
  '反斜杠是**独立捕获**（所以能单独染青）', greeksRule && JSON.stringify(greeksRule.captures))
const sectionRule = (truthGrammar.contexts['sections'] || [])[0]
check(sectionRule !== undefined && sectionRule.captures && sectionRule.captures['2'] === 'punctuation.definition.backslash.latex',
  'sections 规则带反斜杠捕获', sectionRule && JSON.stringify(Object.keys(sectionRule.captures || {})))

/* ------------------------------------------------------------------ *
 * B. 判定 LaTeX 块
 * ------------------------------------------------------------------ */

console.log('  B. 只按宿主声明的语言名判定（不猜内容）')

/** 造一个带横幅（语言名）的代码块。 */
function preWithLang(text, lang) {
  const banner = makeEl('div')
  const span = makeEl('span', lang)
  banner.appendChild(span)
  banner.querySelector = (sel) => (sel === 'span' ? span : null)
  const block = makeEl('div')
  block._classes.add('md-code-block')
  const pre = makeEl('pre', text)
  block.appendChild(banner)
  block.appendChild(pre)
  block.querySelector = (sel) => (sel === '[data-code-block-banner]' ? banner : null)
  pre.closest = (sel) => (sel === '.md-code-block' ? block : null)
  return pre
}

/* ---- B1. 读语言名 ---- */
check(t.blockLanguageOf(preWithLang('', 'latex')) === 'latex', '读出语言名 latex')
check(t.blockLanguageOf(preWithLang('', 'Python')) === 'python', '归一化成小写')
check(t.blockLanguageOf(preWithLang('', '  TeX  ')) === 'tex', '去掉首尾空白')
check(t.blockLanguageOf(makeEl('pre', 'x')) === null, '没有横幅 → null')
check(t.blockLanguageOf(preWithLang('', '代码')) === null, '横幅是中文说明文字 → null')
check(t.blockLanguageOf(preWithLang('', 'code')) === null, '横幅是 code 标签 → null')

/* ---- B2. 只有 LaTeX 语言名才渲染 ---- */
for (const lang of ['latex', 'tex', 'ltx']) {
  check(t.shouldRenderLatex(preWithLang('\\chapter{x}', lang)) === true, `语言名 ${lang} → 渲染`)
}

/* ---- B3. 误判回归：你报的这四种语言，以及同类 ---- */
/* 根因是早先那套「猜内容」的兜底：
   `\d{4}` `\w{2}` 命中「≥2 个 \cmd{」→ js/yaml/json 中招；
   `"C:\Users\$env:USERNAME"` 命中「$…\cmd…$」→ ps1 中招。 */
const otherLanguages = [
  ['javascript', 'const dateRe = /\\d{4}-\\d{2}-\\d{2}/;\nexport function f(v) { return `${v}\\n`; }\n'],
  ['js', 'const p = "C:\\\\Users\\\\name";\nconst q = /\\w{2}/;\n'],
  ['yaml', "pattern: '\\d{2}/\\d{2}'\npath: C:\\Users\\{name}\\data\n"],
  ['json', '{"pattern": "\\\\d{4}", "alt": "\\\\w{2}"}\n'],
  ['powershell', '$path = "C:\\Users\\$env:USERNAME\\file.txt"\nif (Test-Path $path) { Write-Host "ok" }\n'],
  ['python', 'import re\nm = re.match(r"\\d{4}", s)\n'],
  ['sql', 'SELECT * FROM t WHERE a = 1;'],
  ['markdown', '# Title\n\\d{2} and \\w{2}'],
  ['bash', 'echo "$HOME\\dir" && ls /tmp'],
]
for (const [lang, text] of otherLanguages) {
  check(t.shouldRenderLatex(preWithLang(text, lang)) === false, `语言名 ${lang} → 不渲染`)
  /* 就算内容真的长得像 LaTeX，也不许越界 */
  check(t.shouldRenderLatex(preWithLang('\\chapter{从经典到量子}\\label{ch:x}', lang)) === false,
    `语言名 ${lang} → 内容再像 LaTeX 也不渲染`)
}

/* ---- B4. 读不到语言名 → 不碰（退回 Shiki） ---- */
check(t.shouldRenderLatex(makeEl('pre', '\\chapter{从经典到量子}')) === false,
  '读不到语言名 → 不渲染（宁可漏，不可误伤）')

/* ------------------------------------------------------------------ *
 * B2. 不变量：token 必须逐字符覆盖原文，渲染不得增删字符
 *     （这条抓到过真 bug：`sections` 规则的反斜杠捕获**嵌套**在命令捕获内部，
 *      分段时没夹住起点 → 反斜杠被输出两遍）
 * ------------------------------------------------------------------ */

console.log('  B2. 不变量：逐字符覆盖 / 渲染不增删')

const invariantCases = [
  '\\begin{summarybox}[title={x}]\\label{ch:y}\\section{标题}',
  '$\\hH=-\\frac{\\hbar^2}{2m}\\lap-\\frac{e^2}{r}$? 那个 $\\lap$ 是天上掉下来的吗？',
  '\\bi \\zh{频率与角频率}: $E=h\\nu=\\hbar\\omega$，其中 $\\omega=2\\pi\\nu$。',
  '\\chapter{从经典到量子}\\label{ch:whyquant}',
  'normal text\nsecond line\n',
  '',
]
for (const text of invariantCases) {
  const toks = t.tokenize(text, t.TEX_GRAMMAR).tokens
  let pos = 0
  let contiguous = true
  for (const tk of toks) {
    if (tk.start !== pos || tk.end < tk.start) contiguous = false
    pos = Math.max(pos, tk.end)
  }
  if (pos !== text.length) contiguous = false
  const rejoined = toks.map((tk) => text.slice(tk.start, tk.end)).join('')
  const label = JSON.stringify(text.slice(0, 26))
  check(contiguous && rejoined === text, `token 首尾相接且完整覆盖 ${label}`)
  const stripped = t.renderTexHtml(text).replace(/<[^>]*>/g, '')
  check(stripped === text, `渲染出的文本 == 原文 ${label}`)
}

/* ------------------------------------------------------------------ *
 * C. 逐字符颜色（与 Sublime 的 scope 表对齐）
 * ------------------------------------------------------------------ */

console.log('  C. 渲染出的颜色')

const TEAL = '#5FB4B4'
const BLUE = '#6699CC'
const PURPLE = '#C695C6'
const ORANGE = '#F9AE58'
const RED2 = '#F97B58'
const FG = '#D8DEE9'

/** 从渲染出的 HTML 里抽 `[颜色, 文本]` 序列。 */
function pieces(html) {
  const out = []
  const re = /<span style="color:(#[0-9A-Fa-f]{6})([^"]*)">([^<]*)<\/span>/g
  let m
  while ((m = re.exec(html)) !== null) out.push({ fg: m[1], fs: m[2], text: m[3] })
  return out
}
const fgOf = (html, text) => {
  const hit = pieces(html).find((p) => p.text === text)
  return hit === undefined ? null : hit.fg
}

{
  /* 你给的那一行 —— 反斜杠独立成段、花括号青、数字橙、运算符橙红 */
  const html = t.renderTexHtml('$\\hH=-\\frac{\\hbar^2}{2m}\\lap-\\frac{e^2}{r}$')
  check(fgOf(html, '$') === TEAL, '$ → 青', fgOf(html, '$'))
  check(fgOf(html, '\\') === TEAL || fgOf(html, '\\') === BLUE,
    '反斜杠自成一段（不会再和命令名糊在一起）')
  check(fgOf(html, '{') === TEAL, '{ → 青', fgOf(html, '{'))
  check(fgOf(html, '}') === TEAL, '} → 青', fgOf(html, '}'))
  check(fgOf(html, '=') === RED2, '= → 橙红（keyword.operator）', fgOf(html, '='))
  check(fgOf(html, '2') === ORANGE, '数字 2 → 橙（constant.numeric）', fgOf(html, '2'))
  check(fgOf(html, 'hbar') === PURPLE, '\\hbar → 紫（keyword.other.math.symbol）', fgOf(html, 'hbar'))
  check(fgOf(html, 'm') === FG, '标识符 m → 正文色', fgOf(html, 'm'))
  const mPiece = pieces(html).find((p) => p.text === 'm')
  check(mPiece !== undefined && mPiece.fs.includes('italic'), '标识符是斜体（markup.italic.math）')
}

{
  /* 自定义宏 \zh{...}：花括号**统一青**，这正是之前白掉的那个 */
  const html = t.renderTexHtml('\\bi \\zh{频率与角频率}: $E=h\\nu$')
  const ps = pieces(html)
  check(ps[0].fg === TEAL && ps[0].text === '\\', '\\bi 的反斜杠 → 青')
  check(ps[1].fg === BLUE && ps[1].text === 'bi', 'bi → 蓝（support.function.general）')
  const braces = ps.filter((p) => p.text === '{' || p.text === '}')
  check(braces.length === 2 && braces.every((p) => p.fg === TEAL),
    '\\zh{ 的花括号也是青（不再跟随命令色）', braces.map((p) => p.fg).join(' '))
  check(fgOf(html, 'nu') === PURPLE, '数学内置 \\nu → 紫')
  check(fgOf(html, 'E') === FG, '数学标识符 E → 正文色')
}

{
  /* 文本模式的 \\begin / \\label → 紫（keyword.control.*） */
  const html = t.renderTexHtml('\\begin{summarybox}[title={x}]\\label{ch:y}')
  check(fgOf(html, 'begin') === PURPLE, '\\begin → 紫', fgOf(html, 'begin'))
  check(fgOf(html, 'label') === PURPLE, '\\label → 紫', fgOf(html, 'label'))
}

{
  /* 转义与结构 */
  const html = t.renderTexHtml('a<b & c\nd')
  check(html.includes('&lt;') && html.includes('&amp;'), 'HTML 转义（< 和 &）')
  check((html.match(/<span class="line">/g) || []).length === 2, '两行 → 两个 .line（行号靠它画）', String((html.match(/<span class="line">/g) || []).length))
  check(html.includes('\n'), '行间有换行文本节点')
}

{
  /* 注释 */
  const html = t.renderTexHtml('% 这是注释')
  check(fgOf(html, '% 这是注释') === '#A6ACB9', '注释 → blue6 灰', fgOf(html, '% 这是注释'))
}

/* ------------------------------------------------------------------ *
 * D. 渲染层挂载：不动宿主的 DOM
 * ------------------------------------------------------------------ */

console.log('  D. 渲染层挂载')

{
  const original = makeEl('code', '\\bi \\zh{频率与角频率}: $E=h\\nu$')
  const pre = makeEl('pre')
  pre._classes.add('shiki')
  pre.appendChild(original)
  /* 横幅声明语言名 —— 现在只有语言名说了算 */
  const langSpan = makeEl('span', 'latex')
  const banner = makeEl('div')
  banner.appendChild(langSpan)
  banner.querySelector = (sel) => (sel === 'span' ? langSpan : null)
  const block = makeEl('div')
  block._classes.add('md-code-block')
  block.querySelector = (sel) => (sel === '[data-code-block-banner]' ? banner : null)
  block.appendChild(pre)
  pre.closest = (sel) => (sel === '.md-code-block' ? block : null)
  const dom = createFakeDom([pre])
  const mod2 = loadPlugin(dom)
  const theme = {
    ctx: { on: () => () => {} },
    getTheme: () => ({ active: { colorScheme: 'dark', tokens: {} }, preference: 'dark', revision: 1 }),
    overrideTokens: () => () => {},
  }
  mod2.apply({
    effect(f) { f() }, on: () => () => {},
    get: (n) => (n === 'theme' ? theme : undefined), theme,
  })

  check(pre._classes.has('dmt-latex'), '块被标记 dmt-latex')
  check(original._classes.has('dmt-tex-hidden'), '宿主原本的 <code> 被隐藏（但仍在 DOM 里）')
  const layer = pre.children.find((c) => c._classes.has('dmt-tex-layer'))
  check(layer !== undefined, '追加了我们自己的渲染层')
  check(layer !== undefined && layer.innerHTML.includes('color:#5FB4B4'), '层里有青色的反斜杠')
  check(original.textContent === '\\bi \\zh{频率与角频率}: $E=h\\nu$', '宿主节点的文本**原封不动**（React 可以继续更新它）')

  /* 宿主内容变了（模拟流式/重渲染）→ 层要跟着重画 */
  const before = layer.innerHTML
  original.textContent = '\\chapter{新标题}'
  t.syncTexLayer(pre, '\\chapter{新标题}')
  check(layer.innerHTML !== before, '原文变了 → 层重画')
  check(layer.innerHTML.includes('chapter'), '新内容进了层')

  /* 卸载 → 恢复宿主显示 */
  t.disposeTexLayer(pre)
  check(pre.children.every((c) => !c._classes.has('dmt-tex-layer')), '卸载后渲染层已移除')
  check(!original._classes.has('dmt-tex-hidden'), '卸载后宿主 <code> 恢复显示')
}

/* ------------------------------------------------------------------ *
 * E. 重渲染风暴防护（bug 2 回归锁，2026-11-02）
 *
 * ## 这个套件锁的是什么
 *
 * 用户报「页面突然卡死，大部分地方冻结，只有一小块地方还能动」。
 *
 * 真因：LaTeX 观察器挂在 body 上（流式输出时**每一帧**都有 childList 变动），
 * 原来每次都用固定 50ms 合帧、合帧一结束就被下一次变动重新武装 ——
 * 而每次合帧都是一次**整块重分词 + 重着色 + 整个 innerHTML 重写**。
 *
 * 实测（tools/bench-hotpath.mjs，node v24 / V8）：
 *
 *   2.3 KB  →  9.4 ms，输出 53 KB / 1.3k span
 *   28.7 KB → 75.3 ms，输出 661 KB / 16,464 span（23 倍膨胀）
 *
 * 占空比接近 100%，单次任务可达数秒，且成本随流式长度**超线性**增长。
 * 主线程被占满 → 输入/点击/React 渲染全部排队（"整页冻结"），
 * 只有合成器驱动的东西还在动（worker 画的等高线、transform 动画、
 * 原生滚动）—— 正是"只有一小块地方能动"。
 *
 * 三条修正各锁一条：
 *   E1 脏块集合：只为变动涉及的块重渲染，不再全文档扫描
 *   E2 自适应合帧：压力越大等待越久（50 → 120 → 250ms）
 *   E3 超大块上限：超过阈值直接交回宿主 Shiki
 * ------------------------------------------------------------------ */

console.log('  E. 重渲染风暴防护（bug 2）')

{
  const mkBlock = (text) => {
    const original = makeEl('code', text)
    const pre = makeEl('pre')
    pre._classes.add('shiki')
    pre.appendChild(original)
    const langSpan = makeEl('span', 'latex')
    const banner = makeEl('div')
    banner.appendChild(langSpan)
    banner.querySelector = (sel) => (sel === 'span' ? langSpan : null)
    const block = makeEl('div')
    block._classes.add('md-code-block')
    block.querySelector = (sel) => (sel === '[data-code-block-banner]' ? banner : null)
    block.appendChild(pre)
    pre.closest = (sel) => (sel === '.md-code-block' ? block : null)
    return pre
  }
  const theme = {
    ctx: { on: () => () => {} },
    getTheme: () => ({ active: { colorScheme: 'dark', tokens: {} }, preference: 'dark', revision: 1 }),
    overrideTokens: () => () => {},
  }
  const startWith = (pres) => {
    const dom = createFakeDom(pres)
    const mod = loadPlugin(dom)
    mod.apply({
      effect(f) { f() }, on: () => () => {},
      get: (n) => (n === 'theme' ? theme : undefined), theme,
    })
    return mod.__test
  }

  /* ---- E1. 脏块集合：只重画被报脏的那个块 ---- */
  const blockA = mkBlock('\\chapter{甲}')
  const blockB = mkBlock('\\chapter{乙}')
  const t3 = startWith([blockA, blockB])
  t3.syncLatexSheet()
  const layersOf = (pre) => pre.children.filter((c) => c._classes.has('dmt-tex-layer'))
  check(layersOf(blockA).length === 1 && layersOf(blockB).length === 1,
    '全量扫描给两个块都挂上了渲染层')

  const bBefore = layersOf(blockB)[0].innerHTML
  blockA.children[0].textContent = '\\chapter{甲改}'
  t3.syncLatexSheet(new Set([blockA]))
  check(layersOf(blockA)[0].innerHTML === t3.renderTexHtml('\\chapter{甲改}'),
    '脏块 A 被重画（内容跟上）')
  check(layersOf(blockB)[0].innerHTML === bBefore,
    '未报脏的块 B **没有**被重画（内容不变）')

  /* ---- E3. 超大块：交回宿主 Shiki ---- */
  const hugeText = '\\section{大块}\n' + 'x &= y + z \\\\\n'.repeat(4000)
  check(hugeText.length > 48 * 1024, '构造的测试块确实超过上限',
    String(hugeText.length) + ' chars')
  const hugeBlock = mkBlock(hugeText)
  const tHuge = startWith([hugeBlock])
  tHuge.syncLatexSheet()
  check(hugeBlock.children.every((c) => !c._classes.has('dmt-tex-layer')),
    '超过 48KB 的块不挂我们的渲染层（交回宿主 Shiki）')
  check(!hugeBlock._classes.has('dmt-latex'),
    '超大块不标 dmt-latex（否则覆盖表会把它当 LaTeX 处理）')

  const smallBlock = mkBlock('\\chapter{刚好小}')
  const tSmall = startWith([smallBlock])
  tSmall.syncLatexSheet()
  check(smallBlock.children.some((c) => c._classes.has('dmt-tex-layer')),
    '未超上限的块仍然挂渲染层（不是全部关掉）')
}

/* ---- E2. 自适应合帧：压力越大延迟越久（源码级双向锁） ---- */
{
  const srcText = readFileSync(join(root, 'client.js'), 'utf8')
  check(/const LATEX_RESCAN_DELAYS = \[50, 120, 250\]/.test(srcText),
    '合帧延迟档是 50/120/250ms（压力分三档）')
  const schedSrc = srcText.slice(srcText.indexOf('function scheduleLatexRescan'),
    srcText.indexOf('function scheduleLatexRescan') + 2200)
  check(/LATEX_RESCAN_DELAYS\[tier\]/.test(schedSrc),
    'scheduleLatexRescan 按压力档取延迟（不是写死 50）')
  check(/latexPressureCount/.test(schedSrc) && /LATEX_PRESSURE_WINDOW/.test(schedSrc),
    '有压力采样（1 秒窗口计数）')
  check(/const LATEX_PRESSURE_SAMPLES = \[3, 6\]/.test(srcText),
    '压力阈值 3 / 6（0-2 批 → 50ms，3-5 → 120ms，≥6 → 250ms）')
  /* 观察器必须把 records 传进来 —— 否则脏集永远是空的，退化成全量扫描。 */
  check(/new MutationObserver\(\(records\) => scheduleLatexRescan\(records\)\)/.test(srcText),
    '观察器把变动记录传给合帧函数（脏集路径的入口）')
  check(/if \(latexDirtyBlocks === null\) latexDirtyBlocks = new Set\(\)/.test(srcText),
    '脏块集合在合帧窗口内累积')
  check(/blocks = document\.querySelectorAll\('pre\.shiki'\)/.test(srcText),
    '设置变更时仍走全量扫描（syntax 开关要影响每个块）')
}

console.log('')
if (failures > 0) {
  console.log(`✗ ${failures} 项失败`)
  process.exit(1)
}
console.log('✓ 全部通过')
