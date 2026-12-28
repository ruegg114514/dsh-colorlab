/* ============================================================
 * ColorLab 浮层探测脚本
 *
 * 用法：
 *   1. 在 DSH 里把「右侧历史记录」的悬浮窗打开并保持显示
 *      （鼠标悬停在那个条目上，不要动）
 *   2. 打开 DevTools 控制台（Ctrl+Shift+I → Console）
 *   3. 粘贴本文件全部内容，回车
 *   4. 把输出整段复制回来
 *
 * 它会列出所有 position:fixed/absolute 且自己带背景的元素，
 * 附带类名、计算样式、z-index、尺寸 —— 足够定位到目标。
 * ============================================================ */
(function probeFloats() {
  const out = []
  const all = document.querySelectorAll('*')
  for (const el of all) {
    const cs = getComputedStyle(el)
    if (cs.position !== 'fixed' && cs.position !== 'absolute') continue
    const bg = cs.backgroundColor
    const bgi = cs.backgroundImage
    const hasBg = (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') || (bgi && bgi !== 'none')
    if (!hasBg) continue
    const r = el.getBoundingClientRect()
    if (r.width < 40 || r.height < 20) continue
    out.push({
      cls: String(el.className || '').slice(0, 140),
      tag: el.tagName,
      role: el.getAttribute('role') || '(none)',
      pos: cs.position,
      z: cs.zIndex,
      bg: bg,
      bgImg: bgi === 'none' ? '' : bgi.slice(0, 60),
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      rect: Math.round(r.width) + 'x' + Math.round(r.height) + ' @' + Math.round(r.left) + ',' + Math.round(r.top),
      radius: cs.borderRadius,
      shadow: cs.boxShadow === 'none' ? '' : cs.boxShadow.slice(0, 60),
      opacity: cs.opacity,
    })
  }
  out.sort((a, b) => Number(b.z) - Number(a.z))
  console.log('%c=== ColorLab 浮层探测 ===', 'font-weight:bold;font-size:14px')
  console.log('共找到 ' + out.length + ' 个候选浮层')
  console.log('')
  out.forEach((o, i) => {
    console.log('[' + i + '] ' + o.tag + '  z=' + o.z + '  ' + o.rect)
    console.log('    class  : ' + o.cls)
    console.log('    role   : ' + o.role)
    console.log('    bg     : ' + o.bg + (o.bgImg ? '  +image:' + o.bgImg : ''))
    console.log('    blur   : ' + o.backdrop)
    console.log('    radius : ' + o.radius + '   opacity=' + o.opacity)
    if (o.shadow) console.log('    shadow : ' + o.shadow)
    console.log('')
  })
  console.log('%c把上面全部内容复制回来', 'color:#5FB3B3;font-weight:bold')
  return out
})()
