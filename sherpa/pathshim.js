// sherpa-onnx 의 Node용 WASM 빌드를 브라우저(워커)에서 쓰기 위한 최소 'path' 대용
(function () {
  function normalize(p) {
    const abs = p.startsWith('/'); const out = [];
    for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(s); }
    let r = (abs ? '/' : '') + out.join('/'); if (!r) r = abs ? '/' : '.'; if (p.endsWith('/') && r !== '/') r += '/'; return r;
  }
  const path = {
    isAbsolute: (p) => p.startsWith('/'),
    normalize,
    dirname: (p) => { const i = p.replace(/\/+$/, '').lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : p.slice(0, i); },
    basename: (p, ext) => { let b = p.replace(/\/+$/, ''); b = b.slice(b.lastIndexOf('/') + 1); if (ext && b.endsWith(ext)) b = b.slice(0, -ext.length); return b; },
    join: (...a) => normalize(a.filter(Boolean).join('/')),
  };
  path.resolve = (...a) => { let r = ''; for (let i = a.length - 1; i >= 0 && !r.startsWith('/'); i--) if (a[i]) r = a[i] + (r ? '/' + r : ''); return normalize('/' + r.replace(/^\/+/, '')).replace(/(.)\/$/, '$1'); };
  path.relative = (from, to) => { const f = path.resolve(from).split('/').filter(Boolean), t = path.resolve(to).split('/').filter(Boolean); let i = 0; while (i < f.length && i < t.length && f[i] === t[i]) i++; return [...f.slice(i).map(() => '..'), ...t.slice(i)].join('/'); };
  path.sep = '/'; path.posix = path;
  self.require = (name) => { if (name === 'path') return path; return {}; };
})();
