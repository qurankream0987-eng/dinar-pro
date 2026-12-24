import { useEffect, useRef } from "react";

export type OrbMood = "WAIT" | "THINK" | "MUTED";
type Levels = { caller: number; jassim: number };

const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
/* A glass ball of slow smoke, faint echo lines at its sides and specks of light around it.
   flow: how far the smoke has moved; beat: how far Jassim's rhythm has; caller and jassim: loudness. */
const FRAGMENT = `precision mediump float;
uniform vec2 size;uniform float flow,beat,caller,jassim,ball;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float smoke(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return v;}
void main(){
 vec2 p=(gl_FragCoord.xy-.5*size)/size.y;
 float loud=max(caller,jassim),r=ball*(1.+.1*caller+.05*jassim*(1.+sin(beat*3.))),d=length(p)/r;
 vec3 aqua=vec3(.16,.86,.93),gold=vec3(1.,.82,.48),violet=vec3(.42,.34,.95),light=vec3(0.);
 vec3 rim=mix(aqua,gold,smoothstep(-.7,.7,(p.x-p.y)/r+.45*sin(flow*.6)+.6*jassim-.5*caller));
 if(d<1.){
  float z=sqrt(1.-d*d);vec2 q=p/r*(1.25-.35*z);
  float turn=flow*.35+jassim*.5*sin(beat*2.+d*5.);q=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*q;
  vec2 w=vec2(smoke(q*1.7+flow*.22),smoke(q*1.7+vec2(5.2,1.3)-flow*.18));
  float s=smoke(q*1.9+2.6*w+vec2(0.,flow*.15)),v=smoke(q*2.4-2.2*w.yx+7.);
  light+=aqua*pow(smoothstep(.26,.74,s),1.5)*(.95+.7*caller);
  light+=gold*pow(smoothstep(.42,.8,v),1.8)*(.8+1.1*jassim);
  light+=violet*smoothstep(.35,.75,w.x)*.42;
  light*=.7+.6*z;
  light+=rim*pow(d,9.)*(.85+.6*loud);
  light+=vec3(.9,.97,1.)*pow(max(0.,1.-length(p/r-vec2(-.36,.5))*2.6),2.)*.3;
 }
 float edge=abs(d-1.);
 light+=rim*(.012/(edge+.018))*(.55+.5*loud);
 if(d>1.)light+=rim*exp(-(d-1.)*5.)*(.2+.35*loud);
 float side=smoothstep(1.02,1.25,d);
 for(int i=0;i<5;i++){float n=float(i)-2.;
  float y=n*.035*(1.+2.*loud)+sin(p.x*(9.+n)+flow*1.4+n)*(.018+.05*loud)*(1.+.6*sin(beat+n));
  light+=mix(aqua,gold,.5+.25*n)*side*(.0012/(abs(p.y-y)+.0022))*.5;}
 vec2 g=p*16.+vec2(flow*.12,0.),c=floor(g);float h=hash(c);
 if(h>.9)light+=mix(aqua,gold,hash(c+3.))*smoothstep(.09,0.,length(fract(g)-.5+.3*(hash(c+9.)-.5)))*(.35+.35*sin(flow*2.+h*60.))*smoothstep(1.,1.2,d);
 // Everything fades before the edge of the canvas, which must not show.
 vec2 room=.5-abs(gl_FragCoord.xy/size-.5);
 light*=smoothstep(0.,.13,room.x)*smoothstep(0.,.13,room.y);
 float a=clamp(max(light.r,max(light.g,light.b)),0.,1.);
 gl_FragColor=vec4(min(light,vec3(1.)),a);
}`;

function program(gl: WebGLRenderingContext): WebGLProgram | null {
  const made = gl.createProgram();
  if (!made) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  return gl.getProgramParameter(made, gl.LINK_STATUS) ? made : null;
}

/** The ball follows the real loudness. Without WebGL the still ball drawn in CSS stays. */
export function LiveOrb({ levels, mood }: { levels: () => Levels; mood: OrbMood }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ levels, mood });
  now.current = { levels, mood };
  useEffect(() => {
    const node = canvas.current!;
    const gl = node.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
    const made = gl && program(gl);
    if (!gl || !made) return;
    node.dataset.drawn = "true";
    gl.useProgram(made);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(gl.getAttribLocation(made, "a"));
    gl.vertexAttribPointer(gl.getAttribLocation(made, "a"), 2, gl.FLOAT, false, 0, 0);
    const at = Object.fromEntries(["size", "flow", "beat", "caller", "jassim", "ball"].map((name) => [name, gl.getUniformLocation(made, name)]));
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0, last = 0, breath = 0, flow = 0, beat = 0, caller = 0, jassim = 0;
    const draw = (time: number) => {
      frame = requestAnimationFrame(draw);
      // Thirty pictures a second are enough for smoke and spare the phone's battery.
      if (time - last < (calm ? 250 : 30)) return;
      const passed = Math.min(0.1, (time - last) / 1000);
      last = time;
      const { levels: read, mood: is } = now.current;
      const level = read();
      const follow = (from: number, to: number) => from + (to - from) * Math.min(1, passed * (to > from ? 14 : 5));
      // Jassim's own voice returns to the microphone: while it is heard, the ball follows Jassim only.
      jassim = follow(jassim, calm ? level.jassim * 0.4 : level.jassim);
      caller = follow(caller, level.jassim > 0 || is === "MUTED" ? 0 : calm ? level.caller * 0.4 : level.caller);
      const still = is === "MUTED" && jassim < 0.02;
      flow += passed * (still ? 0 : (is === "THINK" ? 0.12 : 0.3) + caller * 1.1 + jassim * 0.7) * (calm ? 0.3 : 1);
      beat += passed * (still ? 0 : jassim * 5) * (calm ? 0.3 : 1);
      // While an answer is prepared the ball breathes: a mood, not a loudness.
      breath = follow(breath, is === "THINK" && !calm ? 1 : 0);
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.round(node.clientWidth * scale), height = Math.round(node.clientHeight * scale);
      if (!width || !height) return;
      if (node.width !== width || node.height !== height) { node.width = width; node.height = height; gl.viewport(0, 0, width, height); }
      gl.uniform2f(at.size!, width, height);
      for (const [name, value] of Object.entries({ flow, beat, caller, jassim, ball: 0.32 * (1 + 0.05 * breath * Math.sin(time / 420)) })) gl.uniform1f(at[name]!, value);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    frame = requestAnimationFrame(draw);
    const lost = () => { cancelAnimationFrame(frame); delete node.dataset.drawn; };
    node.addEventListener("webglcontextlost", lost);
    return () => { cancelAnimationFrame(frame); node.removeEventListener("webglcontextlost", lost); gl.getExtension("WEBGL_lose_context")?.loseContext(); };
  }, []);
  return <canvas ref={canvas} aria-hidden data-testid="live-orb" className="jc-live-orb" />;
}
