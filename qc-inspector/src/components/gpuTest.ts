// GPU test: is the graphics card really working, not only detected?
//  1. hardware driver (not Windows "software / basic display" rendering)
//  2. draws correctly: known colours are drawn and read back pixel by pixel
//  3. video memory: a 4096x4096 texture (64 MB) is filled, drawn and read back
//  4. stable + speed: a moving 3D-like scene for a few seconds, no driver crash, fps >= minFps

export interface GpuTestResult {
  ok: boolean; fps: number; minFps: number; renderer: string; vendor: string; software: boolean;
  drawOk: boolean; memoryOk: boolean; lost: boolean; error?: string;
}

export function runGpuTest(seconds = 6, minFps = 10, onProgress?: (f: number) => void): Promise<GpuTestResult> {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const gl = canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false });
    const base = { fps: 0, minFps, drawOk: false, memoryOk: false, lost: false };
    if (!gl) { resolve({ ...base, ok: false, renderer: 'none', vendor: '', software: true, error: 'Graphics (WebGL) not available: driver problem' }); return; }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const vendor = String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    const software = /swiftshader|llvmpipe|basic render|microsoft basic|software/i.test(renderer);
    const fail = (error: string, extra: Partial<GpuTestResult> = {}) => resolve({ ...base, ...extra, ok: false, renderer, vendor, software, error });

    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const program = (vs: string, fs: string) => {
      const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
    };
    const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const px = (x: number, y: number) => { const b = new Uint8Array(4); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return b; };
    const near = (b: Uint8Array, r: number, g: number, bl: number) => Math.abs(b[0] - r) < 8 && Math.abs(b[1] - g) < 8 && Math.abs(b[2] - bl) < 8;

    // ---- 2. draws correctly: left half red, right half blue, read back
    const colorProg = program(
      'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }',
      'precision mediump float; uniform vec2 w; void main(){ gl_FragColor = gl_FragCoord.x < w.x * 0.5 ? vec4(1.0,0.0,0.0,1.0) : vec4(0.0,0.0,1.0,1.0); }');
    if (!colorProg) { fail('Shader compile failed: driver problem'); return; }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(colorProg);
    const cl = gl.getAttribLocation(colorProg, 'p'); gl.enableVertexAttribArray(cl); gl.vertexAttribPointer(cl, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(gl.getUniformLocation(colorProg, 'w'), canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const drawOk = near(px(100, 360), 255, 0, 0) && near(px(1180, 360), 0, 0, 255) && near(px(320, 100), 255, 0, 0) && near(px(960, 600), 0, 0, 255);
    if (!drawOk) { fail('Drawing test failed: wrong colours on screen (GPU or driver fault)', { drawOk }); return; }

    // ---- 3. video memory: 4096x4096 texture with a pattern, drawn to the screen, sampled back
    let memoryOk = false;
    try {
      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      const size = Math.min(4096, max);
      const data = new Uint8Array(size * size * 4);
      for (let i = 0; i < size * size; i++) { const y = Math.floor(i / size), x = i % size; const on = ((x >> 6) + (y >> 6)) % 2 === 0; data[i * 4] = on ? 0 : 255; data[i * 4 + 1] = on ? 255 : 0; data[i * 4 + 2] = 0; data[i * 4 + 3] = 255; }
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const texProg = program(
        'attribute vec2 p; varying vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }',
        'precision mediump float; varying vec2 uv; uniform sampler2D s; void main(){ gl_FragColor = texture2D(s, uv); }');
      if (texProg && gl.getError() === gl.NO_ERROR) {
        gl.useProgram(texProg);
        const tl = gl.getAttribLocation(texProg, 'p'); gl.enableVertexAttribArray(tl); gl.vertexAttribPointer(tl, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        // expected colour at a screen point = the texture square it lands on
        // sample the middle of pattern squares spread over the whole texture (corners, centre, edges)
        const n = size / 64;
        const squares = [[0, 0], [n - 1, n - 1], [0, n - 1], [n - 1, 0], [Math.floor(n / 2), Math.floor(n / 2)], [3, Math.floor(n / 3)], [Math.floor(n * 0.7), 5], [Math.floor(n / 4), Math.floor(n * 0.8)]];
        memoryOk = squares.every(([i, j]) => {
          const x = Math.floor((i * 64 + 32) / size * canvas.width), y = Math.floor((j * 64 + 32) / size * canvas.height);
          const b = px(x, y); return (i + j) % 2 === 0 ? near(b, 0, 255, 0) : near(b, 255, 0, 0);
        });
        gl.deleteTexture(tex);
      }
    } catch { memoryOk = false; }
    if (!memoryOk) { fail('Video memory test failed: large texture was not drawn correctly', { drawOk, memoryOk }); return; }

    // ---- 4. stable + speed
    const prog = program(
      'attribute vec2 p; uniform float t; varying vec2 v; void main(){ float a=t+p.x*3.0; v=p; gl_Position=vec4(p.x*cos(a)-p.y*sin(a), p.x*sin(a)+p.y*cos(a), 0.0, 1.0); }',
      'precision highp float; varying vec2 v; uniform float t; void main(){ float c=0.0; for(int i=0;i<24;i++){ c+=sin(v.x*float(i)+t)*cos(v.y*float(i)-t); } gl_FragColor=vec4(abs(sin(c)),abs(cos(c*0.5)),abs(sin(c*0.25+t)),1.0); }');
    if (!prog) { fail('Shader compile failed: driver problem', { drawOk, memoryOk }); return; }
    gl.useProgram(prog);
    const tri = new Float32Array(1200 * 6);
    for (let i = 0; i < tri.length; i++) tri[i] = Math.random() * 2 - 1;
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, tri, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tLoc = gl.getUniformLocation(prog, 't');

    const start = performance.now();
    let frames = 0;
    const frame = () => {
      const el = (performance.now() - start) / 1000;
      if (gl.isContextLost()) { fail('Graphics driver crashed during the test (context lost)', { drawOk, memoryOk, lost: true, fps: Math.round(frames / Math.max(el, 0.001)) }); return; }
      gl.uniform1f(tLoc, el);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, tri.length / 2);
      gl.finish();
      frames++;
      onProgress?.(Math.min(1, el / seconds));
      if (el < seconds) requestAnimationFrame(frame);
      else {
        const fps = Math.round(frames / el);
        const ok = !software && fps >= minFps;
        resolve({ ok, fps, minFps, renderer, vendor, software, drawOk, memoryOk, lost: false,
          error: software ? 'Software rendering: graphics driver missing' : fps < minFps ? `Too slow: ${fps} fps (needs ${minFps})` : undefined });
      }
    };
    requestAnimationFrame(frame);
  });
}
