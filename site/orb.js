// The marble: a glass ball holding a ray-marched puff of air. More pollution, thicker smoke.
const HEAD = `#version 300 es
precision highp float;out vec4 o;
float h(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}`;
// Five octaves of noise, drawn once into a 64^3 texture that tiles every 4 units: working them out for every sample is far too slow for a phone.
// 55 is the seed whose smoke covers about as much of the glass as endless noise does.
const SIDE = 64;
const NOISE = `${HEAD}uniform float Z;
float n(vec3 x,float w){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);vec3 a=mod(i,w)+55.,b=mod(i+1.,w)+55.;return mix(mix(mix(h(a),h(vec3(b.x,a.yz)),f.x),mix(h(vec3(a.x,b.y,a.z)),h(vec3(b.xy,a.z)),f.x),f.y),mix(mix(h(vec3(a.xy,b.z)),h(vec3(b.x,a.y,b.z)),f.x),mix(h(vec3(a.x,b.yz)),h(b),f.x),f.y),f.z);}
void main(){vec3 p=vec3(gl_FragCoord.xy,Z+.5)/${SIDE / 4}.;float a=.5,s=0.,w=4.;for(int i=0;i<5;i++){s+=a*n(p,w);p=p*2.+vec3(1.7,9.2,3.1);a*=.5;w*=2.;}o=vec4(s);}`;
const FS = `${HEAD}uniform highp sampler3D V;uniform vec2 R;uniform float T,D,K,S;uniform vec3 A,C;uniform vec2 M;
float fbm(vec3 p){return texture(V,p*.25).r;}
float den(vec3 p){float t=T*.12;float a=p.y*1.3+t*2.+M.x;p.yz=mat2(cos(M.y),-sin(M.y),sin(M.y),cos(M.y))*p.yz;p.xz=mat2(cos(a),-sin(a),sin(a),cos(a))*p.xz;
 vec3 q=p*1.7+vec3(0,-t,0);vec3 w=vec3(fbm(q+t),fbm(q+vec3(5.2,1.3,2.8)-t),fbm(q+vec3(2.1,7.7,4.4)));
 float f=fbm(p*1.9+w*2.6);float edge=smoothstep(1.,.62,length(p));
 return smoothstep(.62-.34*D,.86-.2*D,f)*edge*(1.2+7.*D);}
void main(){vec2 u=(gl_FragCoord.xy*2.-R)/min(R.x,R.y)*1.06;float r=length(u);float aa=2.2/min(R.x,R.y);
 if(r>1.+aa){o=vec4(0);return;}
 float z=sqrt(max(0.,1.-r*r));vec3 N=vec3(u,z),V=vec3(0,0,-1);vec3 d=refract(V,N,1./1.18);
 vec3 L=normalize(vec3(-.55,.75,.6));float len=-2.*dot(N,d);float st=len/S;vec3 p=N+d*st*.5*h(vec3(gl_FragCoord.xy,1.));
 float tr=1.;vec3 c=vec3(0);
 for(int i=0;i<int(S);i++){float q=den(p);if(q>.01){float sh=0.;for(int j=1;j<4;j++)sh+=den(p+L*.16*float(j));sh=exp(-sh*.16*1.15);
   vec3 lit=mix(C,A,smoothstep(.0,.75,sh))*(.42+.62*sh)+vec3(1.)*pow(sh,5.)*.16;
   float a=1.-exp(-q*st*2.3);c+=tr*a*lit;tr*=1.-a;}p+=d*st;if(tr<.02)break;}
 float f=pow(1.-z,3.);float alpha=1.-tr;
 vec3 tint=mix(mix(C,A,.72),mix(A,vec3(1),.12),K);float body=mix(.30,.13,K)+mix(.42,.30,K)*smoothstep(-.5,1.,-u.y)*(1.-z*.35);
 c+=tr*tint*body;alpha+=tr*body;
 vec3 rim=mix(mix(C,A,.35),A,K);float fa=f*mix(.85,.7,K);c=c*(1.-fa)+rim*fa;alpha=alpha*(1.-fa)+fa;
 vec3 H=normalize(L+vec3(0,0,1));float sp=pow(max(dot(N,H),0.),190.)*1.1+pow(max(dot(N,H),0.),22.)*.16;
 vec2 b=u-vec2(.36,-.58);float bounce=smoothstep(.42,.0,length(b*vec2(1.,1.7)))*.34;
 float arc=smoothstep(.06,.0,abs(r-.9))*smoothstep(.2,.95,dot(normalize(u+1e-4),normalize(vec2(-.6,.8))))*.5;
 float g=min(1.,sp+bounce+arc);c=c*(1.-g)+mix(vec3(1),A,.12)*g;alpha=alpha*(1.-g)+g;
 float m=smoothstep(1.,1.-aa*1.5,r);o=vec4(min(c,vec3(1)),alpha)*m;o.rgb=min(o.rgb,vec3(o.a));}`;
const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`;

// AQI -> [lit colour, shadow colour], then smoke density by index.
const TINT = { good: ["#7ff0b8", "#148a68"], satisfactory: ["#cdf06a", "#5f9420"], moderate: ["#ffd046", "#c07a10"], poor: ["#ff9d48", "#b4441a"], verypoor: ["#ff6a58", "#8a1a30"], severe: ["#b04a80", "#2b0b2a"], unknown: ["#c9c7c2", "#77746e"] };
const DENSITY = [[0, 0.04], [50, 0.16], [100, 0.32], [200, 0.5], [300, 0.68], [400, 0.86], [500, 1]];
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
export function density(aqi) {
  const i = Math.max(1, DENSITY.findIndex(([x]) => aqi <= x)), [x0, y0] = DENSITY[i - 1], [x1, y1] = DENSITY[i];
  return y0 + ((y1 - y0) * (Math.min(aqi, 500) - x0)) / (x1 - x0);
}

function renderer() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const [bake, prog] = [NOISE, FS].map((fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    return p;
  });
  if (![bake, prog].every((p) => gl.getProgramParameter(p, gl.LINK_STATUS))) return null;
  const noise = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, noise);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8, SIDE, SIDE, SIDE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.useProgram(bake);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.viewport(0, 0, SIDE, SIDE);
  for (let z = 0; z < SIDE; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, noise, 0, z);
    gl.uniform1f(gl.getUniformLocation(bake, "Z"), z);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.useProgram(prog);
  const u = Object.fromEntries(["R", "T", "D", "K", "S", "A", "C", "M"].map((k) => [k, gl.getUniformLocation(prog, k)]));
  return { canvas, draw(px, key, d, { t = 8, steps = 44, turn = [0, 0], dark = document.documentElement.dataset.theme === "dark" } = {}) {
    if (canvas.height !== px) canvas.width = canvas.height = px;
    gl.viewport(0, 0, px, px);
    gl.uniform2f(u.R, px, px);
    gl.uniform1f(u.T, t);
    gl.uniform1f(u.D, d);
    gl.uniform1f(u.S, steps);
    gl.uniform2f(u.M, ...turn);
    gl.uniform1f(u.K, dark ? 1 : 0);
    gl.uniform3fv(u.A, rgb(TINT[key][0]));
    gl.uniform3fv(u.C, rgb(TINT[key][1]));
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  } };
}

let live; // the one WebGL renderer: setting up another costs a slow phone a visible pause
/** A still marble on a canvas of its own, or null without WebGL. */
export function picture(px, key, d, opts) {
  live ??= start(renderer());
  if (!live) return null;
  live.draw(px, key, d, opts);
  const copy = Object.assign(document.createElement("canvas"), { width: px, height: px });
  copy.getContext("2d").drawImage(live.canvas, 0, 0);
  live.paint(); // the big marble gets its canvas back
  return copy;
}

const cache = new Map();
/** An image URL for a small, still marble. One picture per category and theme. */
export function marble(key) {
  const id = key + document.documentElement.dataset.theme;
  if (cache.has(id)) return cache.get(id);
  const still = picture(144, key, { good: 0.1, satisfactory: 0.26, moderate: 0.44, poor: 0.6, verypoor: 0.8, severe: 1, unknown: 0.3 }[key]);
  let url;
  if (still) {
    url = still.toDataURL();
    url = URL.createObjectURL(new Blob([Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0))], { type: "image/png" }));
  } else {
    url = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><radialGradient id="g" cx=".35" cy=".3"><stop stop-color="#fff"/><stop offset=".3" stop-color="${TINT[key][0]}"/><stop offset="1" stop-color="${TINT[key][1]}"/></radialGradient><circle cx="1" cy="1" r=".95" fill="url(#g)"/></svg>`)}`;
  }
  cache.set(id, url);
  return url;
}

/** The big marble: drifts by itself, and the smoke turns when dragged. */
export function liveMarble(box, key, aqi) {
  live ??= start(renderer());
  if (!live) { box.innerHTML = `<img src="${marble(key)}" alt="">`; return; }
  box.append(live.canvas);
  Object.assign(live.state, { key, target: aqi == null ? 0.3 : density(aqi) });
  live.paint();
  live.wake();
}

function start(r) {
  if (!r) return false;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const state = { key: "unknown", target: 0.3, d: 0.05, t: 8, turn: [0, 0], spin: [0, 0] };
  const { canvas } = r;
  // ponytail: fixed quality (300 px, 26 steps, about 24 fps); drop it further if cheap phones run warm.
  const paint = () => r.draw(Math.min(300, Math.round(canvas.clientWidth * Math.min(1.6, devicePixelRatio)) || 300), state.key, state.d, { t: state.t, steps: 26, turn: state.turn });
  let last = 0, drag = null, seen = false, going = false, until = 0;
  // Drifts only on screen and for half a minute after the last touch: the GPU and the tilt sensor are what drain a battery.
  const wake = () => {
    until = performance.now() + 30000;
    if (going || !seen) return;
    going = true;
    addEventListener("deviceorientation", tilt);
    requestAnimationFrame(tick);
  };
  const rest = () => { going = false; removeEventListener("deviceorientation", tilt); };
  new IntersectionObserver((es) => { seen = es.at(-1).isIntersecting; if (seen) wake(); }).observe(canvas);
  for (const e of ["pointerdown", "scroll", "visibilitychange"]) document.addEventListener(e, wake, { passive: true });
  canvas.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    state.spin = [(e.clientX - drag[0]) * 0.012, (e.clientY - drag[1]) * 0.012];
    drag = [e.clientX, e.clientY];
    state.turn = state.turn.map((v, i) => v + state.spin[i]);
  });
  for (const end of ["pointerup", "pointercancel"]) canvas.addEventListener(end, () => { drag = null; });
  // Tilting the phone sloshes the smoke. iOS asks permission for this, so there it simply stays off.
  let lean = null;
  const tilt = (e) => {
    if (e.gamma == null) return;
    if (lean && !drag) state.spin = [state.spin[0] + (e.gamma - lean[0]) * 0.0016, state.spin[1] + (e.beta - lean[1]) * 0.0016].map((v) => Math.max(-0.12, Math.min(0.12, v)));
    lean = [e.gamma, e.beta];
  };
  const tick = (now) => {
    if (!seen || now > until) return rest();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    state.t += still.matches ? 0 : dt * Math.min(1, (until - now) / 2000);
    state.d = still.matches ? state.target : state.d + (state.target - state.d) * Math.min(1, dt * 2.2);
    if (!drag && !still.matches) { state.turn = state.turn.map((v, i) => v + state.spin[i]); state.spin = state.spin.map((v) => v * 0.94); }
    paint();
    if (still.matches && !drag) return rest();
    setTimeout(requestAnimationFrame, 34, tick); // about 24 frames a second, without waking for the ones between
  };
  return { canvas, draw: r.draw, state, paint, wake };
}
