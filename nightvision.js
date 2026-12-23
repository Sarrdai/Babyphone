"use strict";

// Low-light video: averages frames over time to remove noise, then amplifies the result.
// Runs on the baby device, because video compression would discard dark details.
class NightVision {
  static WIDTH = 640; // downscaling also averages noise and saves battery

  static VERTEX = `#version 300 es
    out vec2 uv;
    void main() {
      uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
    }`;

  // Moving areas (difference on a coarse, low-noise level) are averaged less to limit ghosting.
  static ACCUMULATE = `#version 300 es
    precision highp float;
    uniform sampler2D frame, history;
    uniform float reset;
    in vec2 uv;
    out vec4 color;
    void main() {
      vec3 now = texture(frame, uv).rgb;
      vec3 coarseNow = textureLod(frame, uv, 5.0).rgb;
      vec3 coarseOld = textureLod(history, uv, 4.0).rgb;
      float level = max(dot(coarseOld, vec3(0.333)), 0.02);
      float motion = smoothstep(0.25, 0.8, length(coarseNow - coarseOld) / level);
      color = vec4(mix(texture(history, uv).rgb, now, max(reset, mix(0.08, 0.6, motion))), 1.0);
    }`;

  static DEVELOP = `#version 300 es
    precision highp float;
    uniform sampler2D history;
    in vec2 uv;
    out vec4 color;
    void main() {
      vec3 c = texture(history, uv).rgb;
      const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
      float mean = dot(textureLod(history, vec2(0.5), 16.0).rgb, luma);
      float gain = clamp(0.4 / max(mean, 0.001), 1.0, 16.0);
      // Colour noise dominates at high gain, so fade towards grey.
      c = mix(c, vec3(dot(c, luma)), 0.8 * smoothstep(2.0, 8.0, gain));
      vec3 lifted = 1.0 - exp(-c * gain * 1.3); // soft highlight roll-off
      color = vec4(mix(c, lifted, smoothstep(1.0, 1.5, gain)), 1.0);
    }`;

  static MEASURE = `#version 300 es
    precision highp float;
    uniform sampler2D history;
    out vec4 color;
    void main() { color = vec4(textureLod(history, vec2(0.5), 16.0).rgb, 1.0); }`;

  constructor(video, canvas) {
    this.video = video;
    this.canvas = canvas;
    this.running = false;
    const gl = this.gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl || !(gl.getExtension("EXT_color_buffer_half_float") || gl.getExtension("EXT_color_buffer_float"))) {
      throw new Error("Floating point render targets are not supported");
    }
    this.accumulate = this.#program(NightVision.ACCUMULATE);
    this.develop = this.#program(NightVision.DEVELOP);
    this.measure = this.#program(NightVision.MEASURE);
    this.frame = this.#texture();
    this.targets = [0, 1].map(() => ({ texture: this.#texture(), buffer: gl.createFramebuffer() }));
    this.probe = { texture: this.#texture(), buffer: gl.createFramebuffer() };
    this.#allocate(this.probe, gl.RGBA8, gl.UNSIGNED_BYTE, 1, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }

  #program(fragment) {
    const gl = this.gl;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, NightVision.VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Shader failed to link");
    const uniform = name => gl.getUniformLocation(program, name);
    return { program, frame: uniform("frame"), history: uniform("history"), reset: uniform("reset") };
  }

  #texture() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  #allocate({ texture, buffer }, format, type, width, height) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, gl.RGBA, type, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  }

  #draw({ program, frame, history, reset }, buffer, width, height, resetValue = 0) {
    const gl = this.gl;
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frame);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.targets[0].texture);
    gl.uniform1i(frame, 0);
    gl.uniform1i(history, 1);
    gl.uniform1f(reset, resetValue);
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  render() {
    const { gl, video, canvas } = this;
    if (!video.videoWidth || video.readyState < 2) return;
    const width = Math.min(NightVision.WIDTH, video.videoWidth);
    const height = Math.round(width * video.videoHeight / video.videoWidth);
    if (canvas.width !== width || canvas.height !== height || this.fresh) {
      canvas.width = width;
      canvas.height = height;
      this.targets.forEach(t => {
        this.#allocate(t, gl.RGBA16F, gl.HALF_FLOAT, width, height);
        gl.generateMipmap(gl.TEXTURE_2D);
      });
      this.fresh = true;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.frame);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.#draw(this.accumulate, this.targets[1].buffer, width, height, this.fresh ? 1 : 0);
    this.targets.reverse();
    gl.bindTexture(gl.TEXTURE_2D, this.targets[0].texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.#draw(this.develop, null, width, height);
    this.fresh = false;
  }

  // Average brightness (0..1) before amplification.
  brightness() {
    const { gl } = this;
    const pixel = new Uint8Array(4);
    this.#draw(this.measure, this.probe.buffer, 1, 1);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return (pixel[0] + pixel[1] + pixel[2]) / 765;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.fresh = true;
    const { video } = this;
    const next = video.requestVideoFrameCallback
      ? step => video.requestVideoFrameCallback(step)
      : step => setTimeout(step, 80);
    const step = () => {
      if (!this.running) return;
      this.render();
      next(step);
    };
    this.render();
    next(step);
    this.track ??= this.canvas.captureStream(15).getVideoTracks()[0];
  }

  stop() { this.running = false; }
}
