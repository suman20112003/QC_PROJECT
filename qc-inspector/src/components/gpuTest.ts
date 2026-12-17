// GPU rendering test (spec: "Detection, VRAM, driver; selected rendering test").
// Draws a heavy WebGL scene for a few seconds off-screen and measures frames per second.

export interface GpuTestResult { ok: boolean; fps: number; renderer: string; vendor: string; software: boolean; error?: string }

export function runGpuTest(seconds = 5, onProgress?: (f: number) => void): Promise<GpuTestResult> {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const gl = canvas.getContext('webgl', { antialias: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false });
    if (!gl) { resolve({ ok: false, fps: 0, renderer: 'none', vendor: '', software: true, error: 'WebGL is not available (graphics driver problem)' }); return; }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const vendor = String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
    const software = /swiftshader|llvmpipe|basic render|microsoft basic|software/i.test(renderer);

    const vs = `attribute vec2 p; uniform float t; varying vec2 v; void main(){ float a=t+p.x*3.0; v=p; gl_Position=vec4(p.x*cos(a)-p.y*sin(a), p.x*sin(a)+p.y*cos(a), 0.0, 1.0); }`;
    const fs = `precision highp float; varying vec2 v; uniform float t; void main(){ float c=0.0; for(int i=0;i<64;i++){ c+=sin(v.x*float(i)+t)*cos(v.y*float(i)-t); } gl_FragColor=vec4(abs(sin(c)),abs(cos(c*0.5)),abs(sin(c*0.25+t)),1.0); }`;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { resolve({ ok: false, fps: 0, renderer, vendor, software, error: 'Shader compile failed' }); return; }
    gl.useProgram(prog);
    const tri = new Float32Array(3000 * 6);
    for (let i = 0; i < tri.length; i++) tri[i] = Math.random() * 2 - 1;
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, tri, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tLoc = gl.getUniformLocation(prog, 't');

    const start = performance.now();
    let frames = 0;
    const frame = () => {
      const el = (performance.now() - start) / 1000;
      gl.uniform1f(tLoc, el);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, tri.length / 2);
      gl.finish();
      frames++;
      onProgress?.(Math.min(1, el / seconds));
      if (el < seconds) requestAnimationFrame(frame);
      else {
        const fps = Math.round(frames / el);
        const lost = gl.isContextLost();
        resolve({ ok: !lost && !software && fps >= 20, fps, renderer, vendor, software, error: lost ? 'Graphics context lost (driver crash)' : undefined });
      }
    };
    requestAnimationFrame(frame);
  });
}
