
'use strict';
const q = s=>document.querySelector(s), canvas=q('canvas'), message=q('#message');
const meta={"vertices": 110685, "indices": 620334, "radius": 40.0, "dimensions": [73.77333414149227, 69.77282018586558, 80.0], "span": 196.0, "ground": 384};
async function setup(){
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,depth:true,premultipliedAlpha:true});
 if(!gl || !window.DecompressionStream)throw Error('Open this page in a current browser with WebGL 2 enabled.');
 const b=atob(packedModel);
 const gz=new Uint8Array(b.length);
 for(let i=0;i<b.length;i++)gz[i]=b.charCodeAt(i);
 const stream=new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
 const raw=new Uint8Array(await new Response(stream).arrayBuffer());
 let pos=0;
 function decode(count,stride){
   const dst=new Uint8Array(count*stride);
   for(let c=0;c<stride;c++)for(let i=c;i<dst.length;i+=stride)dst[i]=raw[pos++];
   return dst;
 }
 const data=decode(meta.vertices,12);
 const indices=new Int32Array(decode(meta.indices,4).buffer);
 for(let i=1;i<indices.length;i++)indices[i]+=indices[i-1];
 const floor=raw.subarray(pos);
 if(floor.length!==meta.ground*meta.ground)throw Error('The model data is incomplete.');
 const vert=`#version 300 es
 precision highp float;
 layout(location=0) in vec3 p;
 layout(location=1) in vec2 enc;
 layout(location=2) in vec2 prop;
 uniform mat3 view;
 uniform vec2 scale;
 uniform vec2 offset;
 uniform float radius,span,height;
 uniform bool ground;
 out vec3 normal;
 out vec2 uv;
 out float ao;
 flat out int colour;
 void main(){
   vec3 world=p*radius;
   if(ground){
     uv=vec2(float(gl_VertexID&1),float(gl_VertexID>>1));
     world=vec3((uv-.5)*span,-height*.5-.01);
   }
   vec3 c=view*world;
   gl_Position=vec4(c.xy*scale+offset,-c.z/(radius*4.),1.);
   vec3 n=vec3(enc,1.-abs(enc.x)-abs(enc.y));
   n.xy-=sign(n.xy)*max(0.,-n.z);
   normal=view*normalize(n);
   ao=prop.y/255.;
   colour=int(prop.x);
 }`;
 const frag=`#version 300 es
 precision highp float;
 in vec3 normal;
 in vec2 uv;
 in float ao;
 flat in int colour;
 uniform bool ground,single;
 uniform float fade;
 uniform sampler2D shadow;
 out vec4 pixel;
 const vec3 palette[4]=vec3[4](
  vec3(255,249,242)/255.,vec3(245,172,187)/255.,
  vec3(38,39,52)/255.,vec3(181,154,137)/255.);
 void main(){
   if(ground){
     float a=texture(shadow,uv).r*fade;
     pixel=vec4(vec3(.26,.17,.13)*a,a);
     return;
   }
   vec3 N=normalize(normal);
   vec3 L=normalize(vec3(-.57,.82,.87));
   vec3 B=normalize(vec3(.87,.41,-.41));
   vec3 V=vec3(0.,0.,1.);
   float key=clamp((dot(N,L)+.18)/1.18,0.,1.);
   float rim=max(0.,dot(N,B));
   float fresnel=pow(1.-clamp(N.z,0.,1.),3.);
   float contact=exp(-1.73*ao);
   int mat=single?0:colour;
   bool glossy=mat==2;
   vec3 base=pow(palette[mat],vec3(2.2));
   vec3 hemi=mix(vec3(.36,.29,.26),vec3(.55,.58,.64),N.y*.5+.5);
   vec3 light=hemi+key*vec3(.52,.51,.49)+rim*rim*vec3(.38,.39,.45);
   float spec=pow(max(0.,dot(normalize(L+V),N)),glossy?95.:25.);
   float shine=pow(max(0.,dot(normalize(B+V),N)),38.);
   vec3 c=base*light*contact+(.055*shine+(glossy ? .18 : .043)*spec)*contact;
   c+=fresnel*vec3(.14,.125,.11)*contact;
   c=pow(max(c,vec3(0.)),vec3(1./2.2));
   pixel=vec4(c,1.);
 }`;
 function shader(type,src){
   const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
   if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));
   return s;
 }
 const prog=gl.createProgram();
 gl.attachShader(prog,shader(gl.VERTEX_SHADER,vert));
 gl.attachShader(prog,shader(gl.FRAGMENT_SHADER,frag));
 gl.linkProgram(prog);
 if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prog));
 gl.useProgram(prog);
 function buf(target,data){
   gl.bindBuffer(target,gl.createBuffer());gl.bufferData(target,data,gl.STATIC_DRAW);
 }
 buf(gl.ARRAY_BUFFER,data);buf(gl.ELEMENT_ARRAY_BUFFER,indices);
 gl.vertexAttribPointer(0,3,gl.SHORT,true,12,0);
 gl.vertexAttribPointer(1,2,gl.SHORT,true,12,6);
 gl.vertexAttribPointer(2,2,gl.UNSIGNED_BYTE,false,12,10);
 for(let i=0;i<3;i++)gl.enableVertexAttribArray(i);
 const u={};
 for(const n of ['view','scale','offset','radius','height','ground','single','span','fade','shadow'])u[n]=gl.getUniformLocation(prog,n);
 gl.uniform1f(u.radius,meta.radius);
 gl.uniform1f(u.height,meta.dimensions[2]);
 gl.uniform1f(u.span,meta.span);
 gl.uniform1i(u.shadow,0);
 gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
 gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,meta.ground,meta.ground,0,gl.RED,gl.UNSIGNED_BYTE,floor);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
 gl.generateMipmap(gl.TEXTURE_2D);
 gl.clearColor(0,0,0,0);
 gl.enable(gl.DEPTH_TEST);
 const views={front:[0,0],angle:[.495,.19],back:[Math.PI,.1]};
 const controls=[...document.querySelectorAll('[data-view]')];
 let [yaw,pitch]=views.angle, zoom=1, single=false;
 let pointScale=1,dx=0,dy=0,w=0,h=0;
 function draw(){
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   const c=Math.cos(yaw),s=Math.sin(yaw),C=Math.cos(pitch),S=Math.sin(pitch);
   gl.uniformMatrix3fv(u.view,false,[c,-s*S,s*C, s,c*S,-c*C, 0,C,S]);
   gl.uniform2f(u.scale,2*pointScale*zoom/w,2*pointScale*zoom/h);
   gl.uniform2f(u.offset,dx,dy);
   gl.uniform1i(u.single,single);
   gl.disable(gl.CULL_FACE);
   if(pitch>0){
     gl.uniform1f(u.fade,Math.min(1,pitch/.07));
     gl.uniform1i(u.ground,1);
     gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
   }
   gl.uniform1i(u.ground,0);
   gl.enable(gl.CULL_FACE);
   gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_INT,0);
 }
 function resize(){
   w=canvas.clientWidth;h=canvas.clientHeight;
   const dpr=Math.min(window.devicePixelRatio||1,2.4,Math.sqrt(6000000/(w*h)));
   canvas.width=Math.max(1,Math.floor(w*dpr));canvas.height=Math.max(1,Math.floor(h*dpr));
   gl.viewport(0,0,canvas.width,canvas.height);
   const wide=w>820||w/h>1.5;
   const top=wide ? .042*h : q('header').getBoundingClientRect().bottom+12;
   const bottom=h-q('footer').getBoundingClientRect().top+12;
   pointScale=Math.min(w*.87,Math.max(1,h-top-bottom)*.855)/(2*meta.radius);
   dy=(bottom-top)/h+.025;
   draw();
 }
 function active(name){
   for(const b of controls)b.setAttribute('aria-pressed',String(name===b.dataset.view));
 }
 const clamp=(a,b,c)=>Math.min(c,Math.max(b,a));
 let frame=null;
 function stop(){if(frame!==null)cancelAnimationFrame(frame);frame=null;}
 function jump(name,reset=false){
   stop();
   const [Y,P]=views[name], a=yaw, b=pitch, z=zoom;
   const diff=Math.atan2(Math.sin(Y-yaw),Math.cos(Y-yaw));
   const start=performance.now(), quiet=matchMedia('(prefers-reduced-motion: reduce)').matches;
   active(name);
   const step=now=>{
     const x=quiet?1:clamp((now-start)/430,0,1);
     const t=x*x*(3-2*x);
     yaw=a+t*diff;pitch=b+(P-b)*t;
     if(reset)zoom=z+(1-z)*t;
     draw();
     frame=x<1?requestAnimationFrame(step):null;
   };
   frame=requestAnimationFrame(step);
 }
 function magnify(r){stop();zoom=clamp(zoom*r,.55,3.8);draw();}
 function orbit(x,y){
   stop();active(null);
   yaw-=x;pitch=clamp(pitch+y,-1.558,1.558);draw();
 }
 function finish(one){
   single=one;
   q('#single').setAttribute('aria-pressed',String(one));
   q('#colour').setAttribute('aria-pressed',String(!one));
   draw();
 }
 for(const b of controls)b.onclick=()=>jump(b.dataset.view);
 q('#plus').onclick=()=>magnify(1.2);q('#minus').onclick=()=>magnify(1/1.2);
 q('#reset').onclick=()=>jump('angle',true);
 q('#colour').onclick=()=>finish(false);q('#single').onclick=()=>finish(true);
 const ptr=new Map();
 function distance(){const [a,b]=ptr.values();return Math.hypot(a.x-b.x,a.y-b.y);}
 canvas.onpointerdown=e=>{
   if(e.button!==0)return;
   stop();canvas.setPointerCapture(e.pointerId);ptr.set(e.pointerId,e);
 };
 canvas.onpointermove=e=>{
   if(!ptr.has(e.pointerId))return;
   const old=ptr.get(e.pointerId),d=ptr.size===2?distance():0;
   ptr.set(e.pointerId,e);
   if(d>0)magnify(distance()/d);
   else if(ptr.size===1){
     const f=4.2/Math.min(w,h);
     orbit((e.x-old.x)*f,(e.y-old.y)*f);
   }
 };
 canvas.onpointerup=canvas.onlostpointercapture=canvas.onpointercancel=e=>ptr.delete(e.pointerId);
 canvas.addEventListener('wheel',e=>{
   e.preventDefault();
   const f=e.ctrlKey ? .012 : e.deltaMode===1 ? .04 : .0018;
   magnify(Math.exp(clamp(-e.deltaY*f,-.45,.45)));
 },{passive:false});
 window.addEventListener('keydown',e=>{
   if(e.metaKey||e.ctrlKey||e.altKey)return;
   switch(e.key){
     case 'ArrowLeft': orbit(.15,0);break;
     case 'ArrowRight': orbit(-.15,0);break;
     case 'ArrowUp': orbit(0,.15);break;
     case 'ArrowDown': orbit(0,-.15);break;
     case '-':case '_':magnify(1/1.18);break;
     case '+':case '=':magnify(1.18);break;
     case 'Home':case '0':jump('angle',true);break;
     default:return;
   }
   e.preventDefault();
 });
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();message.hidden=false;message.textContent='The graphics connection was interrupted. Reload to restore the model.';});
 window.addEventListener('resize',resize);
 resize();message.hidden=true;
}
setup().catch(e=>{console.error(e);message.textContent=e.message;});
