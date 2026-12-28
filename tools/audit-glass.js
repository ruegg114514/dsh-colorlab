/* ============================================================
 * ColorLab 玻璃覆盖审计
 *
 * 用法：DevTools 控制台粘贴运行（先打开你要查的那个弹窗/菜单）。
 *
 * 回答一个问题：**「是半透明的、却没被模糊」的元素都有哪些？**
 *
 * 判定「浮层」的结构特征（三者任一）：
 *   · position: fixed / absolute  且 z-index 解析为数字
 *   · 带 role="dialog|menu|listbox|tooltip|alertdialog"
 *   · 带 data-menu-material
 *
 * 判定「漏了玻璃」：
 *   · 背景色 alpha < 1（或 background-image 是渐变）
 *   · 计算样式 backdrop-filter === 'none'
 *   · 自身尺寸 > 40×20
 *
 * 对每个漏网元素还会打印**祖先链上的阻断源**（filter / opacity<1 /
 * contain:paint / isolation / transform-style / will-change），
 * 因为 backdrop-filter 采不到样时看起来和「没加」一模一样。
 * ============================================================ */
(function audit() {
  const log = (...a) => console.log(...a)
  const parseAlpha = (color) => {
    const m = /rgba?\(([^)]+)\)/.exec(color || '')
    if (!m) return 1
    const parts = m[1].split(',').map((x) => parseFloat(x.trim()))
    return parts.length >= 4 ? parts[3] : 1
  }
  const isLayer = (el) => {
    const cs = getComputedStyle(el)
    const pos = cs.position
    if (pos !== 'fixed' && pos !== 'absolute') {
      return el.getAttribute('role') !== null || el.hasAttribute('data-menu-material')
    }
    if (el.getAttribute('role') !== null || el.hasAttribute('data-menu-material')) return true
    return cs.zIndex !== 'auto'
  }
  const blockers = (el) => {
    const out = []
    let p = el.parentElement
    let depth = 0
    while (p && depth < 30) {
      const cs = getComputedStyle(p)
      const why = []
      if (cs.filter !== 'none') why.push('filter:' + cs.filter)
      if (cs.opacity !== '1') why.push('opacity:' + cs.opacity)
      if (cs.contain !== 'none' && /paint|layout|strict|content/.test(cs.contain)) why.push('contain:' + cs.contain)
      if (cs.isolation === 'isolate') why.push('isolation:isolate')
      if (cs.mixBlendMode !== 'normal') why.push('mix-blend-mode:' + cs.mixBlendMode)
      if (cs.transformStyle === 'preserve-3d') why.push('transform-style:preserve-3d')
      if (cs.willChange && /transform|filter|opacity/.test(cs.willChange)) why.push('will-change:' + cs.willChange)
      if (why.length > 0) {
        out.push({
          tag: p.tagName.toLowerCase(),
          cls: String(p.className || '').slice(0, 80),
          why: why.join(' + '),
        })
      }
      p = p.parentElement
      depth += 1
    }
    return out
  }

  log('%c=== 漏掉玻璃的浮层（有透明、无模糊）===', 'font-weight:bold;color:#EC5F67')
  let leaks = 0
  for (const el of document.querySelectorAll('body *')) {
    if (!(el instanceof HTMLElement)) continue
    const r = el.getBoundingClientRect()
    if (r.width < 40 || r.height < 20) continue
    if (!isLayer(el)) continue
    const cs = getComputedStyle(el)
    const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none'
    if (bf !== 'none') continue
    const a = parseAlpha(cs.backgroundColor)
    const hasGradient = /gradient/.test(cs.backgroundImage || '')
    if (a >= 1 && !hasGradient) continue
    leaks += 1
    log('')
    log('%c[' + leaks + '] ' + el.tagName.toLowerCase()
      + '  ' + Math.round(r.width) + 'x' + Math.round(r.height)
      + '  bg=' + cs.backgroundColor, 'color:#F9AE58;font-weight:bold')
    log('     class      : ' + String(el.className || '').slice(0, 140))
    log('     role       : ' + (el.getAttribute('role') || '(无)'))
    log('     data-menu  : ' + (el.hasAttribute('data-menu-material') ? 'yes' : 'no'))
    log('     position   : ' + cs.position + '  z-index=' + cs.zIndex)
    log('     父元素 class: ' + (el.parentElement ? String(el.parentElement.className || '').slice(0, 100) : '(无)'))
    const b = blockers(el)
    if (b.length === 0) log('     %c祖先链干净 → 没人给它加 backdrop-filter', 'color:#99C794')
    else for (const x of b) log('     %c阻断源: ' + x.tag + '.' + x.cls + ' → ' + x.why, 'color:#EC5F67')
  }
  if (leaks === 0) log('  %c没有漏网的浮层', 'color:#99C794')

  log('')
  log('%c=== 本次修复的关键断言 ===', 'font-weight:bold;color:#5FB3B3')
  const body = getComputedStyle(document.body)
  const token = body.getPropertyValue('--dsw-menu-backdrop-filter').trim()
  log('  --dsw-menu-backdrop-filter = ' + (token || '(空)'))
  log(token && token !== 'none'
    ? '%c  ✓ 令牌在 → 所有消费它的宿主浮层都有玻璃'
    : '%c  ✗ 令牌是 none/空 → 消费它的浮层会「透明但无模糊」（或当前是等高线模式）',
  token && token !== 'none' ? 'color:#99C794' : 'color:#EC5F67')

  log('')
  log('%c把输出复制回来', 'color:#5FB3B3;font-weight:bold')
})()
