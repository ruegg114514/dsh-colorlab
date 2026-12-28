/* 微基准：插件内两条会被 DOM 变动反复触发的重活。
 *
 *   1. renderTexHtml —— LaTeX 块每次文本变化都整块重分词 + 重着色；
 *   2. detectPopoverClasses —— 每次（样式表数量变化时）遍历全部宿主样式表，
 *      每条规则读 3 个属性。
 *
 * 目的：给「流式输出时主线程被按死」提供一个量级判断。
 * 用法：node tools/bench-hotpath.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

function loadPlugin(fakeDocument) {
  let captured = null
  const fakeWindow = {
    __ModuleLoader__: { load(definition) { captured = definition } },
    React: undefined,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  const source = readFileSync(join(root, 'client.js'), 'utf8')
  const fakeRequire = (id) => {
    if (id === 'react') return { createElement: () => null, Fragment: 'fragment', useSyncExternalStore: () => ({}) }
    throw new Error('unexpected require: ' + id)
  }
  const run = new Function('window', 'document', 'require', 'setTimeout', source)
  run(fakeWindow, fakeDocument, fakeRequire, () => ({ unref() {} }))
  return captured.factory(fakeRequire)
}

const exportsObj = loadPlugin({ styleSheets: [] })
const t = exportsObj.__test

/* ---------------- 1. LaTeX 渲染 ---------------- */
const { renderTexHtml } = t
const body = String.raw`\section{Introduction}
The quick brown fox jumps over the lazy dog. $\alpha + \beta = \gamma$ % comment
Some \textbf{bold} and \textit{italic} text with \cite{ref1} and \ref{sec:x}.
\begin{align}
  a &= b + c \\
  d &= e
\end{align}
`
const samples = {
  'small 8 行': String.raw`\begin{align}
a &= b + c \\
d &= e
\end{align}`,
  'medium 160 行': body.repeat(20),
  'large 400 行': body.repeat(50),
}
console.log('== renderTexHtml（整块重分词 + 重着色）==')
for (const [name, text] of Object.entries(samples)) {
  renderTexHtml(text)
  const rounds = name.startsWith('small') ? 50 : 8
  const t0 = performance.now()
  for (let i = 0; i < rounds; i += 1) renderTexHtml(text)
  console.log(`   ${name.padEnd(14)} ${String(text.length).padStart(7)} chars → ${((performance.now() - t0) / rounds).toFixed(2)} ms/次`)
}

/* ---------------- 2. 宿主样式表全遍历 ---------------- */
const asarCandidates = [
  process.env.DSH_ASAR,
  'D:\\dsh\\resources\\app.asar',
  join(process.env.LOCALAPPDATA || '', '@deepseek-ai', 'dsh-desktop', 'resources', 'app.asar'),
]
const asarPath = asarCandidates.find((p) => p && (() => { try { return readFileSync(p) } catch { return false } })())
if (!asarPath) {
  console.log('\n（找不到 app.asar，跳过样式表基准）')
  process.exit(0)
}
const asarText = readFileSync(asarPath, 'latin1')
/* 抓出所有 CSS 文本（宿主每个模块注入一个 <style>，内容以 latin1 可读）。 */
const blocks = []
const re = /const css(?:\$[\dA-Za-z]+)? = "([^"]{200,})";/g
let m
while ((m = re.exec(asarText)) !== null) blocks.push(m[1])
console.log(`\n== detectPopoverClasses（宿主真实 CSS 规模）==`)
console.log(`   asar 内 CSS 文本块：${blocks.length} 个`)

/* 每个块按真实 CSSOM 的形状切成规则对象。 */
function toCssom(cssText) {
  const out = []
  const rule = /([^{}]+)\{([^}]*)\}/g
  let r
  while ((r = rule.exec(cssText)) !== null) {
    const map = {}
    for (const d of r[2].split(';')) {
      const i = d.indexOf(':')
      if (i < 0) continue
      map[d.slice(0, i).trim()] = d.slice(i + 1).trim()
    }
    out.push({
      selectorText: r[1].trim(),
      cssText: r[0],
      style: { getPropertyValue: (k) => map[k] || '' },
    })
  }
  return out
}

const sheets = blocks.map((css) => ({ cssRules: toCssom(css) }))
const ruleCount = sheets.reduce((n, s) => n + s.cssRules.length, 0)
console.log(`   规则总数：${ruleCount}`)
const exp2 = loadPlugin({ styleSheets: sheets })
const detectPopoverClasses = exp2.__test.detectPopoverClasses
detectPopoverClasses()
const t0 = performance.now()
const found = detectPopoverClasses()
const cost = performance.now() - t0
console.log(`   一次全量扫描：${cost.toFixed(1)} ms（命中 ${found.length} 个类）`)
console.log('   命中类：', found.join(', '))
